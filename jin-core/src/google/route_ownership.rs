//! Durable canonical route ownership without changing the public EventFrontmatter shape.
//!
//! Each routed event has a sibling `<event-id>.route.json` in `events/`. The
//! markdown schema remains source-compatible while route validation survives a
//! destroyed/rebuilt SQLite cache.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

use crate::google::account::{
    EventSyncTarget, GoogleAccount, GoogleAccountId, GoogleRegistry, GOOGLE_PROVIDER,
};
use crate::JinError;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CanonicalRouteOwnership {
    pub schema_version: u32,
    pub provider: String,
    #[serde(
        default = "portable_account_marker",
        skip_serializing_if = "is_portable_account_marker"
    )]
    pub account_id: GoogleAccountId,
    pub calendar_id: String,
    /// Verified provider identity, portable across the device-local account
    /// ids used by separate Jin installations. Older v1 routes are upgraded
    /// by the device that still owns their original local account id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_issuer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_subject: Option<String>,
    /// Provider resource identity is canonical metadata for a portable vault.
    /// Each device keeps its own ETag and cursor in local sync state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub google_event_id: Option<String>,
    /// Exact named source timezone supplied by Google for the start value.
    /// Absent is meaningful: a UTC storage normalization must not be shown as
    /// a provider claim for an offset-only payload or an older route.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_start_tzid: Option<String>,
    #[serde(default = "default_recurrence_key")]
    pub recurrence_key: String,
    /// Digest of the canonical markdown after its last confirmed provider
    /// projection/write. Shared so another device can recognize an unsent
    /// vault edit without seeing this device's private outbox.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_clean_digest: Option<String>,
}

fn default_recurrence_key() -> String {
    crate::sync::state::MASTER_RECURRENCE_KEY.to_string()
}

fn path(events_dir: &Path, event_id: &str) -> PathBuf {
    events_dir.join(format!("{event_id}.route.json"))
}

fn is_portable_account_marker(id: &GoogleAccountId) -> bool {
    id.as_str() == "portable"
}

fn portable_account_marker() -> GoogleAccountId {
    GoogleAccountId::parse("portable").expect("portable account marker is valid")
}

pub fn write(events_dir: &Path, event_id: &str, target: &EventSyncTarget) -> crate::Result<()> {
    write_ownership(events_dir, event_id, target, None)
}

/// Write a portable route binding after OAuth has independently verified the
/// Google identity. Credentials remain local; this stores only the immutable
/// provider subject needed to select the equivalent local account elsewhere.
pub fn write_bound(
    events_dir: &Path,
    event_id: &str,
    target: &EventSyncTarget,
    account: &GoogleAccount,
) -> crate::Result<()> {
    let issuer = account.provider_issuer.as_deref().ok_or_else(|| {
        JinError::Auth(
            "Google account identity must be verified before routing an event".to_string(),
        )
    })?;
    let subject = account.provider_subject.as_deref().ok_or_else(|| {
        JinError::Auth(
            "Google account identity must be verified before routing an event".to_string(),
        )
    })?;
    write_ownership(events_dir, event_id, target, Some((issuer, subject)))
}

fn write_ownership(
    events_dir: &Path,
    event_id: &str,
    target: &EventSyncTarget,
    identity: Option<(&str, &str)>,
) -> crate::Result<()> {
    std::fs::create_dir_all(events_dir)?;
    let destination = path(events_dir, event_id);
    let tmp = destination.with_extension(format!("route.json.tmp-{}", crate::id::new_ulid()));
    let ownership = CanonicalRouteOwnership {
        schema_version: if identity.is_some() { 2 } else { 1 },
        provider: GOOGLE_PROVIDER.to_string(),
        account_id: if identity.is_some() {
            portable_account_marker()
        } else {
            target.account_id.clone()
        },
        calendar_id: target.calendar_id.clone(),
        provider_issuer: identity.map(|identity| identity.0.to_string()),
        provider_subject: identity.map(|identity| identity.1.to_string()),
        google_event_id: None,
        provider_start_tzid: None,
        recurrence_key: default_recurrence_key(),
        last_clean_digest: None,
    };
    std::fs::write(
        &tmp,
        serde_json::to_vec_pretty(&ownership)
            .map_err(|error| JinError::Integrity(format!("serialize event route: {error}")))?,
    )?;
    std::fs::rename(tmp, destination)?;
    Ok(())
}

/// Persist only a provider-declared IANA source identity. This deliberately
/// keeps `None` for offset-only and legacy resources rather than synthesizing
/// UTC from canonical storage.
pub fn stamp_provider_start_tzid(
    events_dir: &Path,
    event_id: &str,
    provider_start_tzid: Option<&str>,
) -> crate::Result<()> {
    let Some(mut ownership) = read(events_dir, event_id)? else {
        return Ok(());
    };
    let next = provider_start_tzid.map(str::to_string);
    if ownership.provider_start_tzid == next {
        return Ok(());
    }
    ownership.provider_start_tzid = next;
    write_route(events_dir, event_id, &ownership)
}

fn write_route(
    events_dir: &Path,
    event_id: &str,
    ownership: &CanonicalRouteOwnership,
) -> crate::Result<()> {
    let destination = path(events_dir, event_id);
    let tmp = destination.with_extension(format!("route.json.tmp-{}", crate::id::new_ulid()));
    std::fs::write(
        &tmp,
        serde_json::to_vec_pretty(ownership)
            .map_err(|error| JinError::Integrity(format!("serialize event route: {error}")))?,
    )?;
    std::fs::rename(tmp, destination)?;
    Ok(())
}

fn canonical_digest(events_dir: &Path, event_id: &str) -> crate::Result<Option<String>> {
    let event_path = events_dir.join(crate::store::fs::event_filename(event_id));
    if !event_path.exists() {
        return Ok(None);
    }
    Ok(Some(format!(
        "sha256:{:x}",
        Sha256::digest(std::fs::read(event_path)?)
    )))
}

/// Return `Some(false)` only when shared metadata proves the canonical file
/// diverged from the last clean provider state. `None` is deliberately
/// conservative for old routes that have no trustworthy baseline.
pub fn is_clean(events_dir: &Path, event_id: &str) -> crate::Result<Option<bool>> {
    let Some(route) = read(events_dir, event_id)? else {
        return Ok(None);
    };
    let Some(expected) = route.last_clean_digest else {
        return Ok(None);
    };
    Ok(canonical_digest(events_dir, event_id)?.map(|actual| actual == expected))
}

/// Stamp the current canonical markdown only after a confirmed inbound or
/// outbound provider write. Callers validate the local route first.
pub fn stamp_clean(events_dir: &Path, event_id: &str) -> crate::Result<()> {
    let Some(mut route) = read(events_dir, event_id)? else {
        return Ok(());
    };
    route.last_clean_digest = canonical_digest(events_dir, event_id)?;
    write_route(events_dir, event_id, &route)
}

/// Stamp a confirmed provider revision only while the canonical markdown still
/// has the bytes that were sent to or read from the provider.  A different
/// machine can update the shared file while an HTTP request is in flight.
/// Leaving the prior baseline intact makes that edit conservatively dirty.
pub fn stamp_clean_if_current(
    events_dir: &Path,
    event_id: &str,
    expected_digest: &str,
) -> crate::Result<bool> {
    if canonical_digest(events_dir, event_id)?.as_deref() != Some(expected_digest) {
        return Ok(false);
    }
    let Some(mut route) = read(events_dir, event_id)? else {
        return Ok(false);
    };
    // Do not read the markdown again.  A peer can write after the comparison,
    // and its digest must never become the acknowledged provider baseline.
    route.last_clean_digest = Some(expected_digest.to_string());
    write_route(events_dir, event_id, &route)?;
    Ok(true)
}

/// Record the exact Google resource imported for a portable binding. This is
/// deliberately separate from local sync maps, which contain ETags and must
/// never be shared between devices.
pub fn bind_remote(
    events_dir: &Path,
    event_id: &str,
    target: &EventSyncTarget,
    registry: &GoogleRegistry,
    google_event_id: &str,
    recurrence_key: &str,
) -> crate::Result<()> {
    let mut ownership = read(events_dir, event_id)?.ok_or_else(|| {
        JinError::Integrity("synchronized event is missing canonical route ownership".to_string())
    })?;
    validate_local(events_dir, event_id, target, registry)?;
    if ownership
        .google_event_id
        .as_deref()
        .is_some_and(|id| id != google_event_id)
        || ownership.recurrence_key != recurrence_key && ownership.google_event_id.is_some()
    {
        return Err(JinError::Integrity(
            "portable event route points to a different Google resource".to_string(),
        ));
    }
    ownership.schema_version = 2;
    ownership.google_event_id = Some(google_event_id.to_string());
    ownership.recurrence_key = recurrence_key.to_string();
    let destination = path(events_dir, event_id);
    let tmp = destination.with_extension(format!("route.json.tmp-{}", crate::id::new_ulid()));
    std::fs::write(
        &tmp,
        serde_json::to_vec_pretty(&ownership)
            .map_err(|error| JinError::Integrity(format!("serialize event route: {error}")))?,
    )?;
    std::fs::rename(tmp, destination)?;
    Ok(())
}

/// Load portable resource bindings for this exact locally authorized route.
/// The key is remote event id plus the provider recurrence key.
pub fn remote_bindings(
    events_dir: &Path,
    target: &EventSyncTarget,
    registry: &GoogleRegistry,
) -> crate::Result<std::collections::HashMap<(String, String), String>> {
    let mut bindings = std::collections::HashMap::new();
    if !events_dir.exists() {
        return Ok(bindings);
    }
    for entry in std::fs::read_dir(events_dir)? {
        let path = entry?.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let Some(event_id) = name.strip_suffix(".route.json") else {
            continue;
        };
        let Some(route) = read(events_dir, event_id)? else {
            continue;
        };
        if route.google_event_id.is_none() {
            // Do not let a second device infer ownership of an old
            // account-slot-only route from a matching calendar id.  Its
            // source device must first backfill the verified identity and
            // exact resource id from its local sync map.
            if route.calendar_id == target.calendar_id
                && (route.provider_issuer.is_none() || route.provider_subject.is_none())
                && route.account_id != target.account_id
            {
                return Err(JinError::Auth(
                    "This shared calendar route has not been upgraded on its original device yet"
                        .to_string(),
                ));
            }
            continue;
        }
        if validate_local(events_dir, event_id, target, registry).is_ok() {
            let key = (route.google_event_id.unwrap(), route.recurrence_key);
            if bindings.insert(key, event_id.to_string()).is_some() {
                return Err(JinError::Integrity(
                    "multiple canonical events claim the same Google resource".to_string(),
                ));
            }
        }
    }
    Ok(bindings)
}

/// Preserve a portable binding already stored in the shared vault, or create
/// one from a locally verified OAuth account. This prevents another Mac from
/// replacing a v2 route with its private account id.
pub fn preserve_or_write_bound(
    events_dir: &Path,
    event_id: &str,
    target: &EventSyncTarget,
    registry: &GoogleRegistry,
) -> crate::Result<()> {
    if read(events_dir, event_id)?.is_some() {
        validate_local(events_dir, event_id, target, registry)
    } else {
        write_bound(
            events_dir,
            event_id,
            target,
            registry.account(&target.account_id)?,
        )
    }
}

/// Upgrade legacy account-id-only routes while that account is still available
/// on this device. The write is idempotent and leaves routes without a local
/// verified account untouched, where they remain read-only rather than being
/// rebound to an unverified credential.
pub fn backfill_identities(events_dir: &Path, registry: &GoogleRegistry) -> crate::Result<()> {
    if !events_dir.exists() {
        return Ok(());
    }
    for entry in std::fs::read_dir(events_dir)? {
        let path = entry?.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let Some(event_id) = name.strip_suffix(".route.json") else {
            continue;
        };
        let Some(route) = read(events_dir, event_id)? else {
            continue;
        };
        if route.provider_issuer.is_some() && route.provider_subject.is_some() {
            continue;
        }
        let Some(account) = registry
            .accounts
            .iter()
            .find(|account| account.id == route.account_id)
        else {
            continue;
        };
        let target = EventSyncTarget::new(route.account_id, route.calendar_id)?;
        if account.provider_issuer.is_some() && account.provider_subject.is_some() {
            write_bound(events_dir, event_id, &target, account)?;
        }
    }
    Ok(())
}

/// Stamp portable route files with provider resource identities already known
/// by this device. This runs only from the device that owns the old local
/// account slot, so another Mac never guesses a legacy route from a calendar
/// name or organizer email.
pub fn backfill_remote_bindings(
    events_dir: &Path,
    sync_dir: &Path,
    registry: &GoogleRegistry,
) -> crate::Result<()> {
    if !events_dir.exists() || !sync_dir.join("sync-state.sqlite").exists() {
        return Ok(());
    }
    let conn = crate::sync::state::open_sync_db(sync_dir)?;
    for entry in std::fs::read_dir(events_dir)? {
        let path = entry?.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let Some(event_id) = name.strip_suffix(".route.json") else {
            continue;
        };
        let Some(route) = read(events_dir, event_id)? else {
            continue;
        };
        if route.google_event_id.is_some() {
            continue;
        }
        let target = match resolve_local(events_dir, event_id, registry, false) {
            Ok(target) => target,
            Err(_) => continue,
        };
        let destination = crate::sync::state::SyncDestination::google(
            target.account_id.as_str().to_string(),
            target.calendar_id.clone(),
        );
        let entries = crate::sync::state::list_scoped_entries_by_jin_id(&conn, event_id)?;
        let matches = entries
            .into_iter()
            .filter(|entry| entry.destination == destination)
            .filter(|entry| entry.google_event_id.is_some())
            .collect::<Vec<_>>();
        if matches.len() == 1 {
            let entry = &matches[0];
            bind_remote(
                events_dir,
                event_id,
                &target,
                registry,
                entry.google_event_id.as_deref().expect("filtered"),
                &entry.recurrence_key,
            )?;
            // This is the original device's local map.  It can establish the
            // first shared baseline only when it has no unpublished work for
            // this resource.  A second device never guesses this state.
            if !crate::sync::state::has_active_outbox_for_event(
                &conn,
                &destination,
                event_id,
                &entry.recurrence_key,
            )? {
                stamp_clean(events_dir, event_id)?;
            }
        }
    }
    Ok(())
}

pub fn read(events_dir: &Path, event_id: &str) -> crate::Result<Option<CanonicalRouteOwnership>> {
    let route_path = path(events_dir, event_id);
    if !route_path.exists() {
        return Ok(None);
    }
    serde_json::from_slice(&std::fs::read(route_path)?)
        .map(Some)
        .map_err(|error| JinError::Integrity(format!("parse event route: {error}")))
}

pub fn validate(events_dir: &Path, event_id: &str, target: &EventSyncTarget) -> crate::Result<()> {
    let ownership = read(events_dir, event_id)?.ok_or_else(|| {
        JinError::Integrity("synchronized event is missing canonical route ownership".to_string())
    })?;
    if ownership.provider != GOOGLE_PROVIDER || ownership.calendar_id != target.calendar_id {
        return Err(JinError::InvalidInput(
            "event belongs to a different provider account/calendar route".to_string(),
        ));
    }
    if is_portable_account_marker(&ownership.account_id) {
        return Err(JinError::Auth(
            "portable Google routes require verified local identity validation".to_string(),
        ));
    }
    if ownership.account_id != target.account_id {
        return Err(JinError::InvalidInput(
            "event belongs to a different provider account/calendar route".to_string(),
        ));
    }
    Ok(())
}

/// Validate that a device-local target is the same verified Google identity
/// and provider calendar as the canonical portable route. A v1 route remains
/// exact-account-only until its original device backfills a verified identity.
pub fn validate_local(
    events_dir: &Path,
    event_id: &str,
    target: &EventSyncTarget,
    registry: &GoogleRegistry,
) -> crate::Result<()> {
    let ownership = read(events_dir, event_id)?.ok_or_else(|| {
        JinError::Integrity("synchronized event is missing canonical route ownership".to_string())
    })?;
    if ownership.provider != GOOGLE_PROVIDER || ownership.calendar_id != target.calendar_id {
        return Err(JinError::InvalidInput(
            "event belongs to a different provider calendar route".to_string(),
        ));
    }
    match (&ownership.provider_issuer, &ownership.provider_subject) {
        (Some(issuer), Some(subject)) => {
            let account = registry.account(&target.account_id)?;
            if account.provider_issuer.as_deref() == Some(issuer)
                && account.provider_subject.as_deref() == Some(subject)
            {
                Ok(())
            } else {
                Err(JinError::Auth(
                    "Authorize the Google account that owns this shared calendar route on this device"
                        .to_string(),
                ))
            }
        }
        _ if ownership.account_id == target.account_id => Ok(()),
        _ => Err(JinError::Auth(
            "This shared calendar route has not been upgraded on its original device yet"
                .to_string(),
        )),
    }
}

/// Resolve a canonical portable route to this device's local credential slot.
/// Exact v1 routes continue to work only on their source device until that
/// device has opened the upgraded Jin and synchronized the v2 sidecar.
pub fn resolve_local(
    events_dir: &Path,
    event_id: &str,
    registry: &GoogleRegistry,
    require_write: bool,
) -> crate::Result<EventSyncTarget> {
    let ownership = read(events_dir, event_id)?.ok_or_else(|| {
        JinError::Integrity("synchronized event is missing canonical route ownership".to_string())
    })?;
    if ownership.provider != GOOGLE_PROVIDER {
        return Err(JinError::InvalidInput(
            "unsupported event sync provider".to_string(),
        ));
    }
    match (&ownership.provider_issuer, &ownership.provider_subject) {
        (Some(issuer), Some(subject)) => registry.resolve_portable_destination(
            issuer,
            subject,
            &ownership.calendar_id,
            require_write,
        ),
        _ => {
            let target = EventSyncTarget::new(ownership.account_id, ownership.calendar_id)?;
            let account = registry.account(&target.account_id)?;
            if account.state != crate::google::account::GoogleAccountState::Connected {
                return Err(JinError::Auth(
                    "Google account is not connected".to_string(),
                ));
            }
            Ok(target)
        }
    }
}

/// Resolve only a local identity binding for read-side projections. Unlike
/// `resolve_local`, this intentionally permits disconnected or unavailable
/// accounts so callers can accurately disable stale UI actions.
pub fn resolve_local_binding(
    events_dir: &Path,
    event_id: &str,
    registry: &GoogleRegistry,
) -> crate::Result<EventSyncTarget> {
    let ownership = read(events_dir, event_id)?.ok_or_else(|| {
        JinError::Integrity("synchronized event is missing canonical route ownership".to_string())
    })?;
    if ownership.provider != GOOGLE_PROVIDER {
        return Err(JinError::InvalidInput(
            "unsupported event sync provider".to_string(),
        ));
    }
    match (&ownership.provider_issuer, &ownership.provider_subject) {
        (Some(issuer), Some(subject)) => {
            registry.resolve_portable_binding(issuer, subject, &ownership.calendar_id)
        }
        _ => {
            let target = EventSyncTarget::new(ownership.account_id, ownership.calendar_id)?;
            registry.account(&target.account_id)?;
            Ok(target)
        }
    }
}

pub fn clear(events_dir: &Path, event_id: &str) -> crate::Result<()> {
    let route_path = path(events_dir, event_id);
    if route_path.exists() {
        std::fs::remove_file(route_path)?;
    }
    Ok(())
}
