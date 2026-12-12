//! Thin Tauri bridge for Jin's durable Notification Center.

use std::path::Path;

use chrono::{DateTime, Utc};
use jin_core::notification_center::{
    ActionAttemptState, CompleteNotificationTaskRequest, NotificationCenter,
    NotificationCenterPage, NotificationCenterSummary, NotificationCommandError, NotificationItem,
    NotificationListRequest, NotificationPayload, NotificationStatus, RespondInvitationRequest,
    RetryInvitationRequest,
};
use serde::Deserialize;

use crate::state::AppState;

#[derive(Debug, Clone, Deserialize)]
pub struct SetNotificationReadInput {
    pub item_id: String,
    pub read: bool,
    pub expected_version: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DeferNotificationItemInput {
    pub item_id: String,
    pub visible_after: String,
    pub expected_version: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DismissNotificationItemInput {
    pub item_id: String,
    pub expected_version: u64,
}

#[tauri::command]
pub fn invitation_notifications_enabled(
    state: tauri::State<'_, AppState>,
) -> Result<bool, NotificationCommandError> {
    Ok(jin_core::Config::load(&state.root)
        .map_err(NotificationCommandError::from_jin)?
        .invitation_notifications_enabled)
}

#[tauri::command]
pub fn set_invitation_notifications_enabled(
    state: tauri::State<'_, AppState>,
    enabled: bool,
) -> Result<(), NotificationCommandError> {
    let mut config =
        jin_core::Config::load(&state.root).map_err(NotificationCommandError::from_jin)?;
    config.invitation_notifications_enabled = enabled;
    config.save().map_err(NotificationCommandError::from_jin)
}

fn open(root: &Path) -> Result<NotificationCenter, NotificationCommandError> {
    let config = jin_core::Config::load(root).map_err(NotificationCommandError::from_jin)?;
    NotificationCenter::open(&config.notification_center_path())
        .map_err(NotificationCommandError::from_jin)
}

pub fn list_notification_items_fn(
    root: &Path,
    input: NotificationListRequest,
    now: DateTime<Utc>,
) -> Result<NotificationCenterPage, NotificationCommandError> {
    let config = jin_core::Config::load(root).map_err(NotificationCommandError::from_jin)?;
    let mut page = NotificationCenter::open(&config.notification_center_path())
        .map_err(NotificationCommandError::from_jin)?
        .list_with_invitation_visibility(&input, now, config.invitation_notifications_enabled)?;
    for item in &mut page.items {
        jin_core::notification_center::enrich_invitation_temporal_projection(root, item);
    }
    Ok(page)
}

pub fn get_notification_item_fn(
    root: &Path,
    item_id: String,
) -> Result<NotificationItem, NotificationCommandError> {
    let mut item = open(root)?
        .get_item(&item_id)
        .map_err(NotificationCommandError::from_jin)?;
    jin_core::notification_center::enrich_invitation_temporal_projection(root, &mut item);
    Ok(item)
}

pub fn notification_center_summary_fn(
    root: &Path,
    now: DateTime<Utc>,
) -> Result<NotificationCenterSummary, NotificationCommandError> {
    let config = jin_core::Config::load(root).map_err(NotificationCommandError::from_jin)?;
    NotificationCenter::open(&config.notification_center_path())
        .map_err(NotificationCommandError::from_jin)?
        .summary_with_invitation_visibility(now, config.invitation_notifications_enabled)
        .map_err(NotificationCommandError::from_jin)
}

pub fn set_notification_read_fn(
    root: &Path,
    input: SetNotificationReadInput,
    now: DateTime<Utc>,
) -> Result<NotificationItem, NotificationCommandError> {
    open(root)?.set_read(&input.item_id, input.read, input.expected_version, now)
}

pub fn defer_notification_item_fn(
    root: &Path,
    input: DeferNotificationItemInput,
    now: DateTime<Utc>,
) -> Result<NotificationItem, NotificationCommandError> {
    let visible_after = DateTime::parse_from_rfc3339(&input.visible_after)
        .map(|value| value.with_timezone(&Utc))
        .map_err(|_| {
            NotificationCommandError::from_jin(jin_core::JinError::InvalidInput(
                "ineligible: defer time must be an RFC 3339 instant".to_string(),
            ))
        })?;
    open(root)?.defer_item(&input.item_id, visible_after, input.expected_version, now)
}

pub fn dismiss_notification_item_fn(
    root: &Path,
    input: DismissNotificationItemInput,
    now: DateTime<Utc>,
) -> Result<NotificationItem, NotificationCommandError> {
    open(root)?.dismiss_item(&input.item_id, input.expected_version, now)
}

pub fn respond_calendar_invitation_fn(
    root: &Path,
    input: RespondInvitationRequest,
    now: DateTime<Utc>,
) -> Result<NotificationItem, NotificationCommandError> {
    open(root)?.respond_to_invitation(root, &input, now)
}

/// Queue, send, and provider-confirm a single RSVP before returning it to the
/// WebView.  A response is never presented as accepted while it is merely in
/// the local outbox.
pub fn respond_calendar_invitation_with_http_fn<H: jin_core::google::client::HttpClient>(
    root: &Path,
    input: RespondInvitationRequest,
    now: DateTime<Utc>,
    http: &H,
) -> Result<NotificationItem, NotificationCommandError> {
    let queued = open(root)?.respond_to_invitation(root, &input, now)?;
    deliver_invitation_response(root, &queued, &input.operation_id, http)
}

pub fn retry_calendar_invitation_fn(
    root: &Path,
    input: RetryInvitationRequest,
    now: DateTime<Utc>,
) -> Result<NotificationItem, NotificationCommandError> {
    open(root)?.retry_invitation(root, &input, now)
}

pub fn retry_calendar_invitation_with_http_fn<H: jin_core::google::client::HttpClient>(
    root: &Path,
    input: RetryInvitationRequest,
    now: DateTime<Utc>,
    http: &H,
) -> Result<NotificationItem, NotificationCommandError> {
    let queued = open(root)?.retry_invitation(root, &input, now)?;
    deliver_invitation_response(root, &queued, &input.operation_id, http)
}

fn deliver_invitation_response<H: jin_core::google::client::HttpClient>(
    root: &Path,
    queued: &NotificationItem,
    operation_id: &str,
    http: &H,
) -> Result<NotificationItem, NotificationCommandError> {
    let NotificationPayload::CalendarInvitation(_) = &queued.payload else {
        return Ok(queued.clone());
    };
    if queued.status == NotificationStatus::Acted
        && queued.action_state == Some(ActionAttemptState::Succeeded)
        && queued
            .requested_action
            .is_some_and(|action| invitation_response_matches(queued, action))
    {
        // The operation ID is idempotent.  Never make a fresh credential or
        // network check turn a previously acknowledged RSVP into an error.
        return Ok(queued.clone());
    }
    if queued.status == NotificationStatus::Acted
        && queued.action_state == Some(ActionAttemptState::Succeeded)
    {
        return Err(unconfirmed_invitation_response(queued));
    }
    // The detail payload describes the occurrence a person was viewing.  For
    // an entire-series response, however, the durable action snapshot is
    // deliberately routed to the canonical master.  Delivery must use that
    // snapshot rather than accidentally skipping the valid master operation.
    let attempt = open(root)?
        .action_attempt(operation_id)
        .map_err(NotificationCommandError::from_jin)?
        .ok_or_else(|| NotificationCommandError {
            code: "not_found".to_string(),
            message: "The invitation response is no longer available.".to_string(),
            retryable: false,
            item: Some(Box::new(queued.clone())),
        })?;
    let canonical_event_id =
        attempt
            .canonical_event_id
            .ok_or_else(|| NotificationCommandError {
                code: "invalid_action".to_string(),
                message: "The invitation response has no canonical calendar route.".to_string(),
                retryable: false,
                item: Some(Box::new(queued.clone())),
            })?;
    let delivery = jin_core::ops::sync::deliver_invitation_response_with_http(
        root,
        &canonical_event_id,
        operation_id,
        http,
    );
    let latest = open(root).and_then(|center| {
        center
            .get_item(&queued.id)
            .map_err(NotificationCommandError::from_jin)
    });
    match (delivery, latest) {
        (Ok(_), Ok(item))
            if item.status == NotificationStatus::Acted
                && item.action_state == Some(ActionAttemptState::Succeeded)
                && item
                    .requested_action
                    .is_some_and(|action| invitation_response_matches(&item, action)) =>
        {
            Ok(item)
        }
        (Ok(_), Ok(item)) => {
            let error = item.action_error.as_ref();
            Err(NotificationCommandError {
                code: error
                    .map(|error| error.code.clone())
                    .unwrap_or_else(|| "provider_failed".to_string()),
                message: error.map(|error| error.message.clone()).unwrap_or_else(|| {
                    "Google did not confirm the invitation response.".to_string()
                }),
                retryable: error.is_some_and(|error| error.retryable),
                item: Some(Box::new(item)),
            })
        }
        (Ok(_), Err(error)) => Err(error),
        (Err(error), latest) => {
            let mut command_error = NotificationCommandError::from_jin(error);
            if let Ok(item) = latest {
                command_error.item = Some(Box::new(item));
            }
            Err(command_error)
        }
    }
}

fn invitation_response_matches(
    item: &NotificationItem,
    action: jin_core::notification_center::NotificationAction,
) -> bool {
    let NotificationPayload::CalendarInvitation(payload) = &item.payload else {
        return false;
    };
    payload.provider_response_status
        == match action {
            jin_core::notification_center::NotificationAction::Allow => "accepted",
            jin_core::notification_center::NotificationAction::Maybe => "tentative",
            jin_core::notification_center::NotificationAction::Refuse => "declined",
            jin_core::notification_center::NotificationAction::CompleteTask => return false,
        }
}

fn unconfirmed_invitation_response(item: &NotificationItem) -> NotificationCommandError {
    NotificationCommandError {
        code: "provider_failed".to_string(),
        message: "Google's confirmed invitation response differs from the selected action."
            .to_string(),
        retryable: false,
        item: Some(Box::new(item.clone())),
    }
}

pub fn complete_notification_task_fn(
    root: &Path,
    input: CompleteNotificationTaskRequest,
    now: DateTime<Utc>,
) -> Result<NotificationItem, NotificationCommandError> {
    open(root)?.complete_notification_task(root, &input, now)
}

#[tauri::command]
pub async fn list_notification_items(
    state: tauri::State<'_, AppState>,
    input: NotificationListRequest,
) -> Result<NotificationCenterPage, NotificationCommandError> {
    list_notification_items_fn(&state.root, input, Utc::now())
}

#[tauri::command]
pub async fn get_notification_item(
    state: tauri::State<'_, AppState>,
    item_id: String,
) -> Result<NotificationItem, NotificationCommandError> {
    get_notification_item_fn(&state.root, item_id)
}

#[tauri::command]
pub async fn notification_center_summary(
    state: tauri::State<'_, AppState>,
) -> Result<NotificationCenterSummary, NotificationCommandError> {
    notification_center_summary_fn(&state.root, Utc::now())
}

#[tauri::command]
pub async fn set_notification_read(
    state: tauri::State<'_, AppState>,
    input: SetNotificationReadInput,
) -> Result<NotificationItem, NotificationCommandError> {
    set_notification_read_fn(&state.root, input, Utc::now())
}

#[tauri::command]
pub async fn defer_notification_item(
    state: tauri::State<'_, AppState>,
    input: DeferNotificationItemInput,
) -> Result<NotificationItem, NotificationCommandError> {
    defer_notification_item_fn(&state.root, input, Utc::now())
}

#[tauri::command]
pub async fn dismiss_notification_item(
    state: tauri::State<'_, AppState>,
    input: DismissNotificationItemInput,
) -> Result<NotificationItem, NotificationCommandError> {
    dismiss_notification_item_fn(&state.root, input, Utc::now())
}

#[tauri::command]
pub async fn respond_calendar_invitation(
    state: tauri::State<'_, AppState>,
    input: RespondInvitationRequest,
) -> Result<NotificationItem, NotificationCommandError> {
    let root = state.root.clone();
    run_invitation_response_blocking(move || {
        respond_calendar_invitation_with_http_fn(
            &root,
            input,
            Utc::now(),
            &jin_core::google::client::ReqwestClient,
        )
    })
    .await
}

#[tauri::command]
pub async fn retry_calendar_invitation(
    state: tauri::State<'_, AppState>,
    input: RetryInvitationRequest,
) -> Result<NotificationItem, NotificationCommandError> {
    let root = state.root.clone();
    run_invitation_response_blocking(move || {
        retry_calendar_invitation_with_http_fn(
            &root,
            input,
            Utc::now(),
            &jin_core::google::client::ReqwestClient,
        )
    })
    .await
}

async fn run_invitation_response_blocking<T, F>(work: F) -> Result<T, NotificationCommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, NotificationCommandError> + Send + 'static,
{
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| NotificationCommandError {
            code: "provider_failed".to_string(),
            message: format!("Calendar response worker stopped before confirmation: {error}"),
            retryable: true,
            item: None,
        })?
}

#[tauri::command]
pub async fn complete_notification_task(
    state: tauri::State<'_, AppState>,
    input: CompleteNotificationTaskRequest,
) -> Result<NotificationItem, NotificationCommandError> {
    let result = complete_notification_task_fn(&state.root, input, Utc::now());
    if result.is_ok() {
        state.wake_reminders();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use jin_core::google::account::{
        DiscoveredCalendar, EventSyncTarget, GoogleAccessRole, GOOGLE_ISSUER,
    };
    use jin_core::google::client::{HttpClient, HttpResponse, MockHttpClient};
    use jin_core::google::config::GoogleOAuthMode;
    use jin_core::google::mapping::google_to_jin;
    use jin_core::google::secrets::{save_tokens_for_account, TokenSet};
    use jin_core::notification_center::{
        CalendarInvitationPayload, InvitationRecurrenceIdentity, InvitationRecurrenceScope,
        InvitationResponse, NotificationCapabilities, NotificationFilter, NotificationItem,
        NotificationPayload, NotificationSource, NotificationStatus, TaskReminderPayload,
        NOTIFICATION_PAYLOAD_SCHEMA_VERSION,
    };
    use jin_core::sync::state::{
        self, ScopedEventSyncEntry, SyncDestination, MASTER_RECURRENCE_KEY,
    };
    use std::ffi::OsString;
    use std::sync::{Mutex, MutexGuard};
    use tempfile::TempDir;

    static PASSPHRASE_ENV_LOCK: Mutex<()> = Mutex::new(());

    /// Test-only process-environment guard. The production bridge reads the
    /// encrypted account token through this variable, so tests must serialise
    /// its mutation and restore the caller's value even if an assertion panics.
    struct PassphraseGuard {
        prior: Option<OsString>,
        _lock: MutexGuard<'static, ()>,
    }

    impl PassphraseGuard {
        fn set(value: &str) -> Self {
            let lock = PASSPHRASE_ENV_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let prior = std::env::var_os("JIN_TOKEN_PASSPHRASE");
            unsafe { std::env::set_var("JIN_TOKEN_PASSPHRASE", value) };
            Self { prior, _lock: lock }
        }
    }

    impl Drop for PassphraseGuard {
        fn drop(&mut self) {
            match &self.prior {
                Some(value) => unsafe { std::env::set_var("JIN_TOKEN_PASSPHRASE", value) },
                None => unsafe { std::env::remove_var("JIN_TOKEN_PASSPHRASE") },
            }
        }
    }

    struct OfflineHttp;

    impl HttpClient for OfflineHttp {
        fn get(&self, _: &str, _: &str) -> jin_core::Result<HttpResponse> {
            Err(jin_core::JinError::Offline("offline cassette".to_string()))
        }

        fn post_json(
            &self,
            _: &str,
            _: &str,
            _: &serde_json::Value,
        ) -> jin_core::Result<HttpResponse> {
            Err(jin_core::JinError::Offline("offline cassette".to_string()))
        }

        fn patch_json(
            &self,
            _: &str,
            _: &str,
            _: Option<&str>,
            _: &serde_json::Value,
        ) -> jin_core::Result<HttpResponse> {
            Err(jin_core::JinError::Offline("offline cassette".to_string()))
        }

        fn delete(&self, _: &str, _: &str, _: Option<&str>) -> jin_core::Result<HttpResponse> {
            Err(jin_core::JinError::Offline("offline cassette".to_string()))
        }

        fn post_form(&self, _: &str, _: &[(&str, &str)]) -> jin_core::Result<serde_json::Value> {
            Err(jin_core::JinError::Offline("offline cassette".to_string()))
        }
    }

    fn setup() -> (TempDir, DateTime<Utc>, NotificationItem) {
        let tmp = TempDir::new().unwrap();
        jin_core::ops::init(tmp.path()).unwrap();
        let now = DateTime::parse_from_rfc3339("2026-09-03T10:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let config = jin_core::Config::load(tmp.path()).unwrap();
        let mut center = NotificationCenter::open(&config.notification_center_path()).unwrap();
        let item = center
            .upsert_source(
                &NotificationSource {
                    source_key: "bridge-occurrence".to_string(),
                    source_revision: "revision-1".to_string(),
                    request_native_signal: true,
                    new_response_cycle: false,
                    payload: NotificationPayload::TaskReminder(Box::new(TaskReminderPayload {
                        schema_version: NOTIFICATION_PAYLOAD_SCHEMA_VERSION,
                        occurrence_key: "bridge-occurrence".to_string(),
                        task_id: "task-1".to_string(),
                        title: "Bridge reminder".to_string(),
                        scheduled_at: now.to_rfc3339(),
                        list_name: Some("Inbox".to_string()),
                        project_name: None,
                        task_edit_token: None,
                        capabilities: NotificationCapabilities {
                            can_complete_task: true,
                            ..NotificationCapabilities::default()
                        },
                    })),
                },
                now,
            )
            .unwrap()
            .unwrap();
        (tmp, now, item)
    }

    #[test]
    fn bridge_registration_guard() {
        let source = include_str!("../lib.rs");
        for command in [
            "list_notification_items",
            "get_notification_item",
            "notification_center_summary",
            "set_notification_read",
            "defer_notification_item",
            "dismiss_notification_item",
            "respond_calendar_invitation",
            "retry_calendar_invitation",
            "complete_notification_task",
        ] {
            assert!(
                source.contains(command),
                "missing registered command {command}"
            );
        }
    }

    #[test]
    fn entire_series_command_snapshots_the_canonical_master_route() {
        let tmp = TempDir::new().unwrap();
        jin_core::ops::init(tmp.path()).unwrap();
        let now = DateTime::parse_from_rfc3339("2026-09-03T10:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let mut config = jin_core::Config::load(tmp.path()).unwrap();
        config.token_backend = "file".to_string();
        config.google.oauth_mode = Some(GoogleOAuthMode::Sovereign);
        config.google.client_id = Some("test.apps.googleusercontent.com".to_string());
        config.google.client_secret = Some("test-secret".to_string());
        let account_id = config.google_registry.add_pending_account("Work").unwrap();
        config
            .google_registry
            .account_mut(&account_id)
            .unwrap()
            .bind_subject(
                GOOGLE_ISSUER,
                "subject-work",
                Some("self@example.com".to_string()),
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
                    access_role: GoogleAccessRole::Writer,
                    allowed_conference_solution_types: Vec::new(),
                }],
            )
            .unwrap();
        config.google_sync_schema_version = Some(jin_core::config::GOOGLE_SYNC_SCHEMA_VERSION);
        config.write_google_v2_guard().unwrap();
        config.save().unwrap();
        let target = EventSyncTarget::new(account_id, "primary").unwrap();
        let resource = serde_json::json!({
            "id": "google-instance", "iCalUID": "series@example.com", "etag": "etag-instance",
            "status": "confirmed", "summary": "Recurring review",
            "start": {"dateTime": "2099-09-03T10:00:00Z", "timeZone": "UTC"},
            "end": {"dateTime": "2099-09-03T11:00:00Z", "timeZone": "UTC"},
            "created": "2026-09-01T10:00:00Z", "updated": "2026-09-02T10:00:00Z",
            "recurringEventId": "google-master",
            "originalStartTime": {"dateTime": "2099-09-03T10:00:00Z", "timeZone": "UTC"},
            "organizer": {"email": "organizer@example.com", "self": false},
            "attendees": [{"email": "self@example.com", "self": true, "responseStatus": "needsAction"}]
        });
        let mut occurrence = jin_core::model::event::Event {
            frontmatter: google_to_jin(&resource, "jin-instance", &target.calendar_id).unwrap(),
            body: String::new(),
        };
        occurrence.frontmatter.master_id = Some("jin-master".to_string());
        let mut master = occurrence.clone();
        master.frontmatter.id = "jin-master".to_string();
        master.frontmatter.recurring_event_id = None;
        master.frontmatter.master_id = None;
        master.frontmatter.original_start = None;
        master.frontmatter.recurrence = vec!["RRULE:FREQ=WEEKLY".to_string()];
        jin_core::store::fs::write_event(&config.events_dir(), &occurrence).unwrap();
        jin_core::store::fs::write_event(&config.events_dir(), &master).unwrap();
        let portable_account = config.google_registry.account(&target.account_id).unwrap();
        jin_core::google::route_ownership::write_bound(
            &config.events_dir(),
            "jin-instance",
            &target,
            portable_account,
        )
        .unwrap();
        jin_core::google::route_ownership::write_bound(
            &config.events_dir(),
            "jin-master",
            &target,
            portable_account,
        )
        .unwrap();
        let destination = SyncDestination::google(
            target.account_id.as_str().to_string(),
            target.calendar_id.clone(),
        );
        let sync = state::open_sync_db(&config.sync_dir()).unwrap();
        let account = config.google_registry.account(&target.account_id).unwrap();
        let calendar = config
            .google_registry
            .calendars
            .iter()
            .find(|calendar| {
                calendar.account_id == target.account_id
                    && calendar.calendar_id == target.calendar_id
            })
            .unwrap();
        state::ensure_destination(
            &sync,
            &destination,
            account.auth_generation,
            calendar.route_generation,
        )
        .unwrap();
        let recurrence_key = "2099-09-03T10:00:00@UTC";
        for (jin_id, google_id, recurrence, etag) in [
            (
                "jin-instance",
                "google-instance",
                recurrence_key,
                "etag-instance",
            ),
            (
                "jin-master",
                "google-master",
                MASTER_RECURRENCE_KEY,
                "etag-master",
            ),
        ] {
            state::upsert_scoped_entry(
                &sync,
                &ScopedEventSyncEntry {
                    destination: destination.clone(),
                    jin_id: jin_id.to_string(),
                    recurrence_key: recurrence.to_string(),
                    google_event_id: Some(google_id.to_string()),
                    ical_uid: Some("series@example.com".to_string()),
                    etag: Some(etag.to_string()),
                    google_updated: Some("2026-09-02T10:00:00Z".to_string()),
                    last_synced_at: Some(now.to_rfc3339()),
                },
            )
            .unwrap();
        }
        let mut center = NotificationCenter::open(&config.notification_center_path()).unwrap();
        let item = center
            .upsert_source(
                &NotificationSource {
                    source_key: "google/work/primary/google-instance/2099-09-03T10:00:00@UTC"
                        .to_string(),
                    source_revision: "etag-instance".to_string(),
                    request_native_signal: false,
                    new_response_cycle: false,
                    payload: NotificationPayload::CalendarInvitation(Box::new(
                        CalendarInvitationPayload {
                            schema_version: NOTIFICATION_PAYLOAD_SCHEMA_VERSION,
                            account_id: target.account_id.to_string(),
                            account_alias: "Work".to_string(),
                            calendar_id: target.calendar_id.clone(),
                            calendar_name: "Primary".to_string(),
                            canonical_event_id: "jin-instance".to_string(),
                            google_event_id: "google-instance".to_string(),
                            recurrence: InvitationRecurrenceIdentity::Instance {
                                instance_google_event_id: "google-instance".to_string(),
                                recurring_event_id: "google-master".to_string(),
                                original_start: "2099-09-03T10:00:00".to_string(),
                                original_start_tzid: Some("UTC".to_string()),
                            },
                            title: "Recurring review".to_string(),
                            organizer_name: None,
                            organizer_email: Some("organizer@example.com".to_string()),
                            start: "2099-09-03T10:00:00".to_string(),
                            end: "2099-09-03T11:00:00".to_string(),
                            start_utc: None,
                            end_utc: None,
                            all_day: false,
                            timezone: Some("UTC".to_string()),
                            location: None,
                            self_email: "self@example.com".to_string(),
                            provider_response_status: "needsAction".to_string(),
                            etag: "etag-instance".to_string(),
                            provider_subject: "subject-work".to_string(),
                            auth_generation: account.auth_generation,
                            route_generation: calendar.route_generation,
                            capabilities: NotificationCapabilities {
                                can_respond: true,
                                recurrence_scopes: vec![
                                    InvitationRecurrenceScope::ThisOccurrence,
                                    InvitationRecurrenceScope::EntireSeries,
                                ],
                                ..Default::default()
                            },
                        },
                    )),
                },
                now,
            )
            .unwrap()
            .unwrap();
        drop(center);

        let queued = respond_calendar_invitation_fn(
            tmp.path(),
            RespondInvitationRequest {
                item_id: item.id.clone(),
                expected_item_version: item.version,
                operation_id: "tauri-entire-series".to_string(),
                response: InvitationResponse::Refuse,
                recurrence_scope: Some(InvitationRecurrenceScope::EntireSeries),
            },
            now,
        )
        .unwrap();
        assert_eq!(queued.status, NotificationStatus::ActionPending);
        let center = NotificationCenter::open(&config.notification_center_path()).unwrap();
        let attempt = center
            .action_attempt("tauri-entire-series")
            .unwrap()
            .unwrap();
        assert_eq!(attempt.canonical_event_id.as_deref(), Some("jin-master"));
        assert_eq!(attempt.google_event_id.as_deref(), Some("google-master"));
        assert_eq!(
            attempt.recurrence_key.as_deref(),
            Some(MASTER_RECURRENCE_KEY)
        );
        assert_eq!(attempt.base_etag.as_deref(), Some("etag-master"));
        let operation = state::get_outbox_operation(&sync, "tauri-entire-series")
            .unwrap()
            .unwrap();
        assert_eq!(operation.jin_id, "jin-master");
        assert_eq!(operation.google_event_id.as_deref(), Some("google-master"));
        assert_eq!(operation.base_etag.as_deref(), Some("etag-master"));

        // Exercise the public bridge seam with only a mock provider.  The
        // occurrence view is routed to the master operation, and the returned
        // DTO is the confirmed provider state rather than a queued overlay.
        let _passphrase = PassphraseGuard::set("tauri-rsvp-test-passphrase");
        save_tokens_for_account(
            tmp.path(),
            &config,
            &target.account_id,
            &TokenSet {
                access_token: "access".to_string(),
                refresh_token: Some("refresh".to_string()),
                expires_at: i64::MAX,
                scope: "calendar".to_string(),
                client_id: "test.apps.googleusercontent.com".to_string(),
                account: None,
            },
        )
        .unwrap();
        let mut confirmed = resource.clone();
        confirmed["id"] = serde_json::json!("google-master");
        confirmed["etag"] = serde_json::json!("etag-master-confirmed");
        confirmed["attendees"][0]["responseStatus"] = serde_json::json!("declined");
        confirmed["recurrence"] = serde_json::json!(["RRULE:FREQ=WEEKLY"]);
        confirmed
            .as_object_mut()
            .unwrap()
            .remove("originalStartTime");
        confirmed
            .as_object_mut()
            .unwrap()
            .remove("recurringEventId");
        let http = MockHttpClient::new(vec![HttpResponse {
            status: 200,
            etag: Some("etag-master-confirmed".to_string()),
            body: confirmed,
        }]);
        let delivered = respond_calendar_invitation_with_http_fn(
            tmp.path(),
            RespondInvitationRequest {
                item_id: item.id.clone(),
                expected_item_version: item.version,
                operation_id: "tauri-entire-series".to_string(),
                response: InvitationResponse::Refuse,
                recurrence_scope: Some(InvitationRecurrenceScope::EntireSeries),
            },
            now,
            &http,
        )
        .unwrap();
        assert_eq!(delivered.status, NotificationStatus::Acted);
        assert_eq!(delivered.action_state, Some(ActionAttemptState::Succeeded));
        let NotificationPayload::CalendarInvitation(delivered_payload) = delivered.payload else {
            panic!("expected calendar invitation");
        };
        assert_eq!(delivered_payload.canonical_event_id, "jin-instance");
        assert_eq!(delivered_payload.provider_response_status, "declined");
        assert_eq!(http.requested_patches().len(), 1);

        // A duplicate idempotency key returns the confirmed state and cannot
        // send a second provider PATCH.
        let duplicate = respond_calendar_invitation_with_http_fn(
            tmp.path(),
            RespondInvitationRequest {
                item_id: item.id,
                expected_item_version: 0,
                operation_id: "tauri-entire-series".to_string(),
                response: InvitationResponse::Refuse,
                recurrence_scope: Some(InvitationRecurrenceScope::EntireSeries),
            },
            now,
            &http,
        )
        .unwrap();
        assert_eq!(duplicate.action_state, Some(ActionAttemptState::Succeeded));
        assert_eq!(http.requested_patches().len(), 1);

        // A fresh recurring-series master offers only an entire-series action.
        // Start it offline, then use its same durable operation to prove the
        // bridge reports pending provider state before it can report Accepted.
        let mut fresh_master_resource = resource.clone();
        fresh_master_resource["id"] = serde_json::json!("google-fresh-master");
        fresh_master_resource["etag"] = serde_json::json!("etag-fresh-master");
        fresh_master_resource["recurrence"] = serde_json::json!(["RRULE:FREQ=WEEKLY"]);
        fresh_master_resource
            .as_object_mut()
            .unwrap()
            .remove("originalStartTime");
        fresh_master_resource
            .as_object_mut()
            .unwrap()
            .remove("recurringEventId");
        let fresh_master = jin_core::model::event::Event {
            frontmatter: google_to_jin(
                &fresh_master_resource,
                "jin-fresh-master",
                &target.calendar_id,
            )
            .unwrap(),
            body: String::new(),
        };
        jin_core::store::fs::write_event(&config.events_dir(), &fresh_master).unwrap();
        jin_core::google::route_ownership::write_bound(
            &config.events_dir(),
            "jin-fresh-master",
            &target,
            account,
        )
        .unwrap();
        jin_core::google::route_ownership::bind_remote(
            &config.events_dir(),
            "jin-fresh-master",
            &target,
            &config.google_registry,
            "google-fresh-master",
            MASTER_RECURRENCE_KEY,
        )
        .unwrap();
        state::upsert_scoped_entry(
            &sync,
            &ScopedEventSyncEntry {
                destination: destination.clone(),
                jin_id: "jin-fresh-master".to_string(),
                recurrence_key: MASTER_RECURRENCE_KEY.to_string(),
                google_event_id: Some("google-fresh-master".to_string()),
                ical_uid: Some("series-fresh@example.com".to_string()),
                etag: Some("etag-fresh-master".to_string()),
                google_updated: Some("2026-09-02T10:00:00Z".to_string()),
                last_synced_at: Some(now.to_rfc3339()),
            },
        )
        .unwrap();
        jin_core::ops::api::refresh(tmp.path()).unwrap();
        let mut center = NotificationCenter::open(&config.notification_center_path()).unwrap();
        let offline_item = center
            .upsert_source(
                &NotificationSource {
                    source_key: "google/work/primary/google-fresh-master/master".to_string(),
                    source_revision: "etag-fresh-master".to_string(),
                    request_native_signal: false,
                    new_response_cycle: false,
                    payload: NotificationPayload::CalendarInvitation(Box::new(
                        CalendarInvitationPayload {
                            schema_version: NOTIFICATION_PAYLOAD_SCHEMA_VERSION,
                            account_id: target.account_id.to_string(),
                            account_alias: "Work".to_string(),
                            calendar_id: target.calendar_id.clone(),
                            calendar_name: "Primary".to_string(),
                            canonical_event_id: "jin-fresh-master".to_string(),
                            google_event_id: "google-fresh-master".to_string(),
                            recurrence: InvitationRecurrenceIdentity::SeriesMaster {
                                master_google_event_id: "google-fresh-master".to_string(),
                            },
                            title: "Recurring review".to_string(),
                            organizer_name: None,
                            organizer_email: Some("organizer@example.com".to_string()),
                            start: "2099-09-03T10:00:00".to_string(),
                            end: "2099-09-03T11:00:00".to_string(),
                            start_utc: None,
                            end_utc: None,
                            all_day: false,
                            timezone: Some("UTC".to_string()),
                            location: None,
                            self_email: "self@example.com".to_string(),
                            provider_response_status: "needsAction".to_string(),
                            etag: "etag-fresh-master".to_string(),
                            provider_subject: "subject-work".to_string(),
                            auth_generation: account.auth_generation,
                            route_generation: calendar.route_generation,
                            capabilities: NotificationCapabilities {
                                can_respond: true,
                                recurrence_scopes: vec![InvitationRecurrenceScope::EntireSeries],
                                ..Default::default()
                            },
                        },
                    )),
                },
                now,
            )
            .unwrap()
            .unwrap();
        drop(center);
        let no_confirmation = OfflineHttp;
        let error = respond_calendar_invitation_with_http_fn(
            tmp.path(),
            RespondInvitationRequest {
                item_id: offline_item.id.clone(),
                expected_item_version: offline_item.version,
                operation_id: "tauri-master-offline".to_string(),
                response: InvitationResponse::Allow,
                recurrence_scope: Some(InvitationRecurrenceScope::EntireSeries),
            },
            now,
            &no_confirmation,
        )
        .unwrap_err();
        assert_eq!(error.code, "provider_failed");
        let queued = error.item.expect("returned durable queued item");
        assert_eq!(queued.status, NotificationStatus::ActionPending);
        assert_eq!(queued.action_state, Some(ActionAttemptState::Queued));
        let NotificationPayload::CalendarInvitation(queued_payload) = queued.payload else {
            panic!("expected calendar invitation");
        };
        assert_eq!(queued_payload.provider_response_status, "needsAction");

        let mut fresh_confirmed = fresh_master_resource;
        fresh_confirmed["etag"] = serde_json::json!("etag-fresh-master-confirmed");
        fresh_confirmed["attendees"][0]["responseStatus"] = serde_json::json!("accepted");
        let fresh_http = MockHttpClient::new(vec![HttpResponse {
            status: 200,
            etag: Some("etag-fresh-master-confirmed".to_string()),
            body: fresh_confirmed,
        }]);
        let accepted = respond_calendar_invitation_with_http_fn(
            tmp.path(),
            RespondInvitationRequest {
                item_id: offline_item.id,
                expected_item_version: offline_item.version,
                operation_id: "tauri-master-offline".to_string(),
                response: InvitationResponse::Allow,
                recurrence_scope: Some(InvitationRecurrenceScope::EntireSeries),
            },
            now,
            &fresh_http,
        )
        .unwrap();
        assert_eq!(accepted.status, NotificationStatus::Acted);
        assert_eq!(accepted.action_state, Some(ActionAttemptState::Succeeded));
        let NotificationPayload::CalendarInvitation(accepted_payload) = accepted.payload else {
            panic!("expected calendar invitation");
        };
        assert_eq!(accepted_payload.provider_response_status, "accepted");
        assert_eq!(fresh_http.requested_patches().len(), 1);
        let detail = jin_core::ops::api::get_event_detail(tmp.path(), "jin-fresh-master").unwrap();
        let attendee = detail
            .event
            .attendees
            .as_deref()
            .expect("event detail attendees")
            .iter()
            .find(|attendee| attendee.is_self == Some(true))
            .expect("event detail self attendee");
        assert_eq!(attendee.response_status.as_deref(), Some("accepted"));
        let invitation = detail
            .capabilities
            .collaboration
            .invitation
            .expect("event detail invitation");
        assert_eq!(invitation.provider_response, "accepted");
        assert_eq!(invitation.state, "confirmed");
        assert!(!invitation.can_respond);
    }

    #[test]
    fn bridge_list_and_tagged_union_shape() {
        let (tmp, now, _) = setup();
        let page = list_notification_items_fn(
            tmp.path(),
            NotificationListRequest {
                filter: NotificationFilter::Reminders,
                include_deferred: false,
                include_terminal: false,
                cursor: None,
                limit: Some(50),
            },
            now,
        )
        .unwrap();
        let json = serde_json::to_value(&page.items[0]).unwrap();
        assert_eq!(json["kind"], "task_reminder");
        assert_eq!(json["status"], "active");
        assert_eq!(json["occurrence_key"], "bridge-occurrence");
        assert!(json.get("capabilities").is_some());
    }

    #[test]
    fn stale_version_returns_refreshed_item() {
        let (tmp, now, item) = setup();
        set_notification_read_fn(
            tmp.path(),
            SetNotificationReadInput {
                item_id: item.id.clone(),
                read: true,
                expected_version: item.version,
            },
            now,
        )
        .unwrap();
        let error = dismiss_notification_item_fn(
            tmp.path(),
            DismissNotificationItemInput {
                item_id: item.id,
                expected_version: item.version,
            },
            now,
        )
        .unwrap_err();
        assert_eq!(error.code, "stale_item");
        assert_eq!(error.item.unwrap().status, NotificationStatus::Active);
    }
}
