//! AppState — shared state injected into every #[tauri::command].

use std::sync::Arc;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime};

use tokio::sync::Notify;

use crate::root_resolver::LaunchState;

/// Application state managed by the Tauri runtime.
/// Injected into commands via `tauri::State<'_, AppState>`.
pub struct AppState {
    /// Path to the jin root directory (the one containing `.jin/config.toml`).
    pub root: std::path::PathBuf,
    /// Wakes the reminder scheduler after a successful task mutation.
    pub reminder_wake: Arc<Notify>,
    /// Launch mode is chosen once before the WebView starts. The root remains
    /// immutable; setup completion restarts rather than swapping it in place.
    pub launch: LaunchState,
    /// Serializes durable first-run writes and initialization.
    pub bootstrap_gate: Mutex<()>,
    /// The single browser authorization that can own the loopback listener.
    /// The attempt id prevents an old Cancel click from cancelling a retry.
    google_connection: Mutex<Option<GoogleConnectionAttempt>>,
    google_connection_finished: Arc<Notify>,
    /// Cross-route refresh state for calendar work. It is deliberately
    /// anonymous: web content can see activity without learning account,
    /// calendar, provider, or error details.
    pub calendar_sync_activity: CalendarSyncActivity,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CalendarSyncKind {
    Inbound,
    Manual,
    Discovery,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct CalendarSyncActivitySnapshot {
    pub running: bool,
    pub revision: u64,
    pub kind: Option<CalendarSyncKind>,
}

#[derive(Clone)]
pub struct CalendarSyncActivity {
    inner: Arc<Mutex<CalendarSyncActivitySnapshot>>,
    finished: Arc<Notify>,
}

impl Default for CalendarSyncActivity {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(CalendarSyncActivitySnapshot::default())),
            finished: Arc::new(Notify::new()),
        }
    }
}

/// Scoped ownership of the application-level refresh state. Dropping it
/// restores idle state even if a blocking worker fails or is cancelled.
pub struct CalendarSyncLease<R: Runtime> {
    activity: CalendarSyncActivity,
    app: AppHandle<R>,
    active: bool,
}

impl CalendarSyncActivity {
    pub fn snapshot(&self) -> CalendarSyncActivitySnapshot {
        self.inner
            .lock()
            .expect("calendar sync activity lock poisoned")
            .clone()
    }

    pub fn try_begin<R: Runtime>(
        &self,
        app: AppHandle<R>,
        kind: CalendarSyncKind,
    ) -> Option<CalendarSyncLease<R>> {
        let mut snapshot = self
            .inner
            .lock()
            .expect("calendar sync activity lock poisoned");
        if snapshot.running {
            return None;
        }
        snapshot.running = true;
        snapshot.kind = Some(kind);
        snapshot.revision = snapshot.revision.wrapping_add(1);
        let started = snapshot.clone();
        drop(snapshot);
        let _ = app.emit("jin:calendar-sync-activity", started);
        Some(CalendarSyncLease {
            activity: self.clone(),
            app,
            active: true,
        })
    }

    fn finish(&self) -> CalendarSyncActivitySnapshot {
        let mut snapshot = self
            .inner
            .lock()
            .expect("calendar sync activity lock poisoned");
        if snapshot.running {
            snapshot.running = false;
            snapshot.kind = None;
            snapshot.revision = snapshot.revision.wrapping_add(1);
            self.finished.notify_waiters();
        }
        snapshot.clone()
    }

    /// Wait for an owner that began before this call to complete. Register the
    /// notification before reading state so completion cannot be missed.
    pub async fn wait_for_idle(&self) {
        loop {
            let notified = self.finished.notified();
            if !self.snapshot().running {
                return;
            }
            // `notify_waiters` intentionally does not retain a permit for a
            // waiter that has not yet been polled. The short recheck avoids a
            // missed handoff between the snapshot and await without creating
            // a refresh queue or busy loop.
            tokio::select! {
                _ = notified => {},
                _ = tokio::time::sleep(std::time::Duration::from_millis(100)) => {},
            }
        }
    }
}

impl<R: Runtime> CalendarSyncLease<R> {
    pub fn finish(mut self) -> CalendarSyncActivitySnapshot {
        self.active = false;
        let snapshot = self.activity.finish();
        let _ = self
            .app
            .emit("jin:calendar-sync-activity", snapshot.clone());
        snapshot
    }
}

impl<R: Runtime> Drop for CalendarSyncLease<R> {
    fn drop(&mut self) {
        if self.active {
            let snapshot = self.activity.finish();
            let _ = self.app.emit("jin:calendar-sync-activity", snapshot);
        }
    }
}

struct GoogleConnectionAttempt {
    id: String,
    attempt: Arc<jin_core::google::auth::GoogleAuthAttempt>,
}

impl AppState {
    pub fn new(root: std::path::PathBuf, launch: LaunchState) -> Self {
        Self {
            root,
            reminder_wake: Arc::new(Notify::new()),
            launch,
            bootstrap_gate: Mutex::new(()),
            google_connection: Mutex::new(None),
            google_connection_finished: Arc::new(Notify::new()),
            calendar_sync_activity: CalendarSyncActivity::default(),
        }
    }

    pub fn wake_reminders(&self) {
        self.reminder_wake.notify_one();
    }

    pub fn begin_google_connection(
        &self,
        attempt_id: String,
    ) -> Result<Arc<jin_core::google::auth::GoogleAuthAttempt>, String> {
        if attempt_id.trim().is_empty() {
            return Err("Google sign-in attempt id is required".to_string());
        }
        let mut active = self
            .google_connection
            .lock()
            .expect("Google connection lock poisoned");
        if active.is_some() {
            return Err("Google sign-in is already in progress. Cancel it or finish it before trying again."
                .to_string());
        }
        let attempt = Arc::new(jin_core::google::auth::GoogleAuthAttempt::new());
        *active = Some(GoogleConnectionAttempt {
            id: attempt_id,
            attempt: Arc::clone(&attempt),
        });
        Ok(attempt)
    }

    pub fn finish_google_connection(&self, attempt_id: &str) {
        let mut active = self
            .google_connection
            .lock()
            .expect("Google connection lock poisoned");
        if active
            .as_ref()
            .is_some_and(|attempt| attempt.id == attempt_id)
        {
            *active = None;
            self.google_connection_finished.notify_one();
        }
    }

    pub fn google_connection_active(&self) -> bool {
        self.google_connection
            .lock()
            .expect("Google connection lock poisoned")
            .is_some()
    }

    pub fn cancel_google_connection(&self, attempt_id: &str) -> bool {
        let active = self
            .google_connection
            .lock()
            .expect("Google connection lock poisoned");
        let Some(active) = active.as_ref().filter(|attempt| attempt.id == attempt_id) else {
            return false;
        };
        active.attempt.cancel()
    }

    /// Wait until a successful cancellation has actually released the old
    /// loopback listener, so a retry receives a distinct safe listener.
    pub async fn wait_for_google_connection_to_finish(&self, attempt_id: &str) {
        loop {
            let notified = self.google_connection_finished.notified();
            let still_active = self
                .google_connection
                .lock()
                .expect("Google connection lock poisoned")
                .as_ref()
                .is_some_and(|attempt| attempt.id == attempt_id);
            if !still_active {
                return;
            }
            notified.await;
        }
    }
}

#[cfg(test)]
mod calendar_sync_activity_tests {
    use super::*;

    fn test_app() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap()
    }

    #[test]
    fn activity_is_single_flight_and_returns_to_idle_when_released() {
        let activity = CalendarSyncActivity::default();
        let app = test_app();
        let lease = activity
            .try_begin(app.handle().clone(), CalendarSyncKind::Inbound)
            .expect("first owner must acquire activity");
        assert_eq!(
            activity.snapshot(),
            CalendarSyncActivitySnapshot {
                running: true,
                revision: 1,
                kind: Some(CalendarSyncKind::Inbound),
            }
        );
        assert!(activity
            .try_begin(app.handle().clone(), CalendarSyncKind::Manual)
            .is_none());
        assert_eq!(
            lease.finish(),
            CalendarSyncActivitySnapshot {
                running: false,
                revision: 2,
                kind: None,
            }
        );
    }

    #[test]
    fn dropped_lease_cleans_up_activity() {
        let activity = CalendarSyncActivity::default();
        let app = test_app();
        let lease = activity
            .try_begin(app.handle().clone(), CalendarSyncKind::Discovery)
            .expect("first owner must acquire activity");
        drop(lease);
        assert!(!activity.snapshot().running);
        assert_eq!(activity.snapshot().revision, 2);
    }
}
