use jin_core::google::account::{
    DiscoveredCalendar, EventSyncTarget, GoogleAccessRole, GoogleAccountId, GOOGLE_ISSUER,
};
use jin_core::google::client::{HttpResponse, MockHttpClient};
use jin_core::google::migration::MigrationFailpoint;
use jin_core::google::secrets::TokenSet;
use jin_core::sync::audit::redacted_delta;
use jin_core::sync::state::{
    self, OutboxOperation, OutboxOperationKind, SyncDestination, MASTER_RECURRENCE_KEY,
};
use tempfile::TempDir;

struct RecordingHttp {
    responses: std::sync::Mutex<std::collections::VecDeque<jin_core::Result<HttpResponse>>>,
    urls: std::sync::Mutex<Vec<String>>,
}

impl RecordingHttp {
    fn new(responses: Vec<jin_core::Result<HttpResponse>>) -> Self {
        Self {
            responses: std::sync::Mutex::new(responses.into()),
            urls: std::sync::Mutex::new(Vec::new()),
        }
    }

    fn urls(&self) -> Vec<String> {
        self.urls.lock().unwrap().clone()
    }
}

impl jin_core::google::client::HttpClient for RecordingHttp {
    fn get(&self, url: &str, _bearer: &str) -> jin_core::Result<HttpResponse> {
        self.urls.lock().unwrap().push(url.to_string());
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| {
                Err(jin_core::JinError::Integrity(
                    "recording cassette exhausted".to_string(),
                ))
            })
    }

    fn post_json(&self, _: &str, _: &str, _: &serde_json::Value) -> jin_core::Result<HttpResponse> {
        unreachable!()
    }

    fn patch_json(
        &self,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: &serde_json::Value,
    ) -> jin_core::Result<HttpResponse> {
        unreachable!()
    }

    fn delete(&self, _: &str, _: &str, _: Option<&str>) -> jin_core::Result<HttpResponse> {
        unreachable!()
    }

    fn post_form(&self, url: &str, _: &[(&str, &str)]) -> jin_core::Result<serde_json::Value> {
        self.get(url, "").map(|response| response.body)
    }
}

struct CountingHttp {
    calls: std::sync::atomic::AtomicUsize,
}

impl CountingHttp {
    fn new() -> Self {
        Self {
            calls: std::sync::atomic::AtomicUsize::new(0),
        }
    }
}

impl jin_core::google::client::HttpClient for CountingHttp {
    fn get(&self, _url: &str, _bearer: &str) -> jin_core::Result<HttpResponse> {
        self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [], "nextSyncToken": "next"}),
            etag: None,
        })
    }
    fn post_json(
        &self,
        _url: &str,
        _bearer: &str,
        _body: &serde_json::Value,
    ) -> jin_core::Result<HttpResponse> {
        unreachable!()
    }
    fn patch_json(
        &self,
        _url: &str,
        _bearer: &str,
        _etag: Option<&str>,
        _body: &serde_json::Value,
    ) -> jin_core::Result<HttpResponse> {
        unreachable!()
    }
    fn delete(
        &self,
        _url: &str,
        _bearer: &str,
        _etag: Option<&str>,
    ) -> jin_core::Result<HttpResponse> {
        unreachable!()
    }
    fn post_form(
        &self,
        _url: &str,
        _params: &[(&str, &str)],
    ) -> jin_core::Result<serde_json::Value> {
        unreachable!()
    }
}

fn configured_root() -> (TempDir, jin_core::Config, EventSyncTarget) {
    let tmp = TempDir::new().unwrap();
    jin_core::ops::init(tmp.path()).unwrap();
    let mut config = jin_core::Config::load(tmp.path()).unwrap();
    config.token_backend = "file".to_string();
    let account_id = config
        .google_registry
        .add_pending_account("Personal")
        .unwrap();
    config
        .google_registry
        .account_mut(&account_id)
        .unwrap()
        .bind_subject(
            GOOGLE_ISSUER,
            "subject-personal",
            Some("p@example.com".to_string()),
        )
        .unwrap();
    config
        .google_registry
        .reconcile_calendars(
            &account_id,
            vec![DiscoveredCalendar {
                calendar_id: "primary".to_string(),
                name: "Personal".to_string(),
                primary: true,
                access_role: GoogleAccessRole::Owner,
                allowed_conference_solution_types: vec![],
            }],
        )
        .unwrap();
    config.google_sync_schema_version = Some(jin_core::config::GOOGLE_SYNC_SCHEMA_VERSION);
    config.write_google_v2_guard().unwrap();
    config.save().unwrap();
    let target = EventSyncTarget::new(account_id, "primary").unwrap();
    (tmp, config, target)
}

fn tokens() -> TokenSet {
    TokenSet {
        access_token: "access".to_string(),
        refresh_token: Some("refresh".to_string()),
        expires_at: i64::MAX,
        scope: "https://www.googleapis.com/auth/calendar".to_string(),
        client_id: "client".to_string(),
        account: None,
    }
}

fn google_event(id: &str, title: &str) -> serde_json::Value {
    serde_json::json!({
        "id": id, "summary": title, "status": "confirmed", "etag": format!("etag-{id}"),
        "created": "2026-08-20T10:00:00Z", "updated": "2026-08-20T10:00:00Z",
        "start": {"dateTime": "2026-08-20T10:00:00Z", "timeZone": "UTC"},
        "end": {"dateTime": "2026-08-20T11:00:00Z", "timeZone": "UTC"}
    })
}

fn google_occurrence(id: &str, title: &str, original: &str) -> serde_json::Value {
    let mut event = google_event(id, title);
    event["recurringEventId"] = serde_json::json!("remote-master");
    event["originalStartTime"] = serde_json::json!({"dateTime": original, "timeZone": "UTC"});
    event
}

#[test]
fn same_etag_recurring_google_mirror_repairs_only_legacy_offset_projection_when_clean() {
    let (tmp, config, target) = configured_root();
    let destination =
        SyncDestination::google(target.account_id.as_str(), target.calendar_id.clone());
    let conn = state::open_sync_db(&config.sync_dir()).unwrap();
    let account = config.google_registry.account(&target.account_id).unwrap();
    let calendar = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.calendar_id == target.calendar_id)
        .unwrap();

    let mut master = google_event("clock-master", "Series");
    master["recurrence"] = serde_json::json!(["RRULE:FREQ=WEEKLY"]);
    let mut occurrence =
        google_occurrence("clock-occurrence", "Series", "2026-01-15T16:00:00-03:00");
    occurrence["recurringEventId"] = serde_json::json!("clock-master");
    occurrence["start"] =
        serde_json::json!({"dateTime":"2026-01-15T16:00:00-03:00","timeZone":"America/Edmonton"});
    occurrence["end"] =
        serde_json::json!({"dateTime":"2026-01-15T17:00:00-03:00","timeZone":"America/Edmonton"});
    occurrence["originalStartTime"] =
        serde_json::json!({"dateTime":"2026-01-15T16:00:00-03:00","timeZone":"America/Edmonton"});
    let bootstrap = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[master],"nextSyncToken":"clock-cursor"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[occurrence.clone()]}),
            etag: None,
        }),
    ]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &bootstrap,
    )
    .unwrap();
    let entry = state::list_scoped_entries_for_destination(&conn, &destination)
        .unwrap()
        .into_iter()
        .find(|entry| entry.google_event_id.as_deref() == Some("clock-occurrence"))
        .unwrap();
    let mut legacy = jin_core::ops::events::get_event(&config.events_dir(), &entry.jin_id).unwrap();
    legacy.frontmatter.start = jin_core::model::event::TemporalValue::DateTime(
        chrono::NaiveDate::from_ymd_opt(2026, 1, 15)
            .unwrap()
            .and_hms_opt(16, 0, 0)
            .unwrap(),
    );
    legacy.frontmatter.end = jin_core::model::event::TemporalValue::DateTime(
        chrono::NaiveDate::from_ymd_opt(2026, 1, 15)
            .unwrap()
            .and_hms_opt(17, 0, 0)
            .unwrap(),
    );
    legacy.body = "preserved body".to_string();
    jin_core::store::fs::write_event(&config.events_dir(), &legacy).unwrap();
    jin_core::google::route_ownership::stamp_clean(&config.events_dir(), &entry.jin_id).unwrap();

    let refresh = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[],"nextSyncToken":"clock-cursor-2"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[occurrence.clone()]}),
            etag: None,
        }),
    ]);
    let repaired = jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &refresh,
    )
    .unwrap();
    assert!(repaired.pulled > 0);
    let corrected = jin_core::ops::events::get_event(&config.events_dir(), &entry.jin_id).unwrap();
    assert!(
        matches!(corrected.frontmatter.start, jin_core::model::event::TemporalValue::DateTime(value) if value == chrono::NaiveDate::from_ymd_opt(2026, 1, 15).unwrap().and_hms_opt(12, 0, 0).unwrap())
    );
    assert!(
        matches!(corrected.frontmatter.end, jin_core::model::event::TemporalValue::DateTime(value) if value == chrono::NaiveDate::from_ymd_opt(2026, 1, 15).unwrap().and_hms_opt(13, 0, 0).unwrap())
    );
    assert_eq!(corrected.body, "preserved body");
    let jin_core::model::event::TemporalValue::DateTime(start) = corrected.frontmatter.start else {
        panic!("corrected start must be timed");
    };
    let jin_core::model::event::TemporalValue::DateTime(end) = corrected.frontmatter.end else {
        panic!("corrected end must be timed");
    };
    assert_eq!(
        jin_core::time::resolve_to_utc(start, "America/Edmonton")
            .unwrap()
            .utc(),
        chrono::DateTime::parse_from_rfc3339("2026-01-15T19:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc)
    );
    assert_eq!(
        jin_core::time::resolve_to_utc(end, "America/Edmonton")
            .unwrap()
            .utc(),
        chrono::DateTime::parse_from_rfc3339("2026-01-15T20:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc)
    );
    let corrected_bytes =
        std::fs::read(config.events_dir().join(format!("{}.md", entry.jin_id))).unwrap();

    let repeat = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[],"nextSyncToken":"clock-cursor-3"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[occurrence.clone()]}),
            etag: None,
        }),
    ]);
    assert_eq!(
        jin_core::google::multi_sync::pull_destination(
            tmp.path(),
            &conn,
            &target,
            account.auth_generation,
            calendar.route_generation,
            &tokens(),
            &repeat
        )
        .unwrap()
        .pulled,
        0
    );
    assert_eq!(
        std::fs::read(config.events_dir().join(format!("{}.md", entry.jin_id))).unwrap(),
        corrected_bytes
    );

    let mut malformed = occurrence.clone();
    malformed["start"]["timeZone"] = serde_json::json!("Not/AZone");
    let malformed_refresh = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[],"nextSyncToken":"clock-cursor-malformed"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[malformed]}),
            etag: None,
        }),
    ]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &malformed_refresh,
    )
    .unwrap();
    assert_eq!(
        std::fs::read(config.events_dir().join(format!("{}.md", entry.jin_id))).unwrap(),
        corrected_bytes
    );

    let mut dirty = corrected;
    dirty.frontmatter.title = "Local edit".to_string();
    dirty.frontmatter.start = legacy.frontmatter.start;
    jin_core::store::fs::write_event(&config.events_dir(), &dirty).unwrap();
    let dirty_bytes =
        std::fs::read(config.events_dir().join(format!("{}.md", entry.jin_id))).unwrap();
    let unqueued_dirty_refresh = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[],"nextSyncToken":"clock-cursor-dirty"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[occurrence.clone()]}),
            etag: None,
        }),
    ]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &unqueued_dirty_refresh,
    )
    .unwrap();
    assert_eq!(
        std::fs::read(config.events_dir().join(format!("{}.md", entry.jin_id))).unwrap(),
        dirty_bytes
    );

    jin_core::google::route_ownership::stamp_clean(&config.events_dir(), &entry.jin_id).unwrap();
    let mut pending = operation(destination.clone(), "pending-clock-occurrence");
    pending.jin_id = entry.jin_id.clone();
    pending.google_event_id = entry.google_event_id.clone();
    pending.recurrence_key = entry.recurrence_key.clone();
    pending.auth_generation = account.auth_generation;
    pending.route_generation = calendar.route_generation;
    state::enqueue_outbox(&conn, &pending).unwrap();
    let dirty_refresh = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[],"nextSyncToken":"clock-cursor-4"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items":[occurrence]}),
            etag: None,
        }),
    ]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &dirty_refresh,
    )
    .unwrap();
    assert_eq!(
        std::fs::read(config.events_dir().join(format!("{}.md", entry.jin_id))).unwrap(),
        dirty_bytes
    );
    assert_eq!(
        state::get_route_outbox_operation(&conn, &destination, "pending-clock-occurrence")
            .unwrap()
            .unwrap()
            .state,
        "pending"
    );
}

#[test]
fn same_etag_standalone_google_mirror_repairs_legacy_offset_projection() {
    let (tmp, config, target) = configured_root();
    let destination =
        SyncDestination::google(target.account_id.as_str(), target.calendar_id.clone());
    let conn = state::open_sync_db(&config.sync_dir()).unwrap();
    let account = config.google_registry.account(&target.account_id).unwrap();
    let calendar = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.calendar_id == target.calendar_id)
        .unwrap();
    let mut item = google_event("clock-standalone", "Standalone");
    item["start"] =
        serde_json::json!({"dateTime":"2026-07-15T16:00:00-03:00","timeZone":"America/Edmonton"});
    item["end"] =
        serde_json::json!({"dateTime":"2026-07-15T17:00:00-03:00","timeZone":"America/Edmonton"});
    let bootstrap = RecordingHttp::new(vec![Ok(HttpResponse {
        status: 200,
        body: serde_json::json!({"items":[item.clone()],"nextSyncToken":"standalone-cursor"}),
        etag: None,
    })]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &bootstrap,
    )
    .unwrap();
    let entry = state::get_scoped_entry_by_remote_id(
        &conn,
        &destination,
        "clock-standalone",
        MASTER_RECURRENCE_KEY,
    )
    .unwrap()
    .unwrap();
    let mut legacy = jin_core::ops::events::get_event(&config.events_dir(), &entry.jin_id).unwrap();
    legacy.frontmatter.start = jin_core::model::event::TemporalValue::DateTime(
        chrono::NaiveDate::from_ymd_opt(2026, 7, 15)
            .unwrap()
            .and_hms_opt(16, 0, 0)
            .unwrap(),
    );
    legacy.frontmatter.end = jin_core::model::event::TemporalValue::DateTime(
        chrono::NaiveDate::from_ymd_opt(2026, 7, 15)
            .unwrap()
            .and_hms_opt(17, 0, 0)
            .unwrap(),
    );
    legacy.body = "standalone body".to_string();
    jin_core::store::fs::write_event(&config.events_dir(), &legacy).unwrap();
    jin_core::google::route_ownership::stamp_clean(&config.events_dir(), &entry.jin_id).unwrap();
    let refresh = RecordingHttp::new(vec![Ok(HttpResponse {
        status: 200,
        body: serde_json::json!({"items":[item],"nextSyncToken":"standalone-cursor-2"}),
        etag: None,
    })]);
    assert!(
        jin_core::google::multi_sync::pull_destination(
            tmp.path(),
            &conn,
            &target,
            account.auth_generation,
            calendar.route_generation,
            &tokens(),
            &refresh,
        )
        .unwrap()
        .pulled
            > 0
    );
    let repaired = jin_core::ops::events::get_event(&config.events_dir(), &entry.jin_id).unwrap();
    assert_eq!(repaired.body, "standalone body");
    assert!(matches!(
        repaired.frontmatter.start,
        jin_core::model::event::TemporalValue::DateTime(value)
            if value == chrono::NaiveDate::from_ymd_opt(2026, 7, 15).unwrap().and_hms_opt(13, 0, 0).unwrap()
    ));
}

fn google_working_location(mut event: serde_json::Value) -> serde_json::Value {
    event["eventType"] = serde_json::json!("workingLocation");
    event["workingLocationProperties"] = serde_json::json!({"type": "homeOffice"});
    event
}

#[test]
fn legacy_cursor_reclassifies_unchanged_google_working_locations_without_writes() {
    let (tmp, config, target) = configured_root();
    let destination =
        SyncDestination::google(target.account_id.as_str(), target.calendar_id.clone());
    let conn = state::open_sync_db(&config.sync_dir()).unwrap();
    let account = config.google_registry.account(&target.account_id).unwrap();
    let calendar = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.calendar_id == target.calendar_id)
        .unwrap();

    // This models an on-disk projection produced before `eventType` was
    // persisted. The remote etags stay unchanged through the upgrade.
    let mut legacy_master = google_event("remote-master", "Home");
    legacy_master["recurrence"] = serde_json::json!(["RRULE:FREQ=WEEKLY"]);
    let legacy_occurrence = google_occurrence("remote-occurrence", "Home", "2026-08-20T10:00:00Z");
    let ordinary_home = google_event("ordinary-home", "Home");
    let bootstrap = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({
                "items": [legacy_master.clone(), ordinary_home.clone()],
                "nextSyncToken": "legacy-cursor"
            }),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [legacy_occurrence.clone()]}),
            etag: None,
        }),
    ]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &bootstrap,
    )
    .unwrap();
    assert!(state::working_location_backfill_completed(&conn, &destination).unwrap());

    let master = state::get_scoped_entry_by_remote_id(
        &conn,
        &destination,
        "remote-master",
        MASTER_RECURRENCE_KEY,
    )
    .unwrap()
    .unwrap();
    let occurrence = state::get_scoped_entry_by_remote_id(
        &conn,
        &destination,
        "remote-occurrence",
        "2026-08-20T10:00:00+00:00@UTC",
    )
    .unwrap()
    .unwrap();
    let ordinary = state::get_scoped_entry_by_remote_id(
        &conn,
        &destination,
        "ordinary-home",
        MASTER_RECURRENCE_KEY,
    )
    .unwrap()
    .unwrap();

    // A real pre-upgrade destination has a cursor but no completion marker.
    conn.execute(
        "DELETE FROM working_location_backfill_v1
         WHERE provider=?1 AND account_id=?2 AND calendar_id=?3",
        rusqlite::params![
            destination.provider,
            destination.account_id,
            destination.calendar_id
        ],
    )
    .unwrap();

    let upgraded_master = google_working_location(legacy_master);
    let upgraded_occurrence = google_working_location(legacy_occurrence);
    let upgrade = RecordingHttp::new(vec![
        // The ordinary incremental stream cannot see unchanged legacy rows.
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [], "nextSyncToken": "post-upgrade-cursor"}),
            etag: None,
        }),
        // The narrow typed scan upgrades the unexpanded resource.
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [upgraded_master]}),
            etag: None,
        }),
        // The normal occurrence snapshot upgrades materialized instances.
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [upgraded_occurrence]}),
            etag: None,
        }),
    ]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &upgrade,
    )
    .unwrap();

    assert!(state::working_location_backfill_completed(&conn, &destination).unwrap());
    let master_after =
        jin_core::ops::events::get_event(&config.events_dir(), &master.jin_id).unwrap();
    let occurrence_after =
        jin_core::ops::events::get_event(&config.events_dir(), &occurrence.jin_id).unwrap();
    let ordinary_after =
        jin_core::ops::events::get_event(&config.events_dir(), &ordinary.jin_id).unwrap();
    assert_eq!(master_after.id(), master.jin_id);
    assert_eq!(occurrence_after.id(), occurrence.jin_id);
    assert_eq!(
        master_after.frontmatter.event_type.as_deref(),
        Some("workingLocation")
    );
    assert_eq!(
        occurrence_after.frontmatter.event_type.as_deref(),
        Some("workingLocation")
    );
    assert_eq!(ordinary_after.frontmatter.event_type, None);

    // Calendar retains the classification, while the Today projection omits
    // status events but leaves an ordinary event named Home intact.
    jin_core::ops::api::refresh(tmp.path()).unwrap();
    let calendar_events = jin_core::ops::api::list_events(tmp.path(), false).unwrap();
    assert!(calendar_events.iter().any(|event| {
        event.id == occurrence.jin_id
            && event.title == "Home"
            && event.event_type.as_deref() == Some("workingLocation")
    }));
    assert!(calendar_events.iter().any(|event| {
        event.id == ordinary.jin_id && event.title == "Home" && event.event_type.is_none()
    }));
    let date = chrono::NaiveDate::from_ymd_opt(2026, 8, 20).unwrap();
    let today = jin_core::ops::api::today_projection_for_date(tmp.path(), Some(date)).unwrap();
    assert!(today
        .agenda
        .timed_events
        .iter()
        .all(|event| event.id != occurrence.jin_id && event.id != master.jin_id));
    assert!(today
        .agenda
        .timed_events
        .iter()
        .any(|event| event.id == ordinary.jin_id && event.title == "Home"));

    let urls = upgrade.urls();
    assert!(urls
        .iter()
        .any(|url| url.contains("eventTypes=workingLocation")));
    assert!(urls.iter().all(|url| !url.contains("sendUpdates=")));
}

#[test]
fn working_location_backfill_retries_after_a_partial_typed_scan_without_partial_upgrade() {
    let (tmp, config, target) = configured_root();
    let destination =
        SyncDestination::google(target.account_id.as_str(), target.calendar_id.clone());
    let conn = state::open_sync_db(&config.sync_dir()).unwrap();
    let account = config.google_registry.account(&target.account_id).unwrap();
    let calendar = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.calendar_id == target.calendar_id)
        .unwrap();
    let legacy = google_event("remote-home", "Home");

    let bootstrap = RecordingHttp::new(vec![Ok(HttpResponse {
        status: 200,
        body: serde_json::json!({"items": [legacy.clone()], "nextSyncToken": "legacy-cursor"}),
        etag: None,
    })]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &bootstrap,
    )
    .unwrap();
    let entry = state::get_scoped_entry_by_remote_id(
        &conn,
        &destination,
        "remote-home",
        MASTER_RECURRENCE_KEY,
    )
    .unwrap()
    .unwrap();
    conn.execute(
        "DELETE FROM working_location_backfill_v1
         WHERE provider=?1 AND account_id=?2 AND calendar_id=?3",
        rusqlite::params![
            destination.provider,
            destination.account_id,
            destination.calendar_id
        ],
    )
    .unwrap();

    let failed = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [], "nextSyncToken": "cursor-after-failure"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({
                "items": [google_working_location(legacy.clone())],
                "nextPageToken": "typed-page-2"
            }),
            etag: None,
        }),
        Err(jin_core::JinError::Offline(
            "typed scan interrupted".to_string(),
        )),
    ]);
    assert!(jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &failed,
    )
    .is_err());
    assert!(!state::working_location_backfill_completed(&conn, &destination).unwrap());
    assert_eq!(
        jin_core::ops::events::get_event(&config.events_dir(), &entry.jin_id)
            .unwrap()
            .frontmatter
            .event_type,
        None,
        "no file may be partially upgraded before every typed page arrives"
    );

    let retry = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [], "nextSyncToken": "cursor-after-retry"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [google_working_location(legacy)]}),
            etag: None,
        }),
    ]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &retry,
    )
    .unwrap();
    assert!(state::working_location_backfill_completed(&conn, &destination).unwrap());
    let upgraded = jin_core::ops::events::get_event(&config.events_dir(), &entry.jin_id).unwrap();
    assert_eq!(upgraded.id(), entry.jin_id);
    assert_eq!(
        upgraded.frontmatter.event_type.as_deref(),
        Some("workingLocation")
    );
    assert!(retry
        .urls()
        .iter()
        .any(|url| url.contains("eventTypes=workingLocation")));
}

#[test]
fn working_location_backfill_defers_dirty_pending_canonical_until_delivery_completes() {
    let (tmp, config, target) = configured_root();
    let destination =
        SyncDestination::google(target.account_id.as_str(), target.calendar_id.clone());
    let conn = state::open_sync_db(&config.sync_dir()).unwrap();
    let account = config.google_registry.account(&target.account_id).unwrap();
    let calendar = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.calendar_id == target.calendar_id)
        .unwrap();
    let legacy = google_event("remote-home", "Home");
    let bootstrap = RecordingHttp::new(vec![Ok(HttpResponse {
        status: 200,
        body: serde_json::json!({"items": [legacy.clone()], "nextSyncToken": "legacy-cursor"}),
        etag: None,
    })]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &bootstrap,
    )
    .unwrap();
    let entry = state::get_scoped_entry_by_remote_id(
        &conn,
        &destination,
        "remote-home",
        MASTER_RECURRENCE_KEY,
    )
    .unwrap()
    .unwrap();
    conn.execute(
        "DELETE FROM working_location_backfill_v1
         WHERE provider=?1 AND account_id=?2 AND calendar_id=?3",
        rusqlite::params![
            destination.provider,
            destination.account_id,
            destination.calendar_id
        ],
    )
    .unwrap();

    let mut local = jin_core::ops::events::get_event(&config.events_dir(), &entry.jin_id).unwrap();
    local.frontmatter.title = "Locally edited Home".to_string();
    jin_core::store::fs::write_event(&config.events_dir(), &local).unwrap();
    let canonical_path = config.events_dir().join(format!("{}.md", entry.jin_id));
    let canonical_before = std::fs::read(&canonical_path).unwrap();
    let mut pending = operation(destination.clone(), "pending-local-home");
    pending.jin_id = entry.jin_id.clone();
    pending.google_event_id = entry.google_event_id.clone();
    pending.recurrence_key = entry.recurrence_key.clone();
    pending.auth_generation = account.auth_generation;
    pending.route_generation = calendar.route_generation;
    state::enqueue_outbox(&conn, &pending).unwrap();

    let deferred = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [], "nextSyncToken": "cursor-after-defer"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [google_working_location(legacy.clone())]}),
            etag: None,
        }),
    ]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &deferred,
    )
    .unwrap();
    assert!(!state::working_location_backfill_completed(&conn, &destination).unwrap());
    assert_eq!(std::fs::read(&canonical_path).unwrap(), canonical_before);
    assert_eq!(
        state::get_route_outbox_operation(&conn, &destination, "pending-local-home")
            .unwrap()
            .unwrap()
            .state,
        "pending"
    );

    state::complete_outbox_operation(&conn, &destination, "pending-local-home").unwrap();
    jin_core::google::route_ownership::stamp_clean(&config.events_dir(), &entry.jin_id).unwrap();
    let eligible = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [], "nextSyncToken": "cursor-after-delivery"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [google_working_location(legacy)]}),
            etag: None,
        }),
    ]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &eligible,
    )
    .unwrap();
    let upgraded = jin_core::ops::events::get_event(&config.events_dir(), &entry.jin_id).unwrap();
    assert_eq!(upgraded.frontmatter.title, "Locally edited Home");
    assert_eq!(
        upgraded.frontmatter.event_type.as_deref(),
        Some("workingLocation")
    );
    assert!(state::working_location_backfill_completed(&conn, &destination).unwrap());
}

fn operation(destination: SyncDestination, operation_id: &str) -> OutboxOperation {
    OutboxOperation {
        operation_id: operation_id.to_string(),
        destination,
        jin_id: "01HZZZZZZZZZZZZZZZZZZZZZZZ".to_string(),
        recurrence_key: MASTER_RECURRENCE_KEY.to_string(),
        google_event_id: None,
        operation: OutboxOperationKind::Insert,
        base_etag: None,
        canonical_revision: "sha256:canonical".to_string(),
        auth_generation: 1,
        route_generation: 1,
        payload: Some(serde_json::json!({"summary": "Safe"})),
        state: "pending".to_string(),
        pause_reason: None,
        reviewed: false,
    }
}

#[test]
fn sync_state_composite_recurrence_collision_schema() {
    let tmp = TempDir::new().unwrap();
    let conn = state::open_sync_db(tmp.path()).unwrap();
    let personal = SyncDestination::google("account-personal", "shared-id");
    let work = SyncDestination::google("account-work", "shared-id");

    state::enqueue_outbox(&conn, &operation(personal.clone(), "same-operation")).unwrap();
    state::enqueue_outbox(&conn, &operation(work.clone(), "same-operation")).unwrap();

    assert_eq!(
        state::list_route_outbox(&conn, &personal, "pending")
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        state::list_route_outbox(&conn, &work, "pending")
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn account_registry_disconnect_scopes_cursor_and_outbox() {
    let tmp = TempDir::new().unwrap();
    let conn = state::open_sync_db(tmp.path()).unwrap();
    let google = SyncDestination::google("same-account", "calendar-a");
    let other = SyncDestination {
        provider: "other-provider".to_string(),
        account_id: "same-account".to_string(),
        calendar_id: "calendar-a".to_string(),
    };
    state::enqueue_outbox(&conn, &operation(google.clone(), "disconnect-op")).unwrap();
    state::enqueue_outbox(&conn, &operation(other.clone(), "disconnect-op")).unwrap();

    state::clear_account_state(&conn, "google", "same-account").unwrap();
    assert_eq!(
        state::list_route_outbox(&conn, &google, "paused")
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        state::list_route_outbox(&conn, &other, "pending")
            .unwrap()
            .len(),
        1
    );
    assert!(
        state::review_outbox_operation(&conn, &other, "missing-on-this-route", true, 2, 2,)
            .is_err()
    );
    state::review_outbox_operation(&conn, &google, "disconnect-op", true, 2, 2).unwrap();
    assert_eq!(
        state::list_route_outbox(&conn, &google, "pending")
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn event_mutation_intent_route_is_immutable() {
    let tmp = TempDir::new().unwrap();
    let personal = EventSyncTarget::new(
        GoogleAccountId::parse("account-personal").unwrap(),
        "same-calendar-id",
    )
    .unwrap();
    let work = EventSyncTarget::new(
        GoogleAccountId::parse("account-work").unwrap(),
        "same-calendar-id",
    )
    .unwrap();
    jin_core::google::route_ownership::write(tmp.path(), "event-id", &personal).unwrap();

    jin_core::google::route_ownership::validate(tmp.path(), "event-id", &personal).unwrap();
    assert!(jin_core::google::route_ownership::validate(tmp.path(), "event-id", &work).is_err());
}

#[test]
fn conflict_google_412_audit_contract() {
    let delta = serde_json::json!({
        "summary": "safe",
        "access_token": "secret",
        "nested": {"alias": "Work", "local_context": {"task": "private"}},
        "items": [{"client_secret": "secret"}, {"location": "safe"}]
    });
    let redacted = redacted_delta(&delta);
    let serialized = serde_json::to_string(&redacted).unwrap();

    assert_eq!(redacted["summary"], "safe");
    assert_eq!(redacted["items"][1]["location"], "safe");
    for forbidden in ["access_token", "client_secret", "local_context", "Work"] {
        assert!(!serialized.contains(forbidden));
    }
}

#[test]
fn config_migration_token_copy_failure_rolls_back() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path();
    std::fs::create_dir_all(root.join(".jin/sync")).unwrap();
    std::fs::create_dir_all(root.join("events")).unwrap();
    let mut config = jin_core::Config::new(root.to_path_buf());
    config.calendar_id = Some("legacy-calendar".to_string());
    config.token_backend = "file".to_string();
    config.save().unwrap();
    let before = std::fs::read(jin_core::Config::config_path(root)).unwrap();
    std::fs::write(root.join(".jin/sync/tokens.enc"), b"not-an-encrypted-token").unwrap();

    assert!(jin_core::google::migration::migrate_singleton(root, Some("passphrase")).is_err());
    assert_eq!(
        std::fs::read(jin_core::Config::config_path(root)).unwrap(),
        before
    );
    assert!(root.join(".jin/sync/tokens.enc").exists());
    assert!(!jin_core::Config::load(root).unwrap().google_v2_active());
}

#[test]
fn config_migration_old_binary_write_guard_fixture() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path();
    std::fs::create_dir_all(root.join(".jin")).unwrap();
    let config = jin_core::Config::new(root.to_path_buf());
    config.save().unwrap();
    assert!(config.ensure_singleton_write_allowed().is_ok());

    config.write_google_v2_guard().unwrap();
    assert!(config.ensure_singleton_write_allowed().is_err());
}

#[test]
fn config_migration_all_phase_failure_injection() {
    for failpoint in [
        MigrationFailpoint::AfterPrepared,
        MigrationFailpoint::AfterTokenCopied,
        MigrationFailpoint::AfterRegistryWritten,
        MigrationFailpoint::AfterActivated,
    ] {
        let tmp = TempDir::new().unwrap();
        jin_core::ops::init(tmp.path()).unwrap();
        let mut config = jin_core::Config::load(tmp.path()).unwrap();
        config.calendar_id = Some("legacy-calendar".to_string());
        config.save().unwrap();

        assert!(
            jin_core::google::migration::migrate_singleton_with_failpoint(
                tmp.path(),
                None,
                Some(failpoint),
            )
            .is_err()
        );
        let recovered = jin_core::google::migration::migrate_singleton(tmp.path(), None)
            .unwrap()
            .unwrap();
        assert!(recovered.activated, "failed to recover from {failpoint:?}");
        let current = jin_core::Config::load(tmp.path()).unwrap();
        assert!(current.google_v2_active());
        assert!(current.calendar_id.is_none());
        assert!(tmp.path().join(".jin/google-v2-required").exists());
        assert_eq!(current.google_registry.accounts.len(), 1);
    }
}

#[test]
fn config_migration_historical_singleton_layout_refuses_write() {
    #[derive(serde::Deserialize)]
    struct HistoricalConfig {
        calendar_id: Option<String>,
    }
    fn historical_writer(root: &std::path::Path) -> Result<(), &'static str> {
        let config: HistoricalConfig =
            toml::from_str(&std::fs::read_to_string(root.join(".jin/config.toml")).unwrap())
                .unwrap();
        if config.calendar_id.is_none() {
            return Err("legacy calendar destination unavailable");
        }
        std::fs::write(root.join("events/historical-write"), b"unsafe").unwrap();
        Ok(())
    }

    let tmp = TempDir::new().unwrap();
    jin_core::ops::init(tmp.path()).unwrap();
    let mut config = jin_core::Config::load(tmp.path()).unwrap();
    config.calendar_id = Some("legacy-calendar".to_string());
    config.save().unwrap();
    jin_core::google::migration::migrate_singleton(tmp.path(), None).unwrap();

    assert!(historical_writer(tmp.path()).is_err());
    assert!(!tmp.path().join("events/historical-write").exists());
    let active = jin_core::Config::load(tmp.path()).unwrap();
    assert!(jin_core::google::secrets::delete_tokens(tmp.path(), &active).is_err());
}

#[test]
fn event_mutation_routed_create_recovery_restores_sidecar() {
    use chrono::NaiveDateTime;
    use jin_core::model::event::{TemporalValue, ValueType};
    let (tmp, config, target) = configured_root();
    let service = jin_core::ops::event_mutation::EventMutationService::new(tmp.path()).unwrap();
    let start = NaiveDateTime::parse_from_str("2026-08-20T10:00:00", "%Y-%m-%dT%H:%M:%S").unwrap();
    let event = service
        .create(
            jin_core::ops::events::CreateEventParams {
                title: "Recover route".to_string(),
                body: String::new(),
                start: TemporalValue::DateTime(start),
                end: TemporalValue::DateTime(start + chrono::Duration::hours(1)),
                start_value_type: ValueType::DateTime,
                end_value_type: ValueType::DateTime,
                is_all_day: false,
                start_tzid: None,
                end_tzid: None,
                floating: true,
                ical_uid: None,
                description: None,
                location: None,
                attendees: None,
                conference_data: None,
                reminders: None,
            },
            Some(target.clone()),
            "route-recovery",
        )
        .unwrap();
    jin_core::google::route_ownership::clear(&config.events_dir(), event.id()).unwrap();
    let journal_path = config
        .sync_dir()
        .join("mutation-journal/route-recovery.json");
    let mut journal: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&journal_path).unwrap()).unwrap();
    journal["finalized"] = serde_json::Value::Bool(false);
    std::fs::write(&journal_path, serde_json::to_vec_pretty(&journal).unwrap()).unwrap();

    assert_eq!(service.recover().unwrap(), 1);
    jin_core::google::route_ownership::validate_local(
        &config.events_dir(),
        event.id(),
        &target,
        &config.google_registry,
    )
    .unwrap();
}

#[test]
fn promotion_requires_typed_destination_and_publishes_exact_route() {
    use chrono::NaiveDateTime;
    let (tmp, mut config, personal) = configured_root();
    let work_id = config.google_registry.add_pending_account("Work").unwrap();
    config
        .google_registry
        .account_mut(&work_id)
        .unwrap()
        .bind_subject(
            GOOGLE_ISSUER,
            "subject-work",
            Some("w@example.com".to_string()),
        )
        .unwrap();
    config
        .google_registry
        .reconcile_calendars(
            &work_id,
            vec![DiscoveredCalendar {
                calendar_id: "work-primary".to_string(),
                name: "Work".to_string(),
                primary: true,
                access_role: GoogleAccessRole::Writer,
                allowed_conference_solution_types: vec![],
            }],
        )
        .unwrap();
    config.save().unwrap();
    let task = jin_core::ops::tasks::create_task(
        &config.tasks_dir(),
        jin_core::ops::tasks::CreateTaskParams {
            title: "Publish planning block".to_string(),
            ..Default::default()
        },
    )
    .unwrap();
    let params = || jin_core::ops::promote::PromoteParams {
        start_dt: NaiveDateTime::parse_from_str("2026-08-20T10:00:00", "%Y-%m-%dT%H:%M:%S")
            .unwrap(),
        tzid: None,
    };
    let error = jin_core::ops::promote::promote_with_operation_id(
        tmp.path(),
        task.id(),
        params(),
        "ambiguous-promote",
    )
    .unwrap_err();
    assert!(matches!(
        error,
        jin_core::JinError::AmbiguousDestination { count: 2 }
    ));
    assert!(
        jin_core::ops::events::list_events(&config.events_dir(), false)
            .unwrap()
            .is_empty()
    );

    let event = jin_core::ops::promote::promote_with_destination_and_operation_id(
        tmp.path(),
        task.id(),
        params(),
        Some(personal.clone()),
        false,
        "routed-promote",
    )
    .unwrap();
    jin_core::google::route_ownership::validate_local(
        &config.events_dir(),
        event.id(),
        &personal,
        &config.google_registry,
    )
    .unwrap();
    let conn = state::open_sync_db(&config.sync_dir()).unwrap();
    let route = SyncDestination::google(personal.account_id.as_str(), personal.calendar_id);
    assert_eq!(
        state::list_route_outbox(&conn, &route, "pending")
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn sync_orchestrator_stale_generation_blocks_before_provider_request() {
    let (tmp, mut config, target) = configured_root();
    let captured_auth_generation = config
        .google_registry
        .account(&target.account_id)
        .unwrap()
        .auth_generation;
    let route_generation = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.calendar_id == target.calendar_id)
        .unwrap()
        .route_generation;
    config
        .google_registry
        .account_mut(&target.account_id)
        .unwrap()
        .auth_generation += 1;
    config.save().unwrap();
    let conn = state::open_sync_db(&config.sync_dir()).unwrap();
    let http = CountingHttp::new();

    assert!(jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        captured_auth_generation,
        route_generation,
        &tokens(),
        &http,
    )
    .is_err());
    assert_eq!(http.calls.load(std::sync::atomic::Ordering::SeqCst), 0);
}

#[test]
fn google_sync_recurring_series_identity_and_jin_unpublish_are_reachable() {
    let (tmp, config, target) = configured_root();
    let destination =
        SyncDestination::google(target.account_id.as_str(), target.calendar_id.clone());
    let conn = state::open_sync_db(&config.sync_dir()).unwrap();
    let calendar = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.calendar_id == target.calendar_id)
        .unwrap();
    let account = config.google_registry.account(&target.account_id).unwrap();
    let mut master = google_event("remote-master", "Weekly");
    master["organizer"] = serde_json::json!({"self": true, "email": "user@example.com"});
    master["recurrence"] = serde_json::json!(["RRULE:FREQ=WEEKLY"]);
    let mut occurrence = google_event("remote-occurrence", "Weekly instance");
    occurrence["organizer"] = serde_json::json!({"self": true, "email": "user@example.com"});
    occurrence["recurringEventId"] = serde_json::json!("remote-master");
    occurrence["originalStartTime"] =
        serde_json::json!({"dateTime": "2026-08-20T10:00:00Z", "timeZone": "UTC"});
    let http = MockHttpClient::new(vec![
        HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [master], "nextSyncToken": "sync-1"}),
            etag: None,
        },
        HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [occurrence]}),
            etag: None,
        },
    ]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &http,
    )
    .unwrap();
    let occurrence_mapping = state::get_scoped_entry_by_remote_id(
        &conn,
        &destination,
        "remote-occurrence",
        "2026-08-20T10:00:00+00:00@UTC",
    )
    .unwrap()
    .unwrap();

    let master_mapping = state::get_scoped_entry_by_remote_id(
        &conn,
        &destination,
        "remote-master",
        MASTER_RECURRENCE_KEY,
    )
    .unwrap()
    .unwrap();
    let occurrence_event =
        jin_core::ops::events::get_event(&config.events_dir(), &occurrence_mapping.jin_id).unwrap();
    assert_eq!(
        occurrence_event.frontmatter.master_id.as_deref(),
        Some(master_mapping.jin_id.as_str())
    );

    jin_core::ops::api::refresh(tmp.path()).unwrap();
    let occurrence_detail =
        jin_core::ops::api::get_event_detail(tmp.path(), &occurrence_mapping.jin_id).unwrap();
    let master_before =
        jin_core::ops::events::get_event(&config.events_dir(), &master_mapping.jin_id).unwrap();
    let edited_master = jin_core::ops::event_mutation::EventMutationService::new(tmp.path())
        .unwrap()
        .edit(
            &occurrence_mapping.jin_id,
            &occurrence_detail.edit_token,
            jin_core::ops::events::EditEventPatch {
                title: "Weekly renamed".to_string(),
                start: master_before.frontmatter.start.clone(),
                end: master_before.frontmatter.end.clone(),
                start_value_type: master_before.frontmatter.start_value_type,
                end_value_type: master_before.frontmatter.end_value_type,
                is_all_day: master_before.frontmatter.is_all_day,
                start_tzid: master_before.frontmatter.start_tzid.clone(),
                end_tzid: master_before.frontmatter.end_tzid.clone(),
                floating: master_before.frontmatter.floating,
                description: master_before.frontmatter.description.clone(),
                location: master_before.frontmatter.location.clone(),
                recurrence: None,
                attendees: master_before.frontmatter.attendees.clone(),
                attendees_omitted: None,
                conference_data: master_before.frontmatter.conference_data.clone(),
                clear_conference_data: false,
                reminders: master_before.frontmatter.reminders.clone(),
            },
            target.clone(),
            Some(jin_core::ops::event_mutation::RecurrenceMutationScope::EntireSeries),
            "series-edit",
        )
        .unwrap();
    assert_eq!(edited_master.id(), master_mapping.jin_id);
    assert_eq!(
        edited_master.frontmatter.recurrence,
        vec!["RRULE:FREQ=WEEKLY"]
    );

    // A timed occurrence stores Google's offset+TZID identity, while the
    // materialized Jin event keeps `original_start` as a wall time. Cancelling
    // it must enqueue the exact instance mapping rather than failing the raw
    // naive-time lookup or falling back to the series master.
    let cancelled_occurrence = jin_core::ops::event_mutation::EventMutationService::new(tmp.path())
        .unwrap()
        .delete(
            &occurrence_mapping.jin_id,
            target.clone(),
            Some(jin_core::ops::event_mutation::RecurrenceMutationScope::ThisOccurrence),
            "occurrence-cancel",
        )
        .unwrap();
    assert_eq!(
        cancelled_occurrence.frontmatter.status,
        jin_core::model::event::EventStatus::Cancelled
    );
    let delete = state::get_route_outbox_operation(&conn, &destination, "occurrence-cancel")
        .unwrap()
        .unwrap();
    assert_eq!(delete.operation, OutboxOperationKind::Delete);
    assert_eq!(delete.recurrence_key, "2026-08-20T10:00:00+00:00@UTC");
    assert_eq!(delete.google_event_id.as_deref(), Some("remote-occurrence"));
    let delete_http = MockHttpClient::new(vec![HttpResponse {
        status: 204,
        body: serde_json::json!({}),
        etag: None,
    }]);
    assert_eq!(
        jin_core::google::multi_sync::drain_destination_event(
            tmp.path(),
            &conn,
            &target,
            account.auth_generation,
            calendar.route_generation,
            &tokens(),
            &delete_http,
            Some(&occurrence_mapping.jin_id),
        )
        .unwrap(),
        1
    );
    assert_eq!(
        delete_http.requested_deletes(),
        vec![jin_core::google::client::RecordedDelete {
            url: "https://www.googleapis.com/calendar/v3/calendars/primary/events/remote-occurrence?sendUpdates=none".to_string(),
            if_match_etag: Some("etag-remote-occurrence".to_string()),
        }]
    );

    let mut jin_event =
        jin_core::ops::events::get_event(&config.events_dir(), &master_mapping.jin_id).unwrap();
    jin_event.frontmatter.source = jin_core::model::event::EventSource::Jin;
    jin_event.frontmatter.authority = jin_core::model::event::EventSource::Jin;
    jin_core::store::fs::write_event(&config.events_dir(), &jin_event).unwrap();
    let changed = google_event("remote-master", "Remote changed");
    let http = MockHttpClient::new(vec![HttpResponse {
        status: 200,
        body: serde_json::json!({"items": [changed], "nextSyncToken": "sync-2"}),
        etag: None,
    }]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &http,
    )
    .unwrap();
    let preserved =
        jin_core::ops::events::get_event(&config.events_dir(), &master_mapping.jin_id).unwrap();
    assert_eq!(
        preserved.frontmatter.source,
        jin_core::model::event::EventSource::Jin
    );

    let http = MockHttpClient::new(vec![HttpResponse {
        status: 200,
        body: serde_json::json!({"items": [{"id": "remote-master", "status": "cancelled"}], "nextSyncToken": "sync-3"}),
        etag: None,
    }]);
    jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &http,
    )
    .unwrap();
    let unpublished =
        jin_core::ops::events::get_event(&config.events_dir(), &master_mapping.jin_id).unwrap();
    assert_eq!(
        unpublished.frontmatter.source,
        jin_core::model::event::EventSource::Jin
    );
    assert_ne!(
        unpublished.frontmatter.status,
        jin_core::model::event::EventStatus::Cancelled
    );
    assert!(state::get_scoped_entry_by_remote_id(
        &conn,
        &destination,
        "remote-master",
        MASTER_RECURRENCE_KEY,
    )
    .unwrap()
    .is_none());
}

#[test]
fn recurring_occurrence_snapshot_is_paginated_safe_and_hidden_master_is_addressable() {
    let (tmp, config, target) = configured_root();
    let destination =
        SyncDestination::google(target.account_id.as_str(), target.calendar_id.clone());
    let conn = state::open_sync_db(&config.sync_dir()).unwrap();
    let calendar = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.calendar_id == target.calendar_id)
        .unwrap();
    let account = config.google_registry.account(&target.account_id).unwrap();
    let mut master = google_event("remote-master", "Weekly master");
    master["recurrence"] = serde_json::json!(["RRULE:FREQ=WEEKLY"]);
    let occurrences = [
        google_occurrence("occ-keep", "Keep", "2026-08-20T10:00:00Z"),
        google_occurrence("occ-stale", "Stale", "2026-08-27T10:00:00Z"),
        google_occurrence("occ-jin", "Jin protected", "2026-09-03T10:00:00Z"),
        google_occurrence("occ-outbox", "Outbox protected", "2026-09-10T10:00:00Z"),
    ];
    let initial = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [master, &occurrences[0]], "nextPageToken": "base-page-2"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [], "nextSyncToken": "sync-1"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [&occurrences[0], &occurrences[1]], "nextPageToken": "occ-page-2"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [&occurrences[2], &occurrences[3]]}),
            etag: None,
        }),
    ]);
    let first = jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &initial,
    )
    .unwrap();
    assert_eq!(first.pulled, 5);
    assert_eq!(
        state::get_scoped_sync_token(&conn, &destination)
            .unwrap()
            .as_deref(),
        Some("sync-1")
    );
    let urls = initial.urls();
    assert!(urls[0].contains("singleEvents=false"));
    assert!(urls[1].contains("pageToken=base-page-2"));
    assert!(urls[2].contains("singleEvents=true"));
    assert!(urls[2].contains("timeMin="));
    assert!(urls[2].contains("timeMax="));
    assert!(urls[3].contains("pageToken=occ-page-2"));

    let master_entry = state::get_scoped_entry_by_remote_id(
        &conn,
        &destination,
        "remote-master",
        MASTER_RECURRENCE_KEY,
    )
    .unwrap()
    .unwrap();
    let entry = |remote: &str, original: &str| {
        let recurrence_key = format!(
            "{}@UTC",
            chrono::DateTime::parse_from_rfc3339(original)
                .unwrap()
                .to_rfc3339()
        );
        state::get_scoped_entry_by_remote_id(&conn, &destination, remote, &recurrence_key)
            .unwrap()
            .unwrap()
    };
    let keep = entry("occ-keep", "2026-08-20T10:00:00Z");
    let stale = entry("occ-stale", "2026-08-27T10:00:00Z");
    let jin_protected = entry("occ-jin", "2026-09-03T10:00:00Z");
    let outbox_protected = entry("occ-outbox", "2026-09-10T10:00:00Z");
    let keep_event = jin_core::ops::events::get_event(&config.events_dir(), &keep.jin_id).unwrap();
    assert_eq!(
        keep_event.frontmatter.master_id.as_deref(),
        Some(master_entry.jin_id.as_str())
    );

    jin_core::ops::api::refresh(tmp.path()).unwrap();
    let visible = jin_core::ops::api::list_events(tmp.path(), false).unwrap();
    assert_eq!(
        visible.len(),
        4,
        "the recurring master must not duplicate its instances"
    );
    assert!(visible.iter().all(|event| event.id != master_entry.jin_id));
    assert_eq!(
        jin_core::ops::api::get_event(tmp.path(), &master_entry.jin_id)
            .unwrap()
            .title,
        "Weekly master"
    );

    let failed_snapshot = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [], "nextPageToken": "incremental-page-2"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [], "nextSyncToken": "sync-after-failure"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [&occurrences[0]], "nextPageToken": "will-fail"}),
            etag: None,
        }),
        Err(jin_core::JinError::Offline(
            "snapshot interrupted".to_string(),
        )),
    ]);
    assert!(jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &failed_snapshot,
    )
    .is_err());
    let failed_urls = failed_snapshot.urls();
    assert!(failed_urls[0].contains("singleEvents=false"));
    assert!(failed_urls[0].contains("syncToken=sync-1"));
    assert!(failed_urls[1].contains("syncToken=sync-1"));
    assert!(failed_urls[1].contains("pageToken=incremental-page-2"));
    assert!(config
        .events_dir()
        .join(format!("{}.md", stale.jin_id))
        .exists());

    let mut jin_event =
        jin_core::ops::events::get_event(&config.events_dir(), &jin_protected.jin_id).unwrap();
    jin_event.frontmatter.source = jin_core::model::event::EventSource::Jin;
    jin_core::store::fs::write_event(&config.events_dir(), &jin_event).unwrap();
    state::enqueue_outbox(
        &conn,
        &OutboxOperation {
            operation_id: "protect-occurrence".to_string(),
            destination: destination.clone(),
            jin_id: outbox_protected.jin_id.clone(),
            recurrence_key: outbox_protected.recurrence_key.clone(),
            google_event_id: outbox_protected.google_event_id.clone(),
            operation: OutboxOperationKind::Patch,
            base_etag: outbox_protected.etag.clone(),
            canonical_revision: "sha256:test".to_string(),
            auth_generation: account.auth_generation,
            route_generation: calendar.route_generation,
            payload: None,
            state: "pending".to_string(),
            pause_reason: None,
            reviewed: false,
        },
    )
    .unwrap();

    let mut changed_keep = occurrences[0].clone();
    changed_keep["summary"] = serde_json::json!("Keep edited remotely");
    changed_keep["etag"] = serde_json::json!("etag-occ-keep-v2");
    let mut cancelled_stale = occurrences[1].clone();
    cancelled_stale["status"] = serde_json::json!("cancelled");
    let complete = RecordingHttp::new(vec![
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [], "nextSyncToken": "sync-2"}),
            etag: None,
        }),
        Ok(HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [changed_keep, cancelled_stale]}),
            etag: None,
        }),
    ]);
    let second = jin_core::google::multi_sync::pull_destination(
        tmp.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &complete,
    )
    .unwrap();
    assert_eq!(second.pulled, 1);
    let keep_after = entry("occ-keep", "2026-08-20T10:00:00Z");
    assert_eq!(keep_after.jin_id, keep.jin_id);
    let keep_event =
        jin_core::ops::events::get_event(&config.events_dir(), &keep_after.jin_id).unwrap();
    assert_eq!(keep_event.frontmatter.title, "Keep edited remotely");
    assert_eq!(
        keep_event.frontmatter.master_id.as_deref(),
        Some(master_entry.jin_id.as_str())
    );
    assert!(!config
        .events_dir()
        .join(format!("{}.md", stale.jin_id))
        .exists());
    assert!(config
        .events_dir()
        .join(format!("{}.md", jin_protected.jin_id))
        .exists());
    assert!(config
        .events_dir()
        .join(format!("{}.md", outbox_protected.jin_id))
        .exists());
}

#[test]
fn sync_orchestrator_reconnect_requires_outbox_review() {
    let tmp = TempDir::new().unwrap();
    let conn = state::open_sync_db(tmp.path()).unwrap();
    let route = SyncDestination::google("account", "calendar");
    state::enqueue_outbox(&conn, &operation(route.clone(), "review-op")).unwrap();
    state::quarantine_route(&conn, &route, "provider_permission_changed").unwrap();

    assert!(state::list_route_outbox(&conn, &route, "pending")
        .unwrap()
        .is_empty());
    assert_eq!(
        state::list_route_outbox(&conn, &route, "paused")
            .unwrap()
            .len(),
        1
    );
    state::review_outbox_operation(&conn, &route, "review-op", true, 3, 4).unwrap();
    let resumed = state::list_route_outbox(&conn, &route, "pending").unwrap();
    assert_eq!(resumed.len(), 1);
    assert_eq!(resumed[0].auth_generation, 3);
    assert_eq!(resumed[0].route_generation, 4);
    assert!(resumed[0].reviewed);
}

#[test]
fn expired_account_sync_reports_reconnect_instead_of_zero_success() {
    use jin_core::google::account::GoogleAccountState;
    let (tmp, mut config, target) = configured_root();
    config
        .google_registry
        .account_mut(&target.account_id)
        .unwrap()
        .state = GoogleAccountState::NeedsReauth;
    config.save().unwrap();
    let http = CountingHttp::new();
    let normal = jin_core::ops::sync::sync_with_http(tmp.path(), &config, &http).unwrap();
    let encrypted =
        jin_core::ops::sync::sync_with_http_and_passphrase(tmp.path(), &config, &http, "test")
            .unwrap();
    for result in [normal, encrypted] {
        assert_eq!(result.status, "error");
        assert_eq!(result.pulled + result.pushed, 0);
        assert!(result
            .errors
            .iter()
            .any(|error| error.contains("Personal") && error.contains("Reconnect")));
    }
    assert_eq!(http.calls.load(std::sync::atomic::Ordering::SeqCst), 0);
}

#[test]
fn portable_missing_local_token_pauses_one_account_with_one_reconnect_notice() {
    if std::env::var_os("JIN_PORTABLE_MISSING_TOKEN_CHILD").is_some() {
        return portable_missing_local_token_pauses_one_account_with_one_reconnect_notice_child();
    }
    let state_home = TempDir::new().unwrap();
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .arg("--exact")
        .arg("portable_missing_local_token_pauses_one_account_with_one_reconnect_notice")
        .arg("--nocapture")
        .env("JIN_PORTABLE_MISSING_TOKEN_CHILD", "1")
        .env("JIN_STATE_DIR", state_home.path())
        .status()
        .unwrap();
    assert!(status.success());
}

fn portable_missing_local_token_pauses_one_account_with_one_reconnect_notice_child() {
    use jin_core::google::account::GoogleAccountState;

    assert!(std::env::var_os("JIN_STATE_DIR").is_some());
    let root = tempfile::tempdir().unwrap();
    jin_core::ops::init_portable_workspace(root.path()).unwrap();
    let (mut config, target) = configure_portable_google(root.path(), "Personal", "person-1");
    config
        .google_registry
        .reconcile_calendars(
            &target.account_id,
            vec![
                DiscoveredCalendar {
                    calendar_id: "primary".to_string(),
                    name: "Portable primary".to_string(),
                    primary: true,
                    access_role: GoogleAccessRole::Owner,
                    allowed_conference_solution_types: vec![],
                },
                DiscoveredCalendar {
                    calendar_id: "family".to_string(),
                    name: "Family".to_string(),
                    primary: false,
                    access_role: GoogleAccessRole::Writer,
                    allowed_conference_solution_types: vec![],
                },
            ],
        )
        .unwrap();
    config.save().unwrap();

    // No token is written for this device. The explicit encrypted-file backend
    // keeps the regression deterministic and never reaches a real Keychain.
    let http = CountingHttp::new();
    let summary =
        jin_core::ops::sync::sync_with_http_and_passphrase(root.path(), &config, &http, "test")
            .unwrap();

    assert_eq!(summary.status, "error");
    assert_eq!(summary.errors.len(), 1);
    assert!(summary.errors[0].contains("Personal"));
    assert!(summary.errors[0].contains("needs authorization on this device"));
    assert_eq!(http.calls.load(std::sync::atomic::Ordering::SeqCst), 0);

    let current = jin_core::Config::load(root.path()).unwrap();
    assert_eq!(
        current
            .google_registry
            .account(&target.account_id)
            .unwrap()
            .state,
        GoogleAccountState::NeedsReauth
    );
}

#[test]
fn portable_missing_keyring_token_pauses_one_account_with_one_reconnect_notice() {
    if std::env::var_os("JIN_PORTABLE_MISSING_KEYRING_TOKEN_CHILD").is_some() {
        return portable_missing_keyring_token_pauses_one_account_with_one_reconnect_notice_child();
    }
    let state_home = TempDir::new().unwrap();
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .arg("--exact")
        .arg("portable_missing_keyring_token_pauses_one_account_with_one_reconnect_notice")
        .arg("--nocapture")
        .env("JIN_PORTABLE_MISSING_KEYRING_TOKEN_CHILD", "1")
        .env("JIN_STATE_DIR", state_home.path())
        .status()
        .unwrap();
    assert!(status.success());
}

fn portable_missing_keyring_token_pauses_one_account_with_one_reconnect_notice_child() {
    use jin_core::google::account::GoogleAccountState;

    assert!(std::env::var_os("JIN_STATE_DIR").is_some());
    keyring::set_default_credential_builder(keyring::mock::default_credential_builder());

    let root = tempfile::tempdir().unwrap();
    jin_core::ops::init_portable_workspace(root.path()).unwrap();
    let (mut config, target) = configure_portable_google(root.path(), "Personal", "person-1");
    config.token_backend = "keyring".to_string();
    config
        .google_registry
        .reconcile_calendars(
            &target.account_id,
            vec![
                DiscoveredCalendar {
                    calendar_id: "primary".to_string(),
                    name: "Portable primary".to_string(),
                    primary: true,
                    access_role: GoogleAccessRole::Owner,
                    allowed_conference_solution_types: vec![],
                },
                DiscoveredCalendar {
                    calendar_id: "family".to_string(),
                    name: "Family".to_string(),
                    primary: false,
                    access_role: GoogleAccessRole::Writer,
                    allowed_conference_solution_types: vec![],
                },
            ],
        )
        .unwrap();
    config.save().unwrap();

    let http = CountingHttp::new();
    let summary = jin_core::ops::sync::sync_with_http(root.path(), &config, &http).unwrap();

    assert_eq!(summary.status, "error");
    assert_eq!(summary.errors.len(), 1);
    assert!(summary.errors[0].contains("Personal"));
    assert!(summary.errors[0].contains("needs authorization on this device"));
    assert_eq!(http.calls.load(std::sync::atomic::Ordering::SeqCst), 0);

    let current = jin_core::Config::load(root.path()).unwrap();
    assert_eq!(
        current
            .google_registry
            .account(&target.account_id)
            .unwrap()
            .state,
        GoogleAccountState::NeedsReauth
    );
}

#[test]
fn token_refresh_distinguishes_offline_from_expired_authorization() {
    use jin_core::google::account::GoogleAccountState;
    for revoked in [false, true] {
        let (tmp, mut config, target) = configured_root();
        config.google.oauth_mode = Some(jin_core::google::config::GoogleOAuthMode::Sovereign);
        config.google.client_id = Some("client".into());
        config.google.client_secret = Some("test-secret".into());
        config.save().unwrap();
        let mut expired = tokens();
        expired.expires_at = 0;
        jin_core::google::secrets::save_tokens_for_account_with_passphrase(
            tmp.path(),
            &config,
            &target.account_id,
            &expired,
            "test",
        )
        .unwrap();
        let response = if revoked {
            Ok(HttpResponse {
                status: 400,
                body: serde_json::json!({"error": "invalid_grant"}),
                etag: None,
            })
        } else {
            Err(jin_core::JinError::Offline("network unavailable".into()))
        };
        let http = RecordingHttp::new(vec![response]);
        let summary =
            jin_core::ops::sync::sync_with_http_and_passphrase(tmp.path(), &config, &http, "test")
                .unwrap();
        assert_eq!(summary.status, "error");
        let current = jin_core::Config::load(tmp.path()).unwrap();
        let account = current.google_registry.account(&target.account_id).unwrap();
        assert_eq!(
            account.state,
            if revoked {
                GoogleAccountState::NeedsReauth
            } else {
                GoogleAccountState::Connected
            }
        );
        assert_eq!(http.urls().len(), 1);
    }
}

#[test]
fn changed_oauth_client_quarantines_unexpired_token_before_any_http_request() {
    use jin_core::google::account::GoogleAccountState;

    let (tmp, mut config, target) = configured_root();
    config.google.oauth_mode = Some(jin_core::google::config::GoogleOAuthMode::Sovereign);
    config.google.client_id = Some("client".into());
    config.google.client_secret = Some("test-secret".into());
    config.save().unwrap();
    jin_core::google::secrets::save_tokens_for_account_with_passphrase(
        tmp.path(),
        &config,
        &target.account_id,
        &tokens(),
        "test",
    )
    .unwrap();

    config.google.client_id = Some("replacement-client".into());
    config.save().unwrap();
    let http = RecordingHttp::new(vec![]);
    let summary =
        jin_core::ops::sync::sync_with_http_and_passphrase(tmp.path(), &config, &http, "test")
            .unwrap();

    assert_eq!(summary.status, "error");
    assert!(
        http.urls().is_empty(),
        "old-client token must never reach Google"
    );
    let current = jin_core::Config::load(tmp.path()).unwrap();
    assert_eq!(
        current
            .google_registry
            .account(&target.account_id)
            .unwrap()
            .state,
        GoogleAccountState::NeedsReauth
    );
}
fn configure_portable_google(
    root: &std::path::Path,
    alias: &str,
    subject: &str,
) -> (jin_core::Config, EventSyncTarget) {
    let mut config = jin_core::Config::load(root).unwrap();
    config.token_backend = "file".to_string();
    let account_id = config.google_registry.add_pending_account(alias).unwrap();
    config
        .google_registry
        .account_mut(&account_id)
        .unwrap()
        .bind_subject(
            GOOGLE_ISSUER,
            subject,
            Some("portable@example.com".to_string()),
        )
        .unwrap();
    config
        .google_registry
        .reconcile_calendars(
            &account_id,
            vec![DiscoveredCalendar {
                calendar_id: "primary".to_string(),
                name: "Portable primary".to_string(),
                primary: true,
                access_role: GoogleAccessRole::Owner,
                allowed_conference_solution_types: vec![],
            }],
        )
        .unwrap();
    config.google_sync_schema_version = Some(jin_core::config::GOOGLE_SYNC_SCHEMA_VERSION);
    config.write_google_v2_guard().unwrap();
    config.save().unwrap();
    let target = EventSyncTarget::new(account_id, "primary").unwrap();
    (config, target)
}

#[test]
fn normal_portable_startup_backfills_legacy_route_with_subject_and_remote_resource() {
    if std::env::var_os("JIN_PORTABLE_BACKFILL_CHILD").is_some() {
        return normal_portable_startup_backfills_legacy_route_with_subject_and_remote_resource_child();
    }
    let state_home = TempDir::new().unwrap();
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .arg("--exact")
        .arg("normal_portable_startup_backfills_legacy_route_with_subject_and_remote_resource")
        .arg("--nocapture")
        .env("JIN_PORTABLE_BACKFILL_CHILD", "1")
        .env("JIN_STATE_DIR", state_home.path())
        .status()
        .unwrap();
    assert!(status.success());
}

fn normal_portable_startup_backfills_legacy_route_with_subject_and_remote_resource_child() {
    let vault = TempDir::new().unwrap();
    jin_core::ops::init_portable_workspace(vault.path()).unwrap();
    let (config, target) =
        configure_portable_google(vault.path(), "Original Mac", "stable-google-subject");
    let account = config.google_registry.account(&target.account_id).unwrap();
    let calendar = config
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.account_id == target.account_id)
        .unwrap();
    let conn = state::open_sync_db(&config.sync_dir()).unwrap();

    let remote_id = "old-provider-native.resource-7";
    let mut remote = google_event(remote_id, "Existing synchronized event");
    remote["iCalUID"] = serde_json::json!("existing-event@example.com");
    let http = MockHttpClient::new(vec![HttpResponse {
        status: 200,
        body: serde_json::json!({"items": [remote], "nextSyncToken": "local-cursor"}),
        etag: None,
    }]);
    jin_core::google::multi_sync::pull_destination(
        vault.path(),
        &conn,
        &target,
        account.auth_generation,
        calendar.route_generation,
        &tokens(),
        &http,
    )
    .unwrap();
    let destination =
        SyncDestination::google(target.account_id.as_str(), target.calendar_id.clone());
    let mapping =
        state::get_scoped_entry_by_remote_id(&conn, &destination, remote_id, MASTER_RECURRENCE_KEY)
            .unwrap()
            .unwrap();
    let legacy_jin_id = mapping.jin_id;

    let route_path = vault
        .path()
        .join("events")
        .join(format!("{legacy_jin_id}.route.json"));
    std::fs::write(
        &route_path,
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "provider": "google",
            "account_id": target.account_id.as_str(),
            "calendar_id": "primary"
        }))
        .unwrap(),
    )
    .unwrap();

    jin_core::ops::init(vault.path()).unwrap();

    let upgraded =
        jin_core::google::route_ownership::read(&vault.path().join("events"), &legacy_jin_id)
            .unwrap()
            .unwrap();
    assert_eq!(upgraded.schema_version, 2);
    assert_eq!(upgraded.provider_issuer.as_deref(), Some(GOOGLE_ISSUER));
    assert_eq!(
        upgraded.provider_subject.as_deref(),
        Some("stable-google-subject")
    );
    assert_eq!(upgraded.google_event_id.as_deref(), Some(remote_id));
    assert_eq!(upgraded.recurrence_key, MASTER_RECURRENCE_KEY);

    let raw: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&route_path).unwrap()).unwrap();
    assert_eq!(raw.get("account_id"), None);
    assert_eq!(raw.get("etag"), None);
    assert_eq!(raw.get("sync_token"), None);
    let serialized = serde_json::to_string(&raw).unwrap();
    assert!(!serialized.contains(target.account_id.as_str()));
    assert!(!serialized.contains("access_token"));
    assert!(!serialized.contains("refresh_token"));
}

#[test]
fn portable_vault_two_devices_rebind_same_google_resource_and_patch_it() {
    if std::env::var_os("JIN_PORTABLE_TWO_DEVICE_CHILD").is_some() {
        return portable_vault_two_devices_rebind_same_google_resource_and_patch_it_child();
    }
    let state_home = TempDir::new().unwrap();
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .arg("--exact")
        .arg("portable_vault_two_devices_rebind_same_google_resource_and_patch_it")
        .arg("--nocapture")
        .env("JIN_PORTABLE_TWO_DEVICE_CHILD", "1")
        .env("JIN_STATE_DIR", state_home.path())
        .status()
        .unwrap();
    assert!(status.success());
}

fn portable_vault_two_devices_rebind_same_google_resource_and_patch_it_child() {
    use chrono::NaiveDateTime;
    use jin_core::model::event::{TemporalValue, ValueType};
    use jin_core::ops::events::EditEventPatch;
    assert!(std::env::var_os("JIN_STATE_DIR").is_some());
    let device_a = TempDir::new().unwrap();
    let device_b = TempDir::new().unwrap();

    jin_core::ops::init_portable_workspace(device_a.path()).unwrap();
    let (config_a, target_a) =
        configure_portable_google(device_a.path(), "Mac mini", "shared-google-subject");
    let account_a = config_a
        .google_registry
        .account(&target_a.account_id)
        .unwrap();
    let calendar_a = config_a
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.account_id == target_a.account_id)
        .unwrap();
    let conn_a = state::open_sync_db(&config_a.sync_dir()).unwrap();

    let remote_id = "provider_native-A.42";
    let mut imported = google_event(remote_id, "Imported on A");
    imported["iCalUID"] = serde_json::json!("stable-shared-uid@example.com");
    imported["organizer"] = serde_json::json!({"self": true, "email": "portable@example.com"});
    let pull_a = MockHttpClient::new(vec![HttpResponse {
        status: 200,
        body: serde_json::json!({"items": [imported.clone()], "nextSyncToken": "a-next"}),
        etag: None,
    }]);
    jin_core::google::multi_sync::pull_destination(
        device_a.path(),
        &conn_a,
        &target_a,
        account_a.auth_generation,
        calendar_a.route_generation,
        &tokens(),
        &pull_a,
    )
    .unwrap();
    let destination_a =
        SyncDestination::google(target_a.account_id.as_str(), target_a.calendar_id.clone());
    let mapping_a = state::get_scoped_entry_by_remote_id(
        &conn_a,
        &destination_a,
        remote_id,
        MASTER_RECURRENCE_KEY,
    )
    .unwrap()
    .unwrap();

    let mut newer = imported.clone();
    newer["summary"] = serde_json::json!("Clean newer remote title");
    newer["etag"] = serde_json::json!("etag-clean-newer");
    jin_core::google::multi_sync::pull_destination(
        device_a.path(),
        &conn_a,
        &target_a,
        account_a.auth_generation,
        calendar_a.route_generation,
        &tokens(),
        &MockHttpClient::new(vec![HttpResponse {
            status: 200,
            body: serde_json::json!({"items": [newer], "nextSyncToken": "a-newer"}),
            etag: None,
        }]),
    )
    .unwrap();
    assert_eq!(
        jin_core::store::fs::read_event(
            &device_a
                .path()
                .join("events")
                .join(format!("{}.md", mapping_a.jin_id))
        )
        .unwrap()
        .frontmatter
        .title,
        "Clean newer remote title"
    );
    let a_path = device_a
        .path()
        .join("events")
        .join(format!("{}.md", mapping_a.jin_id));
    let mut dirty_a = jin_core::store::fs::read_event(&a_path).unwrap();
    dirty_a.frontmatter.title = "Dirty edit from A".to_string();
    jin_core::store::fs::write_event(&device_a.path().join("events"), &dirty_a).unwrap();

    // Simulate a synchronized-folder client: the portable marker and canonical
    // event files arrive on B, while B's runtime DB/config remain independent.
    std::fs::create_dir_all(device_b.path().join(".jin")).unwrap();
    std::fs::copy(
        jin_core::Config::portable_workspace_path(device_a.path()),
        jin_core::Config::portable_workspace_path(device_b.path()),
    )
    .unwrap();
    jin_core::ops::init_existing(device_b.path()).unwrap();
    for suffix in ["md", "route.json"] {
        std::fs::copy(
            device_a
                .path()
                .join("events")
                .join(format!("{}.{}", mapping_a.jin_id, suffix)),
            device_b
                .path()
                .join("events")
                .join(format!("{}.{}", mapping_a.jin_id, suffix)),
        )
        .unwrap();
    }

    let (config_b, target_b) =
        configure_portable_google(device_b.path(), "MacBook Air", "shared-google-subject");
    assert_ne!(target_a.account_id, target_b.account_id);
    assert_ne!(config_a.jin_dir(), config_b.jin_dir());
    let account_b = config_b
        .google_registry
        .account(&target_b.account_id)
        .unwrap();
    let calendar_b = config_b
        .google_registry
        .calendars
        .iter()
        .find(|calendar| calendar.account_id == target_b.account_id)
        .unwrap();
    let conn_b = state::open_sync_db(&config_b.sync_dir()).unwrap();
    let pull_b = MockHttpClient::new(vec![HttpResponse {
        status: 200,
        body: serde_json::json!({"items": [imported], "nextSyncToken": "b-next"}),
        etag: None,
    }]);
    jin_core::google::multi_sync::pull_destination(
        device_b.path(),
        &conn_b,
        &target_b,
        account_b.auth_generation,
        calendar_b.route_generation,
        &tokens(),
        &pull_b,
    )
    .unwrap();

    let destination_b =
        SyncDestination::google(target_b.account_id.as_str(), target_b.calendar_id.clone());
    let mapping_b = state::get_scoped_entry_by_remote_id(
        &conn_b,
        &destination_b,
        remote_id,
        MASTER_RECURRENCE_KEY,
    )
    .unwrap()
    .unwrap();
    assert_eq!(mapping_b.jin_id, mapping_a.jin_id);
    assert_eq!(mapping_b.google_event_id.as_deref(), Some(remote_id));
    assert_eq!(mapping_b.etag.as_deref(), Some("etag-provider_native-A.42"));
    assert_eq!(
        jin_core::store::fs::read_event(
            &device_b
                .path()
                .join("events")
                .join(format!("{}.md", mapping_b.jin_id))
        )
        .unwrap()
        .frontmatter
        .title,
        "Dirty edit from A"
    );
    assert!(state::list_route_outbox(&conn_b, &destination_b, "pending")
        .unwrap()
        .is_empty());
    let mut foreign = jin_core::google::account::GoogleRegistry::default();
    let foreign_id = foreign.add_pending_account("Other Google user").unwrap();
    foreign
        .account_mut(&foreign_id)
        .unwrap()
        .bind_subject(
            GOOGLE_ISSUER,
            "different-google-subject",
            Some("other@example.com".to_string()),
        )
        .unwrap();
    foreign
        .reconcile_calendars(
            &foreign_id,
            vec![DiscoveredCalendar {
                calendar_id: "primary".to_string(),
                name: "Shared-looking calendar".to_string(),
                primary: true,
                access_role: GoogleAccessRole::Owner,
                allowed_conference_solution_types: vec![],
            }],
        )
        .unwrap();
    assert!(jin_core::google::route_ownership::resolve_local(
        &device_b.path().join("events"),
        &mapping_b.jin_id,
        &foreign,
        true,
    )
    .is_err());
    assert_eq!(
        std::fs::read_dir(device_b.path().join("events"))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.path().extension().and_then(|ext| ext.to_str()) == Some("md"))
            .count(),
        1
    );

    jin_core::ops::api::refresh(device_b.path()).unwrap();
    let detail = jin_core::ops::api::get_event_detail(device_b.path(), &mapping_b.jin_id).unwrap();
    let start = NaiveDateTime::parse_from_str("2026-08-20T10:00:00", "%Y-%m-%dT%H:%M:%S").unwrap();
    jin_core::ops::event_mutation::EventMutationService::new(device_b.path())
        .unwrap()
        .edit_local(
            &mapping_b.jin_id,
            &detail.edit_token,
            EditEventPatch {
                title: "Edited on B".to_string(),
                start: TemporalValue::DateTime(start),
                end: TemporalValue::DateTime(start + chrono::Duration::hours(1)),
                start_value_type: ValueType::DateTime,
                end_value_type: ValueType::DateTime,
                is_all_day: false,
                start_tzid: Some("UTC".to_string()),
                end_tzid: Some("UTC".to_string()),
                floating: false,
                description: None,
                location: None,
                recurrence: None,
                attendees: None,
                attendees_omitted: None,
                conference_data: None,
                clear_conference_data: false,
                reminders: None,
            },
            "edit-from-device-b",
        )
        .unwrap();

    let mut patched = google_event(remote_id, "Edited on B");
    patched["etag"] = serde_json::json!("etag-after-b");
    let patch_http = MockHttpClient::new(vec![HttpResponse {
        status: 200,
        body: patched,
        etag: None,
    }]);
    let pushed = jin_core::google::multi_sync::drain_destination_event(
        device_b.path(),
        &conn_b,
        &target_b,
        account_b.auth_generation,
        calendar_b.route_generation,
        &tokens(),
        &patch_http,
        Some(&mapping_b.jin_id),
    )
    .unwrap();
    assert_eq!(pushed, 1);
    let patches = patch_http.requested_patches();
    assert_eq!(patches.len(), 1);
    assert!(patches[0].url.contains(remote_id), "{}", patches[0].url);
    assert_eq!(
        patches[0].if_match_etag.as_deref(),
        Some("etag-provider_native-A.42")
    );
    assert_eq!(
        patches[0]
            .body
            .get("summary")
            .and_then(|value| value.as_str()),
        Some("Edited on B")
    );
}
