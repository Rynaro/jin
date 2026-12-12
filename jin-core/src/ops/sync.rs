//! Public sync API (VG4 boundary).
//!
//! Only this module (part of `jin-core`) touches the Google sync machinery.
//! The CLI/GUI call `run_sync` here; they never import `google::sync` directly.

use std::collections::HashSet;
use std::io::Write;
use std::path::Path;

#[cfg(test)]
use std::path::PathBuf;

use sha2::{Digest, Sha256};

use crate::google::account::GoogleAccountState;
use crate::google::client::{HttpClient, ReqwestClient};
use crate::google::secrets::{load_tokens, load_tokens_with_passphrase};
use crate::google::sync::{run_sync, SyncResult};
use crate::{Config, JinError};

// ConflictInfo and ConflictKind are defined in sync::conflict (S6.3).
pub use crate::sync::conflict::{ConflictInfo, ConflictKind};

// ── Sync summary DTO (--json parity) ──────────────────────────────────────────

/// Sync outcome summary emitted by `jin sync` in both human and `--json` modes.
#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct SyncSummary {
    /// `"ok"` | `"partial"` | `"conflict"` (genuinely unresolved) | `"error"`
    pub status: String,
    pub pulled: u32,
    pub pushed: u32,
    /// Number of conflicts AUTO-RESOLVED by S6.3 policy (not errors).
    pub resolved: u32,
    /// Number of genuinely unresolved conflicts (0 in MVP).
    /// Non-zero only if the resolution engine could not handle a conflict
    /// (missing data, unexpected state).
    pub conflicts: u32,
    /// Path to the append-only audit log (if it exists after this run).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audit_log_path: Option<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct AggregateSyncSummary {
    pub status: String,
    pub destinations: Vec<crate::google::multi_sync::DestinationSyncResult>,
    pub pulled: u32,
    pub pushed: u32,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct QuarantinedOperationDto {
    pub operation_id: String,
    pub provider: String,
    pub account_id: String,
    pub account_alias: String,
    pub calendar_id: String,
    pub calendar_name: String,
    pub jin_id: String,
    pub event_title: String,
    pub recurrence_key: String,
    pub operation: String,
    pub pause_reason: String,
}

pub fn list_quarantined_operations(root: &Path) -> crate::Result<Vec<QuarantinedOperationDto>> {
    let config = Config::load(root)?;
    let conn = crate::sync::state::open_sync_db(&config.sync_dir())?;
    Ok(crate::sync::state::list_paused_outbox(&conn)?
        .into_iter()
        .map(|operation| {
            let account = config
                .google_registry
                .accounts
                .iter()
                .find(|account| account.id.as_str() == operation.destination.account_id);
            let calendar = config.google_registry.calendars.iter().find(|calendar| {
                calendar.account_id.as_str() == operation.destination.account_id
                    && calendar.calendar_id == operation.destination.calendar_id
            });
            QuarantinedOperationDto {
                operation_id: operation.operation_id,
                provider: operation.destination.provider,
                account_id: operation.destination.account_id,
                account_alias: account
                    .map(|account| account.alias.clone())
                    .unwrap_or_else(|| "Unknown account".to_string()),
                calendar_id: operation.destination.calendar_id,
                calendar_name: calendar
                    .map(|calendar| calendar.name.clone())
                    .unwrap_or_else(|| "Unknown calendar".to_string()),
                event_title: crate::store::fs::read_event(
                    &config.events_dir().join(format!("{}.md", operation.jin_id)),
                )
                .map(|event| event.frontmatter.title)
                .unwrap_or_else(|_| "Calendar event".to_string()),
                jin_id: operation.jin_id,
                recurrence_key: operation.recurrence_key,
                operation: format!("{:?}", operation.operation).to_lowercase(),
                pause_reason: operation
                    .pause_reason
                    .unwrap_or_else(|| "review_required".to_string()),
            }
        })
        .collect())
}

pub fn review_quarantined_operation(
    root: &Path,
    provider: &str,
    account_id: &str,
    calendar_id: &str,
    operation_id: &str,
    resume: bool,
) -> crate::Result<()> {
    if provider != crate::google::account::GOOGLE_PROVIDER {
        return Err(JinError::InvalidInput(
            "unsupported sync provider".to_string(),
        ));
    }
    let config = Config::load(root)?;
    let account_id_model = crate::google::account::GoogleAccountId::parse(account_id.to_string())?;
    let account = config.google_registry.account(&account_id_model)?;
    let calendar = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| {
            calendar.account_id == account_id_model && calendar.calendar_id == calendar_id
        })
        .ok_or_else(|| JinError::Integrity("unknown quarantined calendar route".to_string()))?;
    if resume
        && (account.state != GoogleAccountState::Connected
            || !calendar.enabled
            || !calendar.available
            || !calendar.access_role.can_write())
    {
        return Err(JinError::InvalidInput(
            "route is not writable; refresh permissions before resuming".to_string(),
        ));
    }
    let destination = crate::sync::state::SyncDestination {
        provider: provider.to_string(),
        account_id: account_id.to_string(),
        calendar_id: calendar_id.to_string(),
    };
    let conn = crate::sync::state::open_sync_db(&config.sync_dir())?;
    crate::sync::state::review_outbox_operation(
        &conn,
        &destination,
        operation_id,
        resume,
        account.auth_generation,
        calendar.route_generation,
    )
}

/// An account-wide operating-system lock. The file stays on disk so a process
/// crash releases the lock without leaving a marker that blocks later refreshes.
pub(crate) struct RefreshLock {
    _file: std::fs::File,
}

/// An advisory lock held by the operating system. Unlike a create-new marker,
/// it is released automatically if the process exits during an import.
pub(crate) struct DestinationPullLock {
    _file: std::fs::File,
}

const REFRESH_LOCK_MARKER: &[u8] = b"jin-refresh-lock-v1\n";
const CALENDAR_SYNC_IN_PROGRESS: &str = "calendar_sync_in_progress";

fn calendar_sync_in_progress() -> JinError {
    JinError::OperationBlocked {
        operation_id: CALENDAR_SYNC_IN_PROGRESS.to_string(),
        reason: CALENDAR_SYNC_IN_PROGRESS.to_string(),
    }
}

fn acquire_stable_refresh_lock(path: &Path) -> crate::Result<std::fs::File> {
    for _ in 0..2 {
        match std::fs::symlink_metadata(path) {
            Ok(metadata) => {
                if metadata.file_type().is_symlink() {
                    return Err(JinError::Integrity(format!(
                        "Google account refresh lock is a symlink: {}",
                        path.display()
                    )));
                }
                // Empty and unknown files are legacy markers. They cannot
                // prove that an older Jin process is gone, so preserve them
                // as an explicit already-refreshing outcome.
                if std::fs::read(path).map_err(JinError::Io)? != REFRESH_LOCK_MARKER {
                    return Err(calendar_sync_in_progress());
                }
                let file = std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .truncate(false)
                    .open(path)
                    .map_err(JinError::Io)?;
                match file.try_lock() {
                    Ok(()) => return Ok(file),
                    Err(std::fs::TryLockError::WouldBlock) => {
                        return Err(calendar_sync_in_progress());
                    }
                    Err(std::fs::TryLockError::Error(error)) => return Err(JinError::Io(error)),
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let mut file = match std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .create_new(true)
                    .open(path)
                {
                    Ok(file) => file,
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(error) => return Err(JinError::Io(error)),
                };
                match file.try_lock() {
                    Ok(()) => {}
                    Err(std::fs::TryLockError::WouldBlock) => {
                        return Err(calendar_sync_in_progress());
                    }
                    Err(std::fs::TryLockError::Error(error)) => {
                        return Err(JinError::Io(error));
                    }
                }
                // A crash before this marker is durable fails closed as an
                // ambiguous legacy file. This is intentional: another build
                // must never infer that an unversioned marker is orphaned.
                file.write_all(REFRESH_LOCK_MARKER)
                    .and_then(|()| file.sync_all())
                    .map_err(JinError::Io)?;
                return Ok(file);
            }
            Err(error) => return Err(JinError::Io(error)),
        }
    }
    Err(calendar_sync_in_progress())
}

pub(crate) fn acquire_refresh_lock(
    root: &Path,
    account_id: &crate::google::account::GoogleAccountId,
) -> crate::Result<RefreshLock> {
    let dir = Config::state_dir(root)?
        .join("sync")
        .join("accounts")
        .join(account_id.as_str());
    std::fs::create_dir_all(&dir)?;
    let file = acquire_stable_refresh_lock(&dir.join("refresh.lock"))?;
    Ok(RefreshLock { _file: file })
}

fn is_calendar_sync_in_progress(error: &JinError) -> bool {
    matches!(
        error,
        JinError::OperationBlocked {
            operation_id,
            reason,
        } if operation_id == CALENDAR_SYNC_IN_PROGRESS
            && reason == CALENDAR_SYNC_IN_PROGRESS
    )
}

/// Hold the same account lock used by refresh/disconnect while reloading the
/// exact auth and route generations. The caller must keep the returned guard
/// alive for the provider request itself.
pub(crate) fn acquire_provider_request_guard(
    root: &Path,
    target: &crate::google::account::EventSyncTarget,
    expected_auth_generation: u64,
    expected_route_generation: u64,
    require_write: bool,
) -> crate::Result<RefreshLock> {
    let guard = acquire_refresh_lock(root, &target.account_id)?;
    let config = Config::load(root)?;
    let account = config.google_registry.account(&target.account_id)?;
    let calendar = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| {
            calendar.account_id == target.account_id && calendar.calendar_id == target.calendar_id
        })
        .ok_or_else(|| JinError::Integrity("unknown Google calendar route".to_string()))?;
    if account.state != GoogleAccountState::Connected
        || account.auth_generation != expected_auth_generation
        || calendar.route_generation != expected_route_generation
        || !calendar.enabled
        || !calendar.available
        || (require_write && !calendar.access_role.can_write())
    {
        return Err(JinError::OperationBlocked {
            operation_id: "provider-request".to_string(),
            reason: "account or route generation changed before provider request".to_string(),
        });
    }
    Ok(guard)
}

/// Serialize the complete inbound pull for one remote calendar. The provider
/// request guard protects individual HTTP calls, while this guard also covers
/// cursor and mapping updates between those calls.
pub(crate) fn acquire_destination_pull_lock(
    root: &Path,
    target: &crate::google::account::EventSyncTarget,
) -> crate::Result<DestinationPullLock> {
    let dir = Config::state_dir(root)?
        .join("sync")
        .join("accounts")
        .join(target.account_id.as_str())
        .join("pulls");
    std::fs::create_dir_all(&dir)?;
    let digest = Sha256::digest(target.calendar_id.as_bytes());
    let path = dir.join(format!("{:x}.lock", digest));
    if matches!(std::fs::symlink_metadata(&path), Ok(metadata) if metadata.file_type().is_symlink())
    {
        return Err(JinError::Integrity(format!(
            "Google calendar pull lock is a symlink: {}",
            path.display()
        )));
    }
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(&path)
        .map_err(JinError::Io)?;
    match file.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => return Err(calendar_sync_in_progress()),
        Err(std::fs::TryLockError::Error(error)) => return Err(JinError::Io(error)),
    }
    Ok(DestinationPullLock { _file: file })
}

struct HttpPostAdapter<'a, H>(&'a H);

impl<H: HttpClient> crate::google::auth::HttpPost for HttpPostAdapter<'_, H> {
    fn post_form(&self, url: &str, params: &[(&str, &str)]) -> crate::Result<serde_json::Value> {
        self.0.post_form(url, params)
    }
}

fn mark_account_revoked(
    root: &Path,
    account_id: &crate::google::account::GoogleAccountId,
) -> crate::Result<()> {
    let _lock = acquire_refresh_lock(root, account_id)?;
    let mut config = Config::load(root)?;
    let account = config.google_registry.account_mut(account_id)?;
    account.state = GoogleAccountState::NeedsReauth;
    account.auth_generation = account.auth_generation.saturating_add(1);
    config.save()?;
    let conn = crate::sync::state::open_sync_db(&config.sync_dir())?;
    crate::sync::state::clear_account_state_with_reason(
        &conn,
        crate::google::account::GOOGLE_PROVIDER,
        account_id.as_str(),
        "credentials_revoked",
    )
}

/// Record a missing credential for this portable workspace while the account's
/// refresh lock is still held. The expected generation prevents an old failed
/// read from overwriting a completed reconnect.
fn mark_missing_local_authorization(
    root: &Path,
    account_id: &crate::google::account::GoogleAccountId,
    expected_generation: u64,
) -> crate::Result<()> {
    let mut config = Config::load(root)?;
    let account = config.google_registry.account_mut(account_id)?;
    if account.state != GoogleAccountState::Connected
        || account.auth_generation != expected_generation
    {
        return Ok(());
    }
    account.state = GoogleAccountState::NeedsReauth;
    account.auth_generation = account.auth_generation.saturating_add(1);
    config.save()?;
    let conn = crate::sync::state::open_sync_db(&config.sync_dir())?;
    crate::sync::state::clear_account_state_with_reason(
        &conn,
        crate::google::account::GOOGLE_PROVIDER,
        account_id.as_str(),
        "local_authorization_missing",
    )
}

/// The caller holds this account's refresh lock. A token issued to another
/// OAuth client must never make a provider request after a local mode change.
fn mark_oauth_client_changed(
    root: &Path,
    account_id: &crate::google::account::GoogleAccountId,
    expected_generation: u64,
) -> crate::Result<()> {
    let mut config = Config::load(root)?;
    let account = config.google_registry.account_mut(account_id)?;
    if account.state != GoogleAccountState::Connected
        || account.auth_generation != expected_generation
    {
        return Ok(());
    }
    account.state = GoogleAccountState::NeedsReauth;
    account.auth_generation = account.auth_generation.saturating_add(1);
    config.save()?;
    let conn = crate::sync::state::open_sync_db(&config.sync_dir())?;
    crate::sync::state::clear_account_state_with_reason(
        &conn,
        crate::google::account::GOOGLE_PROVIDER,
        account_id.as_str(),
        "oauth_client_changed",
    )
}

fn load_or_refresh_account_tokens<H: HttpClient>(
    root: &Path,
    account_id: &crate::google::account::GoogleAccountId,
    http: &H,
    passphrase: &str,
) -> crate::Result<(crate::google::secrets::TokenSet, u64)> {
    let _lock = acquire_refresh_lock(root, account_id)?;
    let config = Config::load(root)?;
    let account = config.google_registry.account(account_id)?;
    if account.state != GoogleAccountState::Connected {
        return Err(JinError::Auth(
            "Google account is not connected".to_string(),
        ));
    }
    let generation = account.auth_generation;
    let mut tokens = match crate::google::secrets::load_tokens_for_account_with_passphrase(
        root, &config, account_id, passphrase,
    ) {
        Ok(tokens) => tokens,
        Err(error) => {
            if Config::is_portable_workspace(root)
                && crate::google::secrets::is_missing_local_account_token(&error)
            {
                mark_missing_local_authorization(root, account_id, generation)?;
            }
            return Err(error);
        }
    };
    let credentials = crate::google::config::GoogleCredentials::load(&config)?;
    if tokens.client_id != credentials.client_id {
        mark_oauth_client_changed(root, account_id, generation)?;
        return Err(JinError::Auth(
            "Google OAuth client changed; reconnect this account before syncing.".to_string(),
        ));
    }
    if !tokens.is_expired() {
        return Ok((tokens, generation));
    }
    let refresh_token = tokens.refresh_token.clone().ok_or_else(|| {
        JinError::Auth("Google refresh token is missing; reconnect the account".to_string())
    })?;
    match crate::google::auth::refresh_access_token(
        &credentials,
        &refresh_token,
        crate::google::auth::GOOGLE_TOKEN_URL,
        &HttpPostAdapter(http),
    ) {
        Ok(refreshed) => tokens = refreshed,
        // Network/provider outages do not revoke the user's credentials.
        Err(error) if !matches!(&error, JinError::Auth(_)) => return Err(error),
        Err(error) => {
            let mut revoked = Config::load(root)?;
            let account = revoked.google_registry.account_mut(account_id)?;
            account.state = GoogleAccountState::NeedsReauth;
            account.auth_generation = account.auth_generation.saturating_add(1);
            revoked.save()?;
            let conn = crate::sync::state::open_sync_db(&revoked.sync_dir())?;
            crate::sync::state::clear_account_state_with_reason(
                &conn,
                crate::google::account::GOOGLE_PROVIDER,
                account_id.as_str(),
                "credentials_revoked",
            )?;
            return Err(error);
        }
    }
    let current = Config::load(root)?;
    let current_account = current.google_registry.account(account_id)?;
    if current_account.state != GoogleAccountState::Connected
        || current_account.auth_generation != generation
    {
        return Err(JinError::Auth(
            "Google credentials changed while refresh was in flight; refreshed token was discarded"
                .to_string(),
        ));
    }
    crate::google::secrets::save_tokens_for_account_with_passphrase(
        root, &current, account_id, &tokens, passphrase,
    )?;
    Ok((tokens, generation))
}

fn load_or_refresh_account_tokens_default<H: HttpClient>(
    root: &Path,
    account_id: &crate::google::account::GoogleAccountId,
    http: &H,
) -> crate::Result<(crate::google::secrets::TokenSet, u64)> {
    let _lock = acquire_refresh_lock(root, account_id)?;
    let config = Config::load(root)?;
    let account = config.google_registry.account(account_id)?;
    if account.state != GoogleAccountState::Connected {
        return Err(JinError::Auth(
            "Google account is not connected".to_string(),
        ));
    }
    let generation = account.auth_generation;
    let mut tokens =
        match crate::google::secrets::load_tokens_for_account(root, &config, account_id) {
            Ok(tokens) => tokens,
            Err(error) => {
                if Config::is_portable_workspace(root)
                    && crate::google::secrets::is_missing_local_account_token(&error)
                {
                    mark_missing_local_authorization(root, account_id, generation)?;
                }
                return Err(error);
            }
        };
    let credentials = crate::google::config::GoogleCredentials::load(&config)?;
    if tokens.client_id != credentials.client_id {
        mark_oauth_client_changed(root, account_id, generation)?;
        return Err(JinError::Auth(
            "Google OAuth client changed; reconnect this account before syncing.".to_string(),
        ));
    }
    if !tokens.is_expired() {
        return Ok((tokens, generation));
    }
    let refresh_token = tokens.refresh_token.clone().ok_or_else(|| {
        JinError::Auth("Google refresh token is missing; reconnect the account".to_string())
    })?;
    match crate::google::auth::refresh_access_token(
        &credentials,
        &refresh_token,
        crate::google::auth::GOOGLE_TOKEN_URL,
        &HttpPostAdapter(http),
    ) {
        Ok(refreshed) => tokens = refreshed,
        // Network/provider outages do not revoke the user's credentials.
        Err(error) if !matches!(&error, JinError::Auth(_)) => return Err(error),
        Err(error) => {
            let mut revoked = Config::load(root)?;
            let account = revoked.google_registry.account_mut(account_id)?;
            account.state = GoogleAccountState::NeedsReauth;
            account.auth_generation = account.auth_generation.saturating_add(1);
            revoked.save()?;
            let conn = crate::sync::state::open_sync_db(&revoked.sync_dir())?;
            crate::sync::state::clear_account_state_with_reason(
                &conn,
                crate::google::account::GOOGLE_PROVIDER,
                account_id.as_str(),
                "credentials_revoked",
            )?;
            return Err(error);
        }
    }
    let current = Config::load(root)?;
    let current_account = current.google_registry.account(account_id)?;
    if current_account.state != GoogleAccountState::Connected
        || current_account.auth_generation != generation
    {
        return Err(JinError::Auth(
            "Google credentials changed while refresh was in flight; refreshed token was discarded"
                .to_string(),
        ));
    }
    crate::google::secrets::save_tokens_for_account(root, &current, account_id, &tokens)?;
    Ok((tokens, generation))
}

/// Acquire a usable access token for a read-only provider operation.
///
/// This shares the credential generation checks used by sync, but performs no
/// import, export, or outbox drain. Callers such as event-detail hydration can
/// therefore repair provider facts after an ordinary one-hour token expiry.
pub fn load_or_refresh_account_tokens_for_readonly<H: HttpClient>(
    root: &Path,
    account_id: &crate::google::account::GoogleAccountId,
    http: &H,
) -> crate::Result<crate::google::secrets::TokenSet> {
    load_or_refresh_account_tokens_default(root, account_id, http).map(|(tokens, _)| tokens)
}

/// Deliver one already-saved routed event, without publishing unrelated work.
pub fn sync_event_with_http<H: HttpClient>(
    root: &Path,
    event_id: &str,
    http: &H,
) -> crate::Result<u32> {
    let cfg = Config::load(root)?;
    let target = crate::google::route_ownership::resolve_local(
        &cfg.events_dir(),
        event_id,
        &cfg.google_registry,
        true,
    )?;
    let (tokens, auth_generation) =
        load_or_refresh_account_tokens_default(root, &target.account_id, http)?;
    let cfg = Config::load(root)?;
    let calendar = cfg
        .google_registry
        .calendars
        .iter()
        .find(|calendar| {
            calendar.account_id == target.account_id
                && calendar.calendar_id == target.calendar_id
                && calendar.enabled
                && calendar.available
                && calendar.access_role.can_write()
        })
        .ok_or_else(|| {
            JinError::InvalidInput("Google calendar is unavailable or read-only".to_string())
        })?;
    let conn = crate::sync::state::open_sync_db(&cfg.sync_dir())?;
    let result = crate::google::multi_sync::drain_destination_event(
        root,
        &conn,
        &target,
        auth_generation,
        calendar.route_generation,
        &tokens,
        http,
        Some(event_id),
    );
    // Successful earlier operations must be visible even if a later one failed.
    crate::ops::api::refresh(root)?;
    let pushed = result?;
    // A successful Google DELETE leaves the canonical tombstone in place and
    // removes its remote mapping. Hydrating it would issue a GET for a
    // resource Google has just cancelled, turning a delivered cancellation
    // into a spurious follow-up failure.
    if crate::store::fs::read_event(&cfg.events_dir().join(format!("{event_id}.md")))?.is_deleted()
    {
        return Ok(pushed);
    }
    // Import the provider-confirmed conference response (also handles a later
    // retry while Google is still preparing the link). This refuses to replace
    // canonical data when unsent or paused changes remain.
    crate::ops::google_accounts::refresh_event_details(
        root,
        event_id,
        &target.account_id,
        &target.calendar_id,
        &tokens.access_token,
        http,
    )?;
    Ok(pushed)
}

/// Deliver one durable invitation response immediately after the person chose
/// it in the Notification Center.  The selected operation is the entire
/// provider-write scope: another pending edit on this event remains untouched.
///
/// `drain_invitation_response_operation` imports Google's confirmed attendee
/// state before completing the outbox row, so the returned notification is
/// immediately grounded in provider acknowledgement without whole-vault work.
pub fn deliver_invitation_response_with_http<H: HttpClient>(
    root: &Path,
    event_id: &str,
    operation_id: &str,
    http: &H,
) -> crate::Result<u32> {
    let cfg = Config::load(root)?;
    let target = crate::google::route_ownership::resolve_local(
        &cfg.events_dir(),
        event_id,
        &cfg.google_registry,
        true,
    )?;
    let (tokens, auth_generation) =
        load_or_refresh_account_tokens_default(root, &target.account_id, http)?;
    let cfg = Config::load(root)?;
    let calendar = cfg
        .google_registry
        .calendars
        .iter()
        .find(|calendar| {
            calendar.account_id == target.account_id
                && calendar.calendar_id == target.calendar_id
                && calendar.enabled
                && calendar.available
                && calendar.access_role.can_write()
        })
        .ok_or_else(|| {
            JinError::InvalidInput("Google calendar is unavailable or read-only".to_string())
        })?;
    let conn = crate::sync::state::open_sync_db(&cfg.sync_dir())?;
    let pushed = crate::google::multi_sync::drain_invitation_response_operation(
        root,
        &conn,
        &target,
        auth_generation,
        calendar.route_generation,
        &tokens,
        http,
        event_id,
        operation_id,
    )?;
    // `drain_invitation_response_operation` has already imported the exact
    // confirmed provider state and updated its durable notification attempt.
    // Do not run the whole-vault derived-index rebuild here: it can recover
    // unrelated work and delay a person waiting for this acknowledgement.
    Ok(pushed)
}

pub fn sync_all_with_http<H: HttpClient>(
    root: &Path,
    cfg: &Config,
    http: &H,
) -> crate::Result<AggregateSyncSummary> {
    let mut destinations = Vec::new();
    let mut errors: Vec<String> = cfg
        .google_registry
        .accounts
        .iter()
        .filter(|account| account.state == GoogleAccountState::NeedsReauth)
        .map(|account| {
            format!(
                "{}: Google sync needs authorization on this device. Reconnect this account in Settings.",
                account.alias
            )
        })
        .collect();
    let conn = crate::sync::state::open_sync_db(&cfg.sync_dir())?;
    let mut changed = false;
    let mut missing_local_authorization = HashSet::new();
    let mut refreshing_accounts = HashSet::new();
    for calendar in cfg.google_registry.calendars.iter().filter(|calendar| {
        calendar.enabled
            && calendar.available
            && cfg.google_registry.accounts.iter().any(|account| {
                account.id == calendar.account_id && account.state == GoogleAccountState::Connected
            })
    }) {
        if missing_local_authorization.contains(&calendar.account_id)
            || refreshing_accounts.contains(&calendar.account_id)
        {
            continue;
        }
        let target = crate::google::account::EventSyncTarget {
            account_id: calendar.account_id.clone(),
            calendar_id: calendar.calendar_id.clone(),
        };
        let (tokens, auth_generation) = match load_or_refresh_account_tokens_default(
            root,
            &target.account_id,
            http,
        ) {
            Ok(tokens) => tokens,
            Err(error) => {
                if is_calendar_sync_in_progress(&error) {
                    if refreshing_accounts.insert(target.account_id.clone()) {
                        errors.push("Google calendar update already in progress.".to_string());
                    }
                    continue;
                }
                if Config::is_portable_workspace(root)
                    && crate::google::secrets::is_missing_local_account_token(&error)
                {
                    if missing_local_authorization.insert(target.account_id.clone()) {
                        let alias = cfg
                            .google_registry
                            .account(&target.account_id)
                            .map(|account| account.alias.as_str())
                            .unwrap_or("Google account");
                        errors.push(format!(
                                "{alias}: Google sync needs authorization on this device. Reconnect this account in Settings."
                            ));
                    }
                    continue;
                }
                errors.push(format!(
                    "{}/{}: {error}",
                    target.account_id, target.calendar_id
                ));
                continue;
            }
        };
        match crate::google::multi_sync::pull_destination(
            root,
            &conn,
            &target,
            auth_generation,
            calendar.route_generation,
            &tokens,
            http,
        ) {
            Ok(mut result) => {
                match crate::google::multi_sync::drain_destination(
                    root,
                    &conn,
                    &target,
                    auth_generation,
                    calendar.route_generation,
                    &tokens,
                    http,
                ) {
                    Ok(count) => result.pushed = count,
                    Err(error) => {
                        if is_calendar_sync_in_progress(&error) {
                            if refreshing_accounts.insert(target.account_id.clone()) {
                                errors.push(
                                    "Google calendar update already in progress.".to_string(),
                                );
                            }
                        } else {
                            if matches!(&error, JinError::Auth(_)) {
                                if let Err(revoke_error) =
                                    mark_account_revoked(root, &target.account_id)
                                {
                                    result.errors.push(revoke_error.to_string());
                                }
                            }
                            result.errors.push(error.to_string());
                        }
                    }
                }
                changed |= result.changed || result.pulled > 0;
                destinations.push(result);
            }
            Err(error) => {
                if is_calendar_sync_in_progress(&error) {
                    if refreshing_accounts.insert(target.account_id.clone()) {
                        errors.push("Google calendar update already in progress.".to_string());
                    }
                    continue;
                }
                if matches!(&error, JinError::Auth(_)) {
                    if let Err(revoke_error) = mark_account_revoked(root, &target.account_id) {
                        errors.push(format!(
                            "{}/{}: {revoke_error}",
                            target.account_id, target.calendar_id
                        ));
                    }
                }
                errors.push(format!(
                    "{}/{}: {error}",
                    target.account_id, target.calendar_id
                ));
            }
        }
    }
    if changed {
        let mut index = crate::index::open(&cfg.index_path())?;
        errors.extend(
            crate::index::rebuild::rebuild(&mut index, root)?
                .into_iter()
                .map(|e| e.to_string()),
        );
    }
    if let Err(error) =
        crate::notification_center::reconcile_calendar_invitations(root, chrono::Utc::now())
    {
        errors.push(format!("notification center reconciliation: {error}"));
    }
    errors.extend(
        destinations
            .iter()
            .flat_map(|result| result.errors.iter().cloned()),
    );
    let pulled = destinations.iter().map(|result| result.pulled).sum();
    let pushed = destinations.iter().map(|result| result.pushed).sum();
    Ok(AggregateSyncSummary {
        status: if errors.is_empty() {
            "ok"
        } else if destinations.is_empty() {
            "error"
        } else {
            "partial"
        }
        .to_string(),
        destinations,
        pulled,
        pushed,
        errors,
    })
}

/// Pull every enabled, connected calendar without draining the local outbox.
///
/// The desktop watch uses this inbound-only path so checking for an invitation
/// can never publish a pending local edit or send an RSVP. Each account keeps
/// its own destination locks and errors, which lets healthy calendars continue
/// updating when another account is offline or needs reauthorization.
pub fn pull_all_inbound(root: &Path) -> crate::Result<AggregateSyncSummary> {
    let config = Config::load(root)?;
    pull_all_inbound_with_http(root, &config, &ReqwestClient)
}

pub fn pull_all_inbound_with_http<H: HttpClient>(
    root: &Path,
    cfg: &Config,
    http: &H,
) -> crate::Result<AggregateSyncSummary> {
    let mut destinations = Vec::new();
    let mut errors = Vec::new();

    for account in cfg
        .google_registry
        .accounts
        .iter()
        .filter(|account| account.state == GoogleAccountState::Connected)
    {
        let result = pull_account_inbound_with_http(root, cfg, &account.id, http)?;
        destinations.extend(result.destinations);
        errors.extend(result.errors);
    }

    if let Err(error) =
        crate::notification_center::reconcile_calendar_invitations(root, chrono::Utc::now())
    {
        errors.push(format!("notification center reconciliation: {error}"));
    }

    let pulled = destinations.iter().map(|result| result.pulled).sum();
    Ok(AggregateSyncSummary {
        status: if errors.is_empty() {
            "ok"
        } else if destinations.is_empty() {
            "error"
        } else {
            "partial"
        }
        .to_string(),
        destinations,
        pulled,
        pushed: 0,
        errors,
    })
}

/// Import remote events for one newly connected account without draining its
/// outbox. This seeds the Calendar view after CalendarList discovery without
/// publishing local changes.
///
/// Each provider request checks its account and route generation. A concurrent
/// manual sync or route change is rejected by the existing request guard before
/// it can advance a shared cursor out of order.
pub fn pull_account_inbound(
    root: &Path,
    account_id: &crate::google::account::GoogleAccountId,
) -> crate::Result<AggregateSyncSummary> {
    let config = Config::load(root)?;
    pull_account_inbound_with_http(root, &config, account_id, &ReqwestClient)
}

pub fn pull_account_inbound_with_http<H: HttpClient>(
    root: &Path,
    cfg: &Config,
    account_id: &crate::google::account::GoogleAccountId,
    http: &H,
) -> crate::Result<AggregateSyncSummary> {
    let account = cfg.google_registry.account(account_id)?;
    if account.state != GoogleAccountState::Connected {
        return Err(JinError::Auth(
            "Google account is not connected".to_string(),
        ));
    }

    let routes: Vec<_> = cfg
        .google_registry
        .calendars
        .iter()
        .filter(|calendar| {
            calendar.account_id == *account_id && calendar.enabled && calendar.available
        })
        .map(|calendar| (calendar.calendar_id.clone(), calendar.route_generation))
        .collect();
    let conn = crate::sync::state::open_sync_db(&cfg.sync_dir())?;
    let mut destinations = Vec::new();
    let mut errors = Vec::new();
    let mut changed = false;
    let mut refresh_busy = false;

    let (tokens, auth_generation) =
        match load_or_refresh_account_tokens_default(root, account_id, http) {
            Ok(tokens) => tokens,
            Err(error) => {
                let error = if is_calendar_sync_in_progress(&error) {
                    "Google calendar update already in progress.".to_string()
                } else {
                    error.to_string()
                };
                return Ok(AggregateSyncSummary {
                    status: "error".to_string(),
                    destinations,
                    pulled: 0,
                    pushed: 0,
                    errors: vec![error],
                });
            }
        };

    for (calendar_id, route_generation) in routes {
        if refresh_busy {
            break;
        }
        let target = crate::google::account::EventSyncTarget {
            account_id: account_id.clone(),
            calendar_id,
        };
        match crate::google::multi_sync::pull_destination(
            root,
            &conn,
            &target,
            auth_generation,
            route_generation,
            &tokens,
            http,
        ) {
            Ok(result) => {
                changed |= result.changed || result.pulled > 0;
                destinations.push(result);
            }
            Err(error) => {
                if is_calendar_sync_in_progress(&error) {
                    errors.push("Google calendar update already in progress.".to_string());
                    refresh_busy = true;
                    continue;
                }
                // A first-import failure must not undo successful OAuth. A
                // calendar-specific authorization change or concurrent manual
                // sync is retriable from Settings or the normal Sync action.
                errors.push(format!(
                    "{}/{}: {error}",
                    target.account_id, target.calendar_id
                ));
            }
        }
    }

    if changed {
        let mut index = crate::index::open(&cfg.index_path())?;
        errors.extend(
            crate::index::rebuild::rebuild(&mut index, root)?
                .into_iter()
                .map(|error| error.to_string()),
        );
    }
    errors.extend(
        destinations
            .iter()
            .flat_map(|result| result.errors.iter().cloned()),
    );
    let pulled = destinations.iter().map(|result| result.pulled).sum();
    Ok(AggregateSyncSummary {
        status: if errors.is_empty() {
            "ok"
        } else if destinations.is_empty() {
            "error"
        } else {
            "partial"
        }
        .to_string(),
        destinations,
        pulled,
        pushed: 0,
        errors,
    })
}

pub fn sync_all_with_http_and_passphrase<H: HttpClient>(
    root: &Path,
    cfg: &Config,
    http: &H,
    passphrase: &str,
) -> crate::Result<AggregateSyncSummary> {
    let mut destinations = Vec::new();
    let mut errors: Vec<String> = cfg
        .google_registry
        .accounts
        .iter()
        .filter(|account| account.state == GoogleAccountState::NeedsReauth)
        .map(|account| {
            format!(
                "{}: Google sync needs authorization on this device. Reconnect this account in Settings.",
                account.alias
            )
        })
        .collect();
    let conn = crate::sync::state::open_sync_db(&cfg.sync_dir())?;
    let mut changed = false;
    let mut missing_local_authorization = HashSet::new();
    let mut refreshing_accounts = HashSet::new();
    for calendar in cfg.google_registry.calendars.iter().filter(|calendar| {
        calendar.enabled
            && calendar.available
            && cfg.google_registry.accounts.iter().any(|account| {
                account.id == calendar.account_id && account.state == GoogleAccountState::Connected
            })
    }) {
        if missing_local_authorization.contains(&calendar.account_id)
            || refreshing_accounts.contains(&calendar.account_id)
        {
            continue;
        }
        let target = crate::google::account::EventSyncTarget {
            account_id: calendar.account_id.clone(),
            calendar_id: calendar.calendar_id.clone(),
        };
        let (tokens, auth_generation) = match load_or_refresh_account_tokens(
            root,
            &target.account_id,
            http,
            passphrase,
        ) {
            Ok(tokens) => tokens,
            Err(error) => {
                if is_calendar_sync_in_progress(&error) {
                    if refreshing_accounts.insert(target.account_id.clone()) {
                        errors.push("Google calendar update already in progress.".to_string());
                    }
                    continue;
                }
                if Config::is_portable_workspace(root)
                    && crate::google::secrets::is_missing_local_account_token(&error)
                {
                    if missing_local_authorization.insert(target.account_id.clone()) {
                        let alias = cfg
                            .google_registry
                            .account(&target.account_id)
                            .map(|account| account.alias.as_str())
                            .unwrap_or("Google account");
                        errors.push(format!(
                                "{alias}: Google sync needs authorization on this device. Reconnect this account in Settings."
                            ));
                    }
                    continue;
                }
                errors.push(format!(
                    "{}/{}: {error}",
                    target.account_id, target.calendar_id
                ));
                continue;
            }
        };
        match crate::google::multi_sync::pull_destination(
            root,
            &conn,
            &target,
            auth_generation,
            calendar.route_generation,
            &tokens,
            http,
        ) {
            Ok(mut result) => {
                match crate::google::multi_sync::drain_destination(
                    root,
                    &conn,
                    &target,
                    auth_generation,
                    calendar.route_generation,
                    &tokens,
                    http,
                ) {
                    Ok(count) => result.pushed = count,
                    Err(error) => {
                        if is_calendar_sync_in_progress(&error) {
                            if refreshing_accounts.insert(target.account_id.clone()) {
                                errors.push(
                                    "Google calendar update already in progress.".to_string(),
                                );
                            }
                        } else {
                            if matches!(&error, JinError::Auth(_)) {
                                if let Err(revoke_error) =
                                    mark_account_revoked(root, &target.account_id)
                                {
                                    result.errors.push(revoke_error.to_string());
                                }
                            }
                            result.errors.push(error.to_string());
                        }
                    }
                }
                changed |= result.changed || result.pulled > 0;
                destinations.push(result);
            }
            Err(error) => {
                if is_calendar_sync_in_progress(&error) {
                    if refreshing_accounts.insert(target.account_id.clone()) {
                        errors.push("Google calendar update already in progress.".to_string());
                    }
                    continue;
                }
                if matches!(&error, JinError::Auth(_)) {
                    if let Err(revoke_error) = mark_account_revoked(root, &target.account_id) {
                        errors.push(format!(
                            "{}/{}: {revoke_error}",
                            target.account_id, target.calendar_id
                        ));
                    }
                }
                errors.push(format!(
                    "{}/{}: {error}",
                    target.account_id, target.calendar_id
                ));
            }
        }
    }
    if changed {
        let mut index = crate::index::open(&cfg.index_path())?;
        let diagnostics = crate::index::rebuild::rebuild(&mut index, root)?;
        errors.extend(diagnostics.into_iter().map(|error| error.to_string()));
    }
    if let Err(error) =
        crate::notification_center::reconcile_calendar_invitations(root, chrono::Utc::now())
    {
        errors.push(format!("notification center reconciliation: {error}"));
    }
    errors.extend(
        destinations
            .iter()
            .flat_map(|result| result.errors.iter().cloned()),
    );
    let pulled = destinations.iter().map(|result| result.pulled).sum();
    let pushed = destinations.iter().map(|result| result.pushed).sum();
    Ok(AggregateSyncSummary {
        status: if errors.is_empty() {
            "ok"
        } else if destinations.is_empty() {
            "error"
        } else {
            "partial"
        }
        .to_string(),
        destinations,
        pulled,
        pushed,
        errors,
    })
}

impl SyncSummary {
    fn from_result(r: &SyncResult) -> Self {
        // Status reflects the POST-RESOLUTION state:
        //   "ok"       — clean sync (including auto-resolved conflicts)
        //   "partial"  — errors occurred but no unresolved conflicts
        //   "conflict" — genuinely unresolved conflicts remain (none expected in MVP)
        let status = if !r.conflicts.is_empty() {
            "conflict"
        } else if !r.errors.is_empty() {
            "partial"
        } else {
            "ok"
        };
        SyncSummary {
            status: status.to_string(),
            pulled: r.pulled,
            pushed: r.pushed,
            resolved: r.resolved,
            conflicts: r.conflicts.len() as u32,
            audit_log_path: None, // populated by sync_with_http
            errors: r.errors.clone(),
        }
    }
}

// ── Entry point (production: real network) ────────────────────────────────────

/// Run a full sync cycle using the real network and stored tokens.
///
/// Returns `JinError::Auth` (exit 5) when no tokens are stored or refresh fails.
/// Returns `JinError::Offline` (exit 6) on network errors.
pub fn sync(root: &Path) -> crate::Result<SyncSummary> {
    let cfg = Config::load(root)?;
    sync_with_http(root, &cfg, &ReqwestClient)
}

/// Run sync with a custom HTTP client (for offline tests — inject `MockHttpClient`).
pub fn sync_with_http<H: HttpClient>(
    root: &Path,
    cfg: &Config,
    http: &H,
) -> crate::Result<SyncSummary> {
    if cfg.google_v2_active() {
        let aggregate = sync_all_with_http(root, cfg, http)?;
        return Ok(SyncSummary {
            status: aggregate.status,
            pulled: aggregate.pulled,
            pushed: aggregate.pushed,
            resolved: 0,
            conflicts: 0,
            audit_log_path: None,
            errors: aggregate.errors,
        });
    }
    cfg.ensure_singleton_write_allowed()?;
    // Load stored tokens — fails with Auth if not authenticated
    let mut tokens = load_tokens(root, cfg).map_err(|_| {
        JinError::Auth(
            "Not authenticated. Run 'jin auth login' to connect to Google Calendar.".to_string(),
        )
    })?;

    let result = run_sync(root, cfg, &mut tokens, http)?;
    let mut summary = SyncSummary::from_result(&result);

    // Populate audit_log_path if the file was created during this run.
    let audit_path = cfg.sync_dir().join("audit.jsonl");
    if audit_path.exists() {
        summary.audit_log_path = Some(audit_path.to_string_lossy().into_owned());
    }

    Ok(summary)
}

/// Run sync with a custom HTTP client, providing the token-decryption passphrase
/// explicitly rather than reading it from `JIN_TOKEN_PASSPHRASE`.
///
/// This is the preferred entry point for offline tests: it eliminates all
/// global-env-var mutations so tests can run safely in parallel.
pub fn sync_with_http_and_passphrase<H: HttpClient>(
    root: &Path,
    cfg: &Config,
    http: &H,
    passphrase: &str,
) -> crate::Result<SyncSummary> {
    if cfg.google_v2_active() {
        let aggregate = sync_all_with_http_and_passphrase(root, cfg, http, passphrase)?;
        return Ok(SyncSummary {
            status: aggregate.status,
            pulled: aggregate.pulled,
            pushed: aggregate.pushed,
            resolved: 0,
            conflicts: 0,
            audit_log_path: None,
            errors: aggregate.errors,
        });
    }
    let mut tokens = load_tokens_with_passphrase(root, cfg, passphrase).map_err(|_| {
        JinError::Auth(
            "Not authenticated. Run 'jin auth login' to connect to Google Calendar.".to_string(),
        )
    })?;

    let result = run_sync(root, cfg, &mut tokens, http)?;
    let mut summary = SyncSummary::from_result(&result);

    let audit_path = cfg.sync_dir().join("audit.jsonl");
    if audit_path.exists() {
        summary.audit_log_path = Some(audit_path.to_string_lossy().into_owned());
    }

    Ok(summary)
}

#[cfg(test)]
mod initial_import_tests {
    use super::*;
    use crate::google::account::{DiscoveredCalendar, GoogleAccessRole, GOOGLE_ISSUER};
    use crate::google::client::{HttpResponse, MockHttpClient};
    use crate::google::config::GoogleOAuthMode;
    use crate::google::secrets::TokenSet;
    use crate::model::event::{EventSource, EventStatus, TemporalValue, ValueType};

    #[test]
    fn initial_import_uses_only_the_inbound_calendar_request() {
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let mut config = Config::load(root.path()).unwrap();
        let account_id = config.google_registry.add_pending_account("Pilot").unwrap();
        config
            .google_registry
            .account_mut(&account_id)
            .unwrap()
            .bind_subject(
                GOOGLE_ISSUER,
                "pilot-subject",
                Some("me@example.test".to_string()),
            )
            .unwrap();
        config
            .google_registry
            .reconcile_calendars(
                &account_id,
                vec![DiscoveredCalendar {
                    calendar_id: "primary".to_string(),
                    name: "Primary".to_string(),
                    primary: true,
                    access_role: GoogleAccessRole::Owner,
                    allowed_conference_solution_types: Vec::new(),
                }],
            )
            .unwrap();
        config.save().unwrap();

        let target = crate::google::account::EventSyncTarget {
            account_id,
            calendar_id: "primary".to_string(),
        };
        let conn = crate::sync::state::open_sync_db(&config.sync_dir()).unwrap();
        let http = MockHttpClient::new(vec![HttpResponse {
            status: 200,
            body: serde_json::json!({ "items": [], "nextSyncToken": "first-token" }),
            etag: None,
        }]);
        let tokens = TokenSet {
            access_token: "test-access".to_string(),
            refresh_token: None,
            expires_at: 9_999_999_999,
            scope: "calendar.events".to_string(),
            client_id: "test.apps.googleusercontent.com".to_string(),
            account: None,
        };

        let result = crate::google::multi_sync::pull_destination(
            root.path(),
            &conn,
            &target,
            1,
            0,
            &tokens,
            &http,
        )
        .unwrap();

        assert_eq!(result.pushed, 0);
        assert_eq!(http.requested_posts(), Vec::new());
        assert_eq!(http.requested_patches(), Vec::new());
        assert_eq!(http.requested_urls().len(), 1);
    }

    #[test]
    fn event_scoped_cancellation_delivers_once_without_hydrating_the_tombstone() {
        let _passphrase = crate::test_support::EnvGuard::set(
            "JIN_TOKEN_PASSPHRASE",
            "event-cancellation-test-passphrase",
            &crate::test_support::PASSPHRASE_ENV_LOCK,
        );
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let mut config = Config::load(root.path()).unwrap();
        config.token_backend = "file".to_string();
        config.google.oauth_mode = Some(GoogleOAuthMode::Sovereign);
        config.google.client_id = Some("test.apps.googleusercontent.com".to_string());
        config.google.client_secret = Some("test-client-secret".to_string());
        let account_id = config.google_registry.add_pending_account("Pilot").unwrap();
        config
            .google_registry
            .account_mut(&account_id)
            .unwrap()
            .bind_subject(
                GOOGLE_ISSUER,
                "pilot-subject",
                Some("me@example.com".to_string()),
            )
            .unwrap();
        config
            .google_registry
            .reconcile_calendars(
                &account_id,
                vec![DiscoveredCalendar {
                    calendar_id: "primary".to_string(),
                    name: "Primary".to_string(),
                    primary: true,
                    access_role: GoogleAccessRole::Owner,
                    allowed_conference_solution_types: Vec::new(),
                }],
            )
            .unwrap();
        config.save().unwrap();
        let tokens = TokenSet {
            access_token: "test-access".to_string(),
            refresh_token: None,
            expires_at: 9_999_999_999,
            scope: "calendar.events".to_string(),
            client_id: "test.apps.googleusercontent.com".to_string(),
            account: None,
        };
        crate::google::secrets::save_tokens_for_account(root.path(), &config, &account_id, &tokens)
            .unwrap();

        let mut event = crate::ops::events::build_event(
            crate::ops::events::CreateEventParams {
                title: "Cancelled meeting".to_string(),
                body: String::new(),
                start: TemporalValue::Date("2026-08-03".parse().unwrap()),
                end: TemporalValue::Date("2026-08-04".parse().unwrap()),
                start_value_type: ValueType::Date,
                end_value_type: ValueType::Date,
                is_all_day: true,
                start_tzid: None,
                end_tzid: None,
                floating: false,
                ical_uid: None,
                description: None,
                location: None,
                attendees: None,
                conference_data: None,
                reminders: None,
            },
            None,
        )
        .unwrap();
        event.frontmatter.source = EventSource::Jin;
        event.frontmatter.calendar_id = "primary".to_string();
        event.frontmatter.status = EventStatus::Cancelled;
        let bytes = crate::store::fs::render_event_bytes(&event).unwrap();
        crate::store::fs::write_event(&config.events_dir(), &event).unwrap();
        let target =
            crate::google::account::EventSyncTarget::new(account_id.clone(), "primary").unwrap();
        crate::google::route_ownership::write(&config.events_dir(), event.id(), &target).unwrap();
        let destination =
            crate::sync::state::SyncDestination::google(account_id.to_string(), "primary");
        let conn = crate::sync::state::open_sync_db(&config.sync_dir()).unwrap();
        crate::sync::state::upsert_scoped_entry(
            &conn,
            &crate::sync::state::ScopedEventSyncEntry {
                destination: destination.clone(),
                jin_id: event.id().to_string(),
                recurrence_key: crate::sync::state::MASTER_RECURRENCE_KEY.to_string(),
                google_event_id: Some("remote-event".to_string()),
                ical_uid: event.frontmatter.ical_uid.clone(),
                etag: Some("\"etag\"".to_string()),
                google_updated: None,
                last_synced_at: None,
            },
        )
        .unwrap();
        crate::sync::state::enqueue_outbox(
            &conn,
            &crate::sync::state::OutboxOperation {
                operation_id: "cancel-once".to_string(),
                destination,
                jin_id: event.id().to_string(),
                recurrence_key: crate::sync::state::MASTER_RECURRENCE_KEY.to_string(),
                google_event_id: Some("remote-event".to_string()),
                operation: crate::sync::state::OutboxOperationKind::Delete,
                base_etag: Some("\"etag\"".to_string()),
                canonical_revision: format!("sha256:{:x}", Sha256::digest(bytes)),
                auth_generation: 1,
                route_generation: 0,
                payload: Some(serde_json::json!({ "_jinGuestUpdatePolicy": "none" })),
                state: "pending".to_string(),
                pause_reason: None,
                reviewed: false,
            },
        )
        .unwrap();
        let http = MockHttpClient::new(vec![HttpResponse {
            status: 204,
            body: serde_json::Value::Null,
            etag: None,
        }]);

        assert_eq!(
            sync_event_with_http(root.path(), event.id(), &http).unwrap(),
            1
        );
        assert_eq!(http.requested_urls().len(), 1);
        assert!(http.requested_urls()[0].ends_with("/events/remote-event?sendUpdates=none"));
    }

    #[test]
    fn destination_pull_lock_releases_when_the_owner_drops() {
        let root = tempfile::tempdir().unwrap();
        let account_id = crate::google::account::GoogleAccountId::parse("pilot").unwrap();
        let target = crate::google::account::EventSyncTarget {
            account_id,
            calendar_id: "primary".to_string(),
        };
        let first = acquire_destination_pull_lock(root.path(), &target).unwrap();
        assert!(matches!(
            acquire_destination_pull_lock(root.path(), &target),
            Err(JinError::OperationBlocked { ref operation_id, ref reason })
                if operation_id == CALENDAR_SYNC_IN_PROGRESS
                    && reason == CALENDAR_SYNC_IN_PROGRESS
        ));
        drop(first);
        acquire_destination_pull_lock(root.path(), &target).unwrap();
    }

    fn refresh_lock_path(
        root: &Path,
        account_id: &crate::google::account::GoogleAccountId,
    ) -> PathBuf {
        Config::state_dir(root)
            .unwrap()
            .join("sync")
            .join("accounts")
            .join(account_id.as_str())
            .join("refresh.lock")
    }

    #[test]
    fn refresh_lock_preserves_an_ambiguous_legacy_marker_until_it_is_retired() {
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let account_id = crate::google::account::GoogleAccountId::parse("pilot").unwrap();
        let path = refresh_lock_path(root.path(), &account_id);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, []).unwrap();

        assert!(matches!(
            acquire_refresh_lock(root.path(), &account_id),
            Err(JinError::OperationBlocked { ref operation_id, ref reason })
                if operation_id == "calendar_sync_in_progress"
                    && reason == "calendar_sync_in_progress"
        ));
        let backup = root.path().join("confirmed-stale-refresh.lock");
        std::fs::rename(&path, &backup).unwrap();

        let first = acquire_refresh_lock(root.path(), &account_id).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), REFRESH_LOCK_MARKER);
        drop(first);

        acquire_refresh_lock(root.path(), &account_id).unwrap();
        assert!(
            path.exists(),
            "the stable lock inode is never removed on drop"
        );
    }

    #[test]
    fn refresh_lock_recovers_after_child_process_exits() {
        const CHILD_ROOT: &str = "JIN_REFRESH_LOCK_CHILD_ROOT";
        const TEST_NAME: &str =
            "ops::sync::initial_import_tests::refresh_lock_recovers_after_child_process_exits";
        let account_id = crate::google::account::GoogleAccountId::parse("pilot").unwrap();

        if let Some(root) = std::env::var_os(CHILD_ROOT) {
            let _lock = acquire_refresh_lock(Path::new(&root), &account_id).unwrap();
            // This exits the process without running the guard's destructor.
            // The operating system must still release the advisory lock.
            std::process::exit(0);
        }

        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--exact")
            .arg(TEST_NAME)
            .arg("--nocapture")
            .env(CHILD_ROOT, root.path())
            .status()
            .unwrap();
        assert!(status.success());

        acquire_refresh_lock(root.path(), &account_id).unwrap();
        assert!(refresh_lock_path(root.path(), &account_id).exists());
    }

    #[cfg(unix)]
    #[test]
    fn refresh_lock_rejects_a_symlink() {
        use std::os::unix::fs::symlink;

        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let account_id = crate::google::account::GoogleAccountId::parse("pilot").unwrap();
        let path = refresh_lock_path(root.path(), &account_id);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let target = root.path().join("not-a-lock");
        std::fs::write(&target, "safe").unwrap();
        symlink(&target, &path).unwrap();

        assert!(matches!(
            acquire_refresh_lock(root.path(), &account_id),
            Err(JinError::Integrity(_))
        ));
        assert_eq!(std::fs::read_to_string(target).unwrap(), "safe");
    }

    #[test]
    fn full_sync_reports_one_busy_account_without_provider_work_or_reauth() {
        let _passphrase = crate::test_support::EnvGuard::set(
            "JIN_TOKEN_PASSPHRASE",
            "refresh-lock-test-passphrase",
            &crate::test_support::PASSPHRASE_ENV_LOCK,
        );
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let mut config = Config::load(root.path()).unwrap();
        config.token_backend = "file".to_string();
        config.google.oauth_mode = Some(GoogleOAuthMode::Sovereign);
        config.google.client_id = Some("test.apps.googleusercontent.com".to_string());
        config.google.client_secret = Some("test-client-secret".to_string());
        let account_id = config.google_registry.add_pending_account("Pilot").unwrap();
        config
            .google_registry
            .account_mut(&account_id)
            .unwrap()
            .bind_subject(GOOGLE_ISSUER, "pilot-subject", None)
            .unwrap();
        config
            .google_registry
            .reconcile_calendars(
                &account_id,
                vec![
                    DiscoveredCalendar {
                        calendar_id: "primary".to_string(),
                        name: "Primary".to_string(),
                        primary: true,
                        access_role: GoogleAccessRole::Owner,
                        allowed_conference_solution_types: Vec::new(),
                    },
                    DiscoveredCalendar {
                        calendar_id: "secondary".to_string(),
                        name: "Secondary".to_string(),
                        primary: false,
                        access_role: GoogleAccessRole::Owner,
                        allowed_conference_solution_types: Vec::new(),
                    },
                ],
            )
            .unwrap();
        assert_eq!(
            config
                .google_registry
                .calendars
                .iter()
                .filter(|calendar| calendar.enabled)
                .count(),
            2,
            "the lock must suppress the whole account, not just its first calendar"
        );
        config.save().unwrap();
        crate::google::secrets::save_tokens_for_account(
            root.path(),
            &config,
            &account_id,
            &TokenSet {
                access_token: "test-access".to_string(),
                refresh_token: None,
                expires_at: 9_999_999_999,
                scope: "calendar.events".to_string(),
                client_id: "test.apps.googleusercontent.com".to_string(),
                account: None,
            },
        )
        .unwrap();
        let lock = acquire_refresh_lock(root.path(), &account_id).unwrap();
        let http = MockHttpClient::new(Vec::new());

        let summary = sync_all_with_http(root.path(), &config, &http).unwrap();

        assert_eq!(summary.status, "error");
        assert_eq!(
            summary.errors,
            vec!["Google calendar update already in progress."]
        );
        assert!(summary.destinations.is_empty());
        assert!(http.requested_urls().is_empty());
        assert!(http.requested_posts().is_empty());
        assert!(http.requested_patches().is_empty());
        let passphrase_summary = sync_all_with_http_and_passphrase(
            root.path(),
            &config,
            &http,
            "refresh-lock-test-passphrase",
        )
        .unwrap();
        assert_eq!(
            passphrase_summary.errors,
            vec!["Google calendar update already in progress."]
        );
        assert!(http.requested_urls().is_empty());
        assert!(http.requested_posts().is_empty());
        assert!(http.requested_patches().is_empty());
        assert_eq!(
            Config::load(root.path())
                .unwrap()
                .google_registry
                .account(&account_id)
                .unwrap()
                .state,
            GoogleAccountState::Connected
        );
        drop(lock);

        let target = crate::google::account::EventSyncTarget {
            account_id: account_id.clone(),
            calendar_id: "primary".to_string(),
        };
        let destination_lock = acquire_destination_pull_lock(root.path(), &target).unwrap();
        let destination_summary = sync_all_with_http(root.path(), &config, &http).unwrap();
        assert_eq!(
            destination_summary.errors,
            vec!["Google calendar update already in progress."]
        );
        assert!(destination_summary.destinations.is_empty());
        assert!(http.requested_urls().is_empty());
        assert!(http.requested_posts().is_empty());
        assert!(http.requested_patches().is_empty());
        assert_eq!(
            Config::load(root.path())
                .unwrap()
                .google_registry
                .account(&account_id)
                .unwrap()
                .state,
            GoogleAccountState::Connected
        );
        drop(destination_lock);
    }

    #[test]
    fn periodic_inbound_watch_imports_once_and_never_drains_local_work() {
        let _passphrase = crate::test_support::EnvGuard::set(
            "JIN_TOKEN_PASSPHRASE",
            "initial-import-test-passphrase",
            &crate::test_support::PASSPHRASE_ENV_LOCK,
        );
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let mut config = Config::load(root.path()).unwrap();
        config.token_backend = "file".to_string();
        config.google.oauth_mode = Some(GoogleOAuthMode::Sovereign);
        config.google.client_id = Some("test.apps.googleusercontent.com".to_string());
        config.google.client_secret = Some("test-client-secret".to_string());
        let account_id = config.google_registry.add_pending_account("Pilot").unwrap();
        config
            .google_registry
            .account_mut(&account_id)
            .unwrap()
            .bind_subject(GOOGLE_ISSUER, "pilot-subject", None)
            .unwrap();
        config
            .google_registry
            .reconcile_calendars(
                &account_id,
                vec![
                    DiscoveredCalendar {
                        calendar_id: "enabled".to_string(),
                        name: "Enabled".to_string(),
                        primary: true,
                        access_role: GoogleAccessRole::Owner,
                        allowed_conference_solution_types: Vec::new(),
                    },
                    DiscoveredCalendar {
                        calendar_id: "disabled".to_string(),
                        name: "Disabled".to_string(),
                        primary: false,
                        access_role: GoogleAccessRole::Owner,
                        allowed_conference_solution_types: Vec::new(),
                    },
                ],
            )
            .unwrap();
        config
            .google_registry
            .calendars
            .iter_mut()
            .find(|calendar| calendar.calendar_id == "disabled")
            .unwrap()
            .enabled = false;
        config.save().unwrap();
        let tokens = TokenSet {
            access_token: "test-access".to_string(),
            refresh_token: None,
            expires_at: 9_999_999_999,
            scope: "calendar.events".to_string(),
            client_id: "test.apps.googleusercontent.com".to_string(),
            account: None,
        };
        crate::google::secrets::save_tokens_for_account(root.path(), &config, &account_id, &tokens)
            .unwrap();
        let conn = crate::sync::state::open_sync_db(&config.sync_dir()).unwrap();
        crate::sync::state::enqueue_dirty(&conn, "queued-local-event").unwrap();
        let http = MockHttpClient::new(vec![HttpResponse {
            status: 200,
            body: serde_json::json!({
                "items": [{
                    "id": "remote-event",
                    "iCalUID": "remote-event@example.test",
                    "etag": "\\\"etag\\\"",
                    "status": "confirmed",
                    "summary": "Incoming",
                    "organizer": {"email": "organizer@example.test"},
                    "attendees": [{
                        "email": "me@example.test",
                        "self": true,
                        "responseStatus": "needsAction"
                    }],
                    "start": {"dateTime": "2027-07-01T14:00:00", "timeZone": "America/Sao_Paulo"},
                    "end": {"dateTime": "2027-07-01T14:30:00", "timeZone": "America/Sao_Paulo"},
                    "sequence": 0,
                    "created": "2026-06-01T00:00:00Z",
                    "updated": "2026-06-26T09:00:00Z"
                }],
                "nextSyncToken": "enabled-token"
            }),
            etag: None,
        }]);

        let summary = pull_all_inbound_with_http(root.path(), &config, &http).unwrap();

        assert_eq!(summary.pulled, 1);
        assert_eq!(summary.pushed, 0);
        assert_eq!(http.requested_urls().len(), 1);
        assert!(http.requested_urls()[0].contains("enabled"));
        assert!(http.requested_posts().is_empty());
        assert!(http.requested_patches().is_empty());
        assert_eq!(
            crate::sync::state::list_route_outbox_for_drain(
                &conn,
                &crate::sync::state::SyncDestination::google(
                    account_id.to_string(),
                    "enabled".to_string()
                ),
            )
            .unwrap()
            .len(),
            0,
        );
        assert!(root
            .path()
            .join("events")
            .read_dir()
            .unwrap()
            .next()
            .is_some());

        // The next watch reads the incremental cursor. It observes no new
        // invitation and still must not drain the queued local operation.
        let second_poll = MockHttpClient::new(vec![HttpResponse {
            status: 200,
            body: serde_json::json!({ "items": [], "nextSyncToken": "enabled-token-next" }),
            etag: None,
        }]);
        let second = pull_all_inbound_with_http(root.path(), &config, &second_poll).unwrap();
        assert_eq!(second.pulled, 0);
        assert_eq!(second.pushed, 0);
        assert!(second_poll.requested_posts().is_empty());
        assert!(second_poll.requested_patches().is_empty());
        let mut center = crate::notification_center::NotificationCenter::open(
            &config.notification_center_path(),
        )
        .unwrap();
        assert_eq!(
            center
                .list(
                    &crate::notification_center::NotificationListRequest::default(),
                    chrono::Utc::now(),
                )
                .unwrap()
                .items
                .len(),
            1,
            "an inbound needsAction invitation is durable and a second poll is idempotent"
        );

        // A cancellation-only page changes the canonical event without
        // increasing `pulled`. The watch must still rebuild the indexed
        // projection before it signals the GUI.
        let cancellation_poll = MockHttpClient::new(vec![HttpResponse {
            status: 200,
            body: serde_json::json!({
                "items": [{"id": "remote-event", "status": "cancelled"}],
                "nextSyncToken": "enabled-token-cancelled"
            }),
            etag: None,
        }]);
        let cancellation =
            pull_all_inbound_with_http(root.path(), &config, &cancellation_poll).unwrap();
        assert_eq!(cancellation.pulled, 0);
        assert!(cancellation.destinations.iter().any(|route| route.changed));
        assert!(
            crate::ops::api::list_events(root.path(), false)
                .unwrap()
                .is_empty(),
            "the rebuilt indexed projection must exclude the cancelled invitation"
        );
    }
}
