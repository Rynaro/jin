//! GUI-only reminder polling and native notification delivery.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration as StdDuration;

use chrono::{DateTime, Utc};
use jin_core::reminders::ReminderEngine;
use tauri::{AppHandle, Emitter, Runtime};
use tokio::sync::Notify;

use crate::{
    notifications::{NativeNotificationTransport, NotificationTransport},
    state::{CalendarSyncActivity, CalendarSyncKind},
};

const POLL_INTERVAL: StdDuration = StdDuration::from_secs(30);
const CALENDAR_WATCH_INTERVAL: StdDuration = StdDuration::from_secs(60);
const CALENDAR_WATCH_MAX_BACKOFF: StdDuration = StdDuration::from_secs(300);

/// Start the scheduler on Tauri's async runtime. It reconciles immediately,
/// every 30 seconds, and whenever a task mutation wakes it.
pub fn spawn<R: Runtime>(
    app: AppHandle<R>,
    root: PathBuf,
    task_wake: Arc<Notify>,
    calendar_wake: Arc<Notify>,
) {
    tauri::async_runtime::spawn(async move {
        reminder_loop(app, root, task_wake, calendar_wake).await;
    });
}

async fn reminder_loop<R: Runtime>(
    app: AppHandle<R>,
    root: PathBuf,
    task_wake: Arc<Notify>,
    calendar_wake: Arc<Notify>,
) {
    run_reminder_pass(app.clone(), root.clone(), true).await;
    let mut interval =
        tokio::time::interval_at(tokio::time::Instant::now() + POLL_INTERVAL, POLL_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        let full = tokio::select! {
            _ = interval.tick() => true,
            _ = calendar_wake.notified() => true,
            _ = task_wake.notified() => false,
        };
        run_reminder_pass(app.clone(), root.clone(), full).await;
    }
}

async fn calendar_watch_loop<R: Runtime>(
    app: AppHandle<R>,
    root: PathBuf,
    wake: Arc<Notify>,
    activity: CalendarSyncActivity,
) {
    let mut backoff = CalendarWatchBackoff::default();
    loop {
        let lease = match activity.try_begin(app.clone(), CalendarSyncKind::Inbound) {
            Some(lease) => lease,
            // A foreground sync or calendar discovery is already reporting
            // progress. Leave its work alone and check again on the normal
            // cadence instead of manufacturing an auth failure.
            None => {
                backoff.record(true);
                tokio::time::sleep(backoff.next_delay()).await;
                continue;
            }
        };
        let result = tokio::task::spawn_blocking({
            let root = root.clone();
            move || {
                let result = jin_core::ops::sync::pull_all_inbound(&root);
                lease.finish();
                result
            }
        })
        .await;

        match result {
            Ok(Ok(summary)) => {
                if summary
                    .destinations
                    .iter()
                    .any(|destination| destination.changed || destination.pulled > 0)
                {
                    let _ = app.emit("jin:calendar-inbound-changed", ());
                    wake.notify_one();
                }
                // A failed account must not slow healthy accounts. A completed
                // destination proves that at least one route remained useful.
                backoff.record(!summary.destinations.is_empty());
            }
            Ok(Err(error)) => {
                eprintln!("Jin calendar watch: {error}");
                backoff.record(false);
            }
            Err(error) => {
                eprintln!("Jin calendar watch worker failed: {error}");
                backoff.record(false);
            }
        }
        tokio::time::sleep(backoff.next_delay()).await;
    }
}

/// Backoff only affects failed inbound checks. A healthy connected account is
/// checked at least once a minute, while provider outages are capped at five
/// minutes to avoid a tight retry loop.
#[derive(Default)]
struct CalendarWatchBackoff {
    failures: u8,
}

impl CalendarWatchBackoff {
    fn record(&mut self, success: bool) {
        self.failures = if success {
            0
        } else {
            self.failures.saturating_add(1)
        };
    }

    fn next_delay(&self) -> StdDuration {
        let multiplier = 1u64 << self.failures.min(3);
        CALENDAR_WATCH_INTERVAL
            .checked_mul(multiplier as u32)
            .unwrap_or(CALENDAR_WATCH_MAX_BACKOFF)
            .min(CALENDAR_WATCH_MAX_BACKOFF)
    }
}

/// Start a dedicated inbound calendar watcher. It is intentionally independent
/// from the 30-second local reminder reconciliation so a slow provider request
/// cannot delay local reminders or native delivery.
pub fn spawn_calendar_watch<R: Runtime>(
    app: AppHandle<R>,
    root: PathBuf,
    wake: Arc<Notify>,
    activity: CalendarSyncActivity,
) {
    tauri::async_runtime::spawn(calendar_watch_loop(app, root, wake, activity));
}

async fn run_reminder_pass<R: Runtime>(app: AppHandle<R>, root: PathBuf, full: bool) {
    let result = tokio::task::spawn_blocking(move || {
        let sink = NativeNotificationTransport::new(app.clone());
        let changed = process_pass_at(&root, &sink, Utc::now(), full)?;
        if changed {
            let _ = app.emit("tasks-changed", ());
        }
        Ok::<(), jin_core::JinError>(())
    })
    .await;
    match result {
        Ok(Ok(())) => {}
        Ok(Err(error)) => eprintln!("Jin reminder scheduler: {error}"),
        Err(error) => eprintln!("Jin reminder scheduler worker failed: {error}"),
    }
}

/// Full reconciliation for startup, periodic polling and inbound changes.
#[cfg(test)]
pub(crate) fn process_once_at(
    root: &Path,
    sink: &dyn NotificationTransport,
    now: DateTime<Utc>,
) -> jin_core::Result<()> {
    process_pass_at(root, sink, now, true).map(|_| ())
}

/// Task wakes retain complete reminder reconciliation, including cancellation
/// and delivery, while leaving calendar work to the full pass.
fn process_pass_at(
    root: &Path,
    sink: &dyn NotificationTransport,
    now: DateTime<Utc>,
    full: bool,
) -> jin_core::Result<bool> {
    let changed = if full {
        jin_core::ops::recurrence::maintain_task_recurrences(root, now)?
    } else {
        false
    };
    let cfg = jin_core::Config::load(root)?;
    if full {
        let mut center = jin_core::notification_center::NotificationCenter::open(
            &cfg.notification_center_path(),
        )?;
        center.recover_invitation_sagas(root, now)?;
        drop(center);
        jin_core::notification_center::reconcile_calendar_invitations(root, now)?;
    }
    let mut engine = ReminderEngine::open(root)?;
    jin_core::notification_center::reconcile_task_reminders(root, now)?;
    let claims = engine.reconcile_and_claim(&cfg.tasks_dir(), now)?;
    for claim in claims {
        let mut center = jin_core::notification_center::NotificationCenter::open(
            &cfg.notification_center_path(),
        )?;
        match center.upsert_task_reminder(root, &claim, now) {
            Ok(item) => item,
            Err(error) => {
                engine.mark_delivery_failed(
                    &claim.occurrence_key,
                    claim.claim_generation,
                    now,
                    &error.to_string(),
                )?;
                eprintln!(
                    "Jin reminder center insertion failed for task {} (attempt {}): {}",
                    claim.task_id, claim.attempt, error
                );
                continue;
            }
        };
        // Durable center insertion is the reminder's delivery truth. Native
        // notification submission is an independent best-effort signal.
        engine.mark_delivered(&claim.occurrence_key, claim.claim_generation, now)?;
        drop(center);
    }
    let mut center =
        jin_core::notification_center::NotificationCenter::open(&cfg.notification_center_path())?;
    drain_native_deliveries(&mut center, sink, now, cfg.invitation_notifications_enabled)?;
    Ok(changed)
}

fn drain_native_deliveries(
    center: &mut jin_core::notification_center::NotificationCenter,
    sink: &dyn NotificationTransport,
    now: DateTime<Utc>,
    invitations_enabled: bool,
) -> jin_core::Result<()> {
    for item in
        center.claim_native_deliveries_with_invitation_visibility(now, 100, invitations_enabled)?
    {
        let body = match &item.payload {
            jin_core::notification_center::NotificationPayload::CalendarInvitation(payload) => {
                format!("Calendar invitation: {}", payload.title)
            }
            jin_core::notification_center::NotificationPayload::TaskReminder(payload) => {
                payload.title.clone()
            }
        };
        match sink.submit("Jin", &body) {
            Ok(()) => {
                center.mark_native_submitted(&item.id, now)?;
            }
            Err(error) => {
                let lowercase = error.to_ascii_lowercase();
                let permission_denied = lowercase.contains("permission")
                    || lowercase.contains("denied")
                    || lowercase.contains("unavailable");
                center.mark_native_failed(&item.id, &error, permission_denied, now)?;
                eprintln!(
                    "Jin native notification submission failed for item {}",
                    item.id
                );
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::sync::{Mutex, MutexGuard};

    use chrono::{Duration, TimeZone};
    use jin_core::model::task::Reminder;
    use jin_core::ops::tasks::{self, CreateTaskParams, EditTaskParams};
    use jin_core::reminders::OccurrenceState;
    use tempfile::TempDir;

    use super::*;

    // `JIN_STATE_DIR` is process-wide. Keep the portable workspace boundary
    // test isolated from other scheduler tests and restore the caller's value.
    static STATE_DIR_ENV_LOCK: Mutex<()> = Mutex::new(());

    struct StateDirGuard {
        prior: Option<OsString>,
        _lock: MutexGuard<'static, ()>,
    }

    impl StateDirGuard {
        fn set(path: &Path) -> Self {
            let lock = STATE_DIR_ENV_LOCK
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let prior = std::env::var_os("JIN_STATE_DIR");
            std::env::set_var("JIN_STATE_DIR", path);
            Self { prior, _lock: lock }
        }
    }

    impl Drop for StateDirGuard {
        fn drop(&mut self) {
            match &self.prior {
                Some(value) => std::env::set_var("JIN_STATE_DIR", value),
                None => std::env::remove_var("JIN_STATE_DIR"),
            }
        }
    }

    #[derive(Default)]
    struct RecordingSink {
        delivered: Mutex<Vec<String>>,
        attempts: Mutex<u32>,
        failure: Option<&'static str>,
    }

    impl NotificationTransport for RecordingSink {
        fn submit(&self, _title: &str, body: &str) -> std::result::Result<(), String> {
            *self.attempts.lock().unwrap() += 1;
            if let Some(error) = self.failure {
                return Err(error.to_string());
            }
            self.delivered.lock().unwrap().push(body.to_string());
            Ok(())
        }
    }

    fn setup() -> (TempDir, DateTime<Utc>) {
        let tmp = TempDir::new().unwrap();
        jin_core::ops::init::init(tmp.path()).unwrap();
        let now = Utc.with_ymd_and_hms(2026, 9, 2, 12, 0, 0).unwrap();
        // Establish the first-launch baseline before adding a due occurrence.
        process_once_at(
            tmp.path(),
            &RecordingSink::default(),
            now - Duration::minutes(1),
        )
        .unwrap();
        (tmp, now)
    }

    fn create_due_now(root: &Path, now: DateTime<Utc>) {
        let cfg = jin_core::Config::load(root).unwrap();
        tasks::create_task(
            &cfg.tasks_dir(),
            CreateTaskParams {
                title: "Native reminder".to_string(),
                reminders: Some(vec![Reminder {
                    kind: "absolute".to_string(),
                    value: now.to_rfc3339(),
                }]),
                ..Default::default()
            },
        )
        .unwrap();
    }

    #[test]
    fn portable_startup_pass_keeps_sync_state_out_of_shared_workspace() {
        let workspace = TempDir::new().unwrap();
        let local_state = TempDir::new().unwrap();
        let _state_dir = StateDirGuard::set(local_state.path());
        jin_core::ops::init_portable_workspace(workspace.path()).unwrap();

        let now = Utc.with_ymd_and_hms(2026, 9, 2, 12, 0, 0).unwrap();
        process_once_at(workspace.path(), &RecordingSink::default(), now).unwrap();

        let config = jin_core::Config::load(workspace.path()).unwrap();
        assert!(config.sync_dir().join("sync-state.sqlite").is_file());
        assert!(
            !workspace
                .path()
                .join(".jin/sync/sync-state.sqlite")
                .exists(),
            "GUI startup must not put sync state in the synchronized workspace"
        );
        assert!(
            !workspace.path().join(".jin/sync/tokens.enc").exists(),
            "GUI startup must not put credentials in the synchronized workspace"
        );
    }

    #[test]
    fn task_wake_does_not_read_calendar_events() {
        let (tmp, now) = setup();
        let config = jin_core::Config::load(tmp.path()).unwrap();
        let events = config.events_dir();
        std::fs::remove_dir_all(&events).unwrap();
        std::fs::write(&events, b"not a directory").unwrap();

        // The task pass still delivers reminders when calendar data is unreadable.
        create_due_now(tmp.path(), now);
        let sink = RecordingSink::default();
        process_pass_at(tmp.path(), &sink, now, false).unwrap();
        assert_eq!(
            sink.delivered.lock().unwrap().as_slice(),
            ["Native reminder"]
        );
        // A full pass still attempts calendar reconciliation.
        assert!(process_pass_at(tmp.path(), &sink, now, true).is_err());
    }

    #[test]
    fn successful_sink_receives_task_title_once() {
        let (tmp, now) = setup();
        create_due_now(tmp.path(), now);
        let sink = RecordingSink::default();
        process_once_at(tmp.path(), &sink, now).unwrap();
        process_once_at(tmp.path(), &sink, now).unwrap();
        assert_eq!(
            sink.delivered.lock().unwrap().as_slice(),
            ["Native reminder"]
        );
    }

    #[test]
    fn native_failure_preserves_center_item() {
        let (tmp, now) = setup();
        create_due_now(tmp.path(), now);
        let denied = RecordingSink {
            delivered: Mutex::new(vec![]),
            attempts: Mutex::new(0),
            failure: Some("permission denied"),
        };
        process_once_at(tmp.path(), &denied, now).unwrap();
        let config = jin_core::Config::load(tmp.path()).unwrap();
        let mut center = jin_core::notification_center::NotificationCenter::open(
            &config.notification_center_path(),
        )
        .unwrap();
        let page = center
            .list(
                &jin_core::notification_center::NotificationListRequest::default(),
                now,
            )
            .unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(
            page.items[0].native_state,
            jin_core::notification_center::NativeDeliveryState::Suppressed
        );
        assert_eq!(
            page.items[0].status,
            jin_core::notification_center::NotificationStatus::Active
        );
    }

    #[test]
    fn center_insert_precedes_reminder_delivered() {
        let (tmp, now) = setup();
        create_due_now(tmp.path(), now);
        let config = jin_core::Config::load(tmp.path()).unwrap();
        let center_path = config.notification_center_path();
        if center_path.exists() {
            std::fs::remove_file(&center_path).unwrap();
        }
        std::fs::create_dir(&center_path).unwrap();

        assert!(process_once_at(tmp.path(), &RecordingSink::default(), now).is_err());
        let mut engine = ReminderEngine::open(tmp.path()).unwrap();
        let claims = engine
            .reconcile_and_claim(&config.tasks_dir(), now + Duration::minutes(2))
            .unwrap();
        assert_eq!(
            claims.len(),
            1,
            "failed center insertion must remain claimable"
        );
        assert_eq!(
            engine.occurrence_state(&claims[0].occurrence_key).unwrap(),
            Some(OccurrenceState::Claimed)
        );
    }

    #[test]
    fn reminder_crash_reentry_is_idempotent() {
        let (tmp, now) = setup();
        create_due_now(tmp.path(), now);
        let config = jin_core::Config::load(tmp.path()).unwrap();
        let mut engine = ReminderEngine::open(tmp.path()).unwrap();
        let first_claim = engine
            .reconcile_and_claim(&config.tasks_dir(), now)
            .unwrap()
            .pop()
            .unwrap();
        let mut center = jin_core::notification_center::NotificationCenter::open(
            &config.notification_center_path(),
        )
        .unwrap();
        let first_item = center
            .upsert_task_reminder(tmp.path(), &first_claim, now)
            .unwrap();
        // Simulate a crash before reminder acknowledgement; the expired lease
        // is reclaimed with a new generation and the center upsert converges.
        let second_claim = engine
            .reconcile_and_claim(&config.tasks_dir(), now + Duration::minutes(2))
            .unwrap()
            .pop()
            .unwrap();
        let second_item = center
            .upsert_task_reminder(tmp.path(), &second_claim, now + Duration::minutes(2))
            .unwrap();
        assert_eq!(first_item.id, second_item.id);
        assert!(engine
            .mark_delivered(
                &second_claim.occurrence_key,
                second_claim.claim_generation,
                now + Duration::minutes(2),
            )
            .unwrap());
        assert_eq!(
            center
                .list(
                    &jin_core::notification_center::NotificationListRequest::default(),
                    now + Duration::minutes(2),
                )
                .unwrap()
                .items
                .len(),
            1
        );
    }

    #[test]
    fn delivery_truth_is_center_durability() {
        let (tmp, now) = setup();
        create_due_now(tmp.path(), now);
        let denied = RecordingSink {
            delivered: Mutex::new(vec![]),
            attempts: Mutex::new(0),
            failure: Some("permission denied"),
        };
        process_once_at(tmp.path(), &denied, now).unwrap();
        let config = jin_core::Config::load(tmp.path()).unwrap();
        let mut engine = ReminderEngine::open(tmp.path()).unwrap();
        assert!(engine
            .reconcile_and_claim(&config.tasks_dir(), now + Duration::hours(1))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn editing_reminders_would_be_seen_on_mutation_wake_pass() {
        let (tmp, now) = setup();
        let cfg = jin_core::Config::load(tmp.path()).unwrap();
        let task = tasks::create_task(
            &cfg.tasks_dir(),
            CreateTaskParams {
                title: "Edited reminder".to_string(),
                ..Default::default()
            },
        )
        .unwrap();
        tasks::edit_task(
            &cfg.tasks_dir(),
            task.id(),
            EditTaskParams {
                reminders: Some(vec![Reminder {
                    kind: "absolute".to_string(),
                    value: now.to_rfc3339(),
                }]),
                ..Default::default()
            },
        )
        .unwrap();
        let sink = RecordingSink::default();
        process_once_at(tmp.path(), &sink, now).unwrap();
        assert_eq!(sink.delivered.lock().unwrap().len(), 1);
    }

    #[test]
    fn muted_invitations_are_suppressed_without_blocking_task_native_delivery() {
        let (tmp, now) = setup();
        let config = jin_core::Config::load(tmp.path()).unwrap();
        let mut center = jin_core::notification_center::NotificationCenter::open(
            &config.notification_center_path(),
        )
        .unwrap();
        let item = center
            .upsert_source(
                &jin_core::notification_center::NotificationSource {
                    source_key: "google/account/calendar/event/master".to_string(),
                    source_revision: "etag-1".to_string(),
                    request_native_signal: true,
                    new_response_cycle: false,
                    payload: jin_core::notification_center::NotificationPayload::CalendarInvitation(
                        Box::new(jin_core::notification_center::CalendarInvitationPayload {
                            schema_version:
                                jin_core::notification_center::NOTIFICATION_PAYLOAD_SCHEMA_VERSION,
                            account_id: "account".to_string(),
                            account_alias: "Personal".to_string(),
                            calendar_id: "calendar".to_string(),
                            calendar_name: "Calendar".to_string(),
                            canonical_event_id: "event".to_string(),
                            google_event_id: "google-event".to_string(),
                            recurrence:
                                jin_core::notification_center::InvitationRecurrenceIdentity::Single,
                            title: "Review invitation".to_string(),
                            organizer_name: Some("Organizer".to_string()),
                            organizer_email: None,
                            start: "2099-09-03T10:00:00Z".to_string(),
                            end: "2099-09-03T11:00:00Z".to_string(),
                            start_utc: None,
                            end_utc: None,
                            all_day: false,
                            timezone: Some("UTC".to_string()),
                            location: None,
                            self_email: "self@example.com".to_string(),
                            provider_response_status: "needsAction".to_string(),
                            etag: "etag-1".to_string(),
                            provider_subject: "subject".to_string(),
                            auth_generation: 1,
                            route_generation: 1,
                            capabilities: jin_core::notification_center::NotificationCapabilities {
                                can_respond: true,
                                ..Default::default()
                            },
                        }),
                    ),
                },
                now,
            )
            .unwrap()
            .unwrap();
        let task = center
            .upsert_source(
                &jin_core::notification_center::NotificationSource {
                    source_key: "task/native-while-invitations-muted".to_string(),
                    source_revision: "revision-1".to_string(),
                    request_native_signal: true,
                    new_response_cycle: false,
                    payload: jin_core::notification_center::NotificationPayload::TaskReminder(
                        Box::new(jin_core::notification_center::TaskReminderPayload {
                            schema_version:
                                jin_core::notification_center::NOTIFICATION_PAYLOAD_SCHEMA_VERSION,
                            occurrence_key: "native-while-invitations-muted".to_string(),
                            task_id: "task-1".to_string(),
                            title: "Task reminder still delivers".to_string(),
                            scheduled_at: now.to_rfc3339(),
                            list_name: None,
                            project_name: None,
                            task_edit_token: None,
                            capabilities: Default::default(),
                        }),
                    ),
                },
                now,
            )
            .unwrap()
            .unwrap();
        let sink = RecordingSink::default();
        drain_native_deliveries(&mut center, &sink, now, false).unwrap();
        assert_eq!(
            sink.delivered.lock().unwrap().as_slice(),
            ["Task reminder still delivers"]
        );
        assert_eq!(
            center.get_item(&item.id).unwrap().native_state,
            jin_core::notification_center::NativeDeliveryState::Suppressed
        );
        assert_eq!(
            center.get_item(&task.id).unwrap().native_state,
            jin_core::notification_center::NativeDeliveryState::Submitted
        );
        // Re-enabling must not replay the invitation that was pending while muted.
        drain_native_deliveries(&mut center, &sink, now, true).unwrap();
        assert_eq!(
            sink.delivered.lock().unwrap().as_slice(),
            ["Task reminder still delivers"]
        );
    }

    #[test]
    fn transient_native_failure_retries_with_backoff_and_stops_at_ceiling() {
        let (tmp, now) = setup();
        create_due_now(tmp.path(), now);
        let failing = RecordingSink {
            delivered: Mutex::new(vec![]),
            attempts: Mutex::new(0),
            failure: Some("temporary transport failure"),
        };
        process_once_at(tmp.path(), &failing, now).unwrap();
        assert_eq!(*failing.attempts.lock().unwrap(), 1);
        process_once_at(tmp.path(), &failing, now + Duration::minutes(4)).unwrap();
        assert_eq!(*failing.attempts.lock().unwrap(), 1);
        process_once_at(tmp.path(), &failing, now + Duration::minutes(5)).unwrap();
        assert_eq!(*failing.attempts.lock().unwrap(), 2);
        process_once_at(tmp.path(), &failing, now + Duration::minutes(15)).unwrap();
        assert_eq!(*failing.attempts.lock().unwrap(), 3);

        let config = jin_core::Config::load(tmp.path()).unwrap();
        let mut center = jin_core::notification_center::NotificationCenter::open(
            &config.notification_center_path(),
        )
        .unwrap();
        let item = center
            .list(
                &jin_core::notification_center::NotificationListRequest::default(),
                now + Duration::minutes(15),
            )
            .unwrap()
            .items
            .pop()
            .unwrap();
        assert_eq!(
            item.native_state,
            jin_core::notification_center::NativeDeliveryState::Suppressed
        );
        let recovered = RecordingSink::default();
        process_once_at(tmp.path(), &recovered, now + Duration::minutes(20)).unwrap();
        assert!(recovered.delivered.lock().unwrap().is_empty());
    }

    #[test]
    fn calendar_watch_uses_minute_cadence_and_caps_outage_backoff() {
        let mut watch = CalendarWatchBackoff::default();
        assert_eq!(watch.next_delay(), CALENDAR_WATCH_INTERVAL);

        watch.record(false);
        assert_eq!(watch.next_delay(), StdDuration::from_secs(120));
        watch.record(false);
        assert_eq!(watch.next_delay(), StdDuration::from_secs(240));
        watch.record(false);
        assert_eq!(watch.next_delay(), CALENDAR_WATCH_MAX_BACKOFF);
        watch.record(false);
        assert_eq!(watch.next_delay(), CALENDAR_WATCH_MAX_BACKOFF);

        watch.record(true);
        assert_eq!(watch.next_delay(), CALENDAR_WATCH_INTERVAL);
    }
}
