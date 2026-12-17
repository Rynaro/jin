//! Regression for the two repair refusals observed together after a local
//! projection refresh.  The fixture is deliberately physical SQLite damage,
//! never a mocked health report.

use super::*;
use crate::notification_center::{
    CalendarInvitationPayload, InvitationRecurrenceIdentity, NotificationCapabilities,
    NotificationPayload,
};
use rusqlite::Connection;
use serde_json::json;

struct IncidentFixture {
    root: tempfile::TempDir,
    _state: tempfile::TempDir,
    _state_env: crate::test_support::EnvGuard,
    config: Config,
}

fn fixture() -> IncidentFixture {
    let root = tempfile::tempdir().expect("temporary workspace");
    let state = tempfile::tempdir().expect("temporary state");
    let state_env = crate::test_support::EnvGuard::set(
        "JIN_STATE_DIR",
        state.path().to_str().expect("UTF-8 temporary state path"),
        &crate::test_support::STATE_DIR_ENV_LOCK,
    );
    // This is deliberately the user's legacy workspace layout: canonical
    // content beside a `.jin` runtime directory, not a portable workspace.
    let config = crate::ops::init(root.path()).expect("legacy workspace");
    crate::ops::notes::create_note(
        &config.notes_dir(),
        crate::ops::notes::CreateNoteParams {
            title: "Canonical sentinel".into(),
            body: "This canonical note must survive notification recovery byte-for-byte.".into(),
            tags: vec!["recovery-regression".into()],
            folder: String::new(),
        },
    )
    .expect("canonical note sentinel");
    std::fs::write(
        config.sync_dir().join("audit.jsonl"),
        b"{\"fixture\":\"sync-audit-sentinel\"}\n",
    )
    .expect("sync audit sentinel");
    // Fixture-only opaque bytes: these resemble device-local encrypted
    // credentials without ever containing a credential or being parsed.
    std::fs::write(
        config.sync_dir().join("tokens.enc"),
        b"fixture-only-nonempty-encrypted-token-sentinel",
    )
    .expect("credential sentinel");
    IncidentFixture {
        root,
        _state: state,
        _state_env: state_env,
        config,
    }
}

fn page_snapshot(connection: &Connection, name: &str, path: &Path) -> (usize, Vec<u8>) {
    let root_page: u32 = connection
        .query_row(
            "SELECT rootpage FROM sqlite_schema WHERE name=?1",
            [name],
            |row| row.get(0),
        )
        .expect("index root page");
    let bytes = fs::read(path).expect("database bytes");
    let page_size = u16::from_be_bytes([bytes[16], bytes[17]]) as usize;
    let offset = (root_page as usize - 1) * page_size;
    (offset, bytes[offset..offset + page_size].to_vec())
}

fn restore_page(path: &Path, page: (usize, Vec<u8>)) {
    let (offset, contents) = page;
    let mut bytes = fs::read(path).expect("database bytes");
    bytes[offset..offset + contents.len()].copy_from_slice(&contents);
    fs::write(path, bytes).expect("restore damaged index page");
}

fn all_table_digests(connection: &Connection) -> Vec<(String, TableDigest)> {
    let mut statement = connection
        .prepare(
            "SELECT name FROM sqlite_schema \
             WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .expect("list sync tables");
    let names = statement
        .query_map([], |row| row.get::<_, String>(0))
        .expect("query sync tables")
        .collect::<rusqlite::Result<Vec<_>>>()
        .expect("read sync tables");
    names
        .into_iter()
        .map(|table| {
            let digest = table_digest(connection, &table).expect("table digest");
            (table, digest)
        })
        .collect()
}

fn current_payload() -> String {
    serde_json::to_string(&NotificationPayload::CalendarInvitation(Box::new(
        CalendarInvitationPayload {
            schema_version: crate::notification_center::NOTIFICATION_PAYLOAD_SCHEMA_VERSION,
            account_id: "account".into(),
            account_alias: "account".into(),
            calendar_id: "calendar".into(),
            calendar_name: "calendar".into(),
            canonical_event_id: "jin-event".into(),
            google_event_id: "provider-event".into(),
            recurrence: InvitationRecurrenceIdentity::SeriesMaster {
                master_google_event_id: "provider-event".into(),
            },
            title: "Synthetic invitation".into(),
            organizer_name: None,
            organizer_email: None,
            start: "2026-01-01T01:00:00Z".into(),
            end: "2026-01-01T02:00:00Z".into(),
            start_utc: None,
            end_utc: None,
            all_day: false,
            timezone: Some("UTC".into()),
            location: None,
            self_email: "self@example.test".into(),
            provider_response_status: "needsAction".into(),
            etag: "new-etag".into(),
            provider_subject: "subject".into(),
            auth_generation: 7,
            route_generation: 9,
            capabilities: NotificationCapabilities {
                can_respond: true,
                ..NotificationCapabilities::default()
            },
        },
    )))
    .expect("serialize production invitation payload")
}

fn create_incident(fixture: &IncidentFixture) -> PathBuf {
    let path = fixture.config.notification_center_path();
    let connection = Connection::open(&path).expect("notification database");
    connection
        .execute_batch("PRAGMA journal_mode=DELETE;")
        .expect("delete journal mode");
    connection
        .execute_batch(crate::notification_center::SCHEMA)
        .expect("notification schema");
    let visible_empty = page_snapshot(&connection, "idx_notification_items_visible", &path);
    let source_empty = page_snapshot(
        &connection,
        "sqlite_autoindex_notification_source_errors_1",
        &path,
    );

    connection
        .execute(
            "INSERT INTO notification_items(id,source_kind,source_key,source_revision,kind_payload_json,status,native_state,created_at,updated_at,last_seen_at) \
             VALUES('item','calendar_invitation','invitation-source','new-etag',?1,'action_pending','not_requested','2026-01-01T00:00:00Z','2026-01-02T00:00:00Z','2026-01-02T00:00:00Z')",
            [current_payload()],
        )
        .expect("pending invitation item");
    connection
        .execute(
            "INSERT INTO notification_items(id,source_kind,source_key,source_revision,kind_payload_json,status,native_state,created_at,updated_at,last_seen_at) \
             VALUES('acted-item','calendar_invitation','other-source','other-etag','{}','acted','not_requested','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .expect("unrelated acted item");
    for index in 0..7 {
        let code = if index < 5 {
            "organizer_owned"
        } else {
            "mapping_missing"
        };
        connection
            .execute(
                "INSERT INTO notification_source_errors VALUES('calendar_invitation',?1,?2,?3,'2026-01-01T00:00:00Z')",
                (format!("diagnostic-{index}"), code, format!("same message {index}")),
            )
            .expect("older equivalent diagnostic");
    }
    drop(connection);

    // Revert index leaves after data has been written.  The following insertions
    // make the duplicate values visible to table scans while retaining genuine
    // missing-index corruption for the repair path.
    restore_page(&path, visible_empty);
    restore_page(&path, source_empty);

    let connection = Connection::open(&path).expect("damaged notification database");
    for index in 0..7 {
        let code = if index < 5 {
            "organizer_owned"
        } else {
            "mapping_missing"
        };
        connection
            .execute(
                "INSERT INTO notification_source_errors VALUES('calendar_invitation',?1,?2,?3,'2026-01-02T00:00:00Z')",
                (format!("diagnostic-{index}"), code, format!("same message {index}")),
            )
            .expect("newer equivalent diagnostic");
    }
    connection
        .execute(
            "INSERT INTO notification_action_attempts(operation_id,item_id,requested_action,recurrence_scope,state,intent_hash,source_revision,provider,account_id,calendar_id,canonical_event_id,google_event_id,recurrence_key,self_email,provider_subject,auth_generation,route_generation,base_etag,created_at,updated_at) \
             VALUES('operation','item','allow','entire_series','queued','intent','old-etag','google','account','calendar','jin-event','provider-event','master','self@example.test','subject',7,9,'old-etag','2026-01-01T01:00:00Z','2026-01-01T01:00:00Z')",
            [],
        )
        .expect("queued action attempt");
    drop(connection);

    let sync = crate::sync::state::open_sync_db(&fixture.config.sync_dir()).expect("sync state");
    sync.execute(
        "INSERT INTO calendar_sync_v2(provider,account_id,calendar_id,sync_token,auth_generation,route_generation)
         VALUES('google','account','calendar','cursor-sentinel',7,9)",
        [],
    )
    .expect("sync route sentinel");
    sync.execute(
        "INSERT INTO event_sync_map_v2(provider,account_id,calendar_id,jin_id,recurrence_key,google_event_id,ical_uid,etag,google_updated,last_synced_at)
         VALUES('google','account','calendar','jin-event','master','provider-event','ical-sentinel','old-etag','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
        [],
    )
    .expect("sync mapping sentinel");
    sync.execute(
        "INSERT INTO sync_outbox_v2(operation_id,provider,account_id,calendar_id,jin_id,recurrence_key,google_event_id,operation,base_etag,canonical_revision,auth_generation,route_generation,payload_json,state,created_at,updated_at) \
         VALUES('operation','google','account','calendar','jin-event','master','provider-event','respond_invitation','old-etag','canonical-revision',7,9,?1,'pending','2026-01-01T01:00:00Z','2026-01-01T01:00:00Z')",
        [json!({
            "schemaVersion": 1,
            "responseStatus": "accepted",
            "selfEmail": "self@example.test",
            "providerSubject": "subject"
        })
        .to_string()],
    )
    .expect("pending response outbox");
    drop(sync);
    path
}

#[test]
fn confirmed_repair_has_no_provider_or_scheduler_call_boundary() {
    // The repair entry point takes only a workspace and confirmation token.
    // Keep that direct, module-local closure free of provider and scheduler
    // entry points; state assertions in the incident fixture cover its data
    // boundary as well.
    let source = include_str!("../notification_repair.rs");
    let production = source
        .rsplit_once("#[cfg(test)]\nmod tests")
        .map(|(production, _)| production)
        .expect("production/test module boundary");
    for forbidden in [
        "crate::google::",
        "google::client",
        "ReqwestClient",
        "run_sync(",
        "drain_destination",
        "drain_invitation_response",
        "scheduler::",
    ] {
        assert!(
            !production.contains(forbidden),
            "repair must not call external-effect boundary {forbidden}"
        );
    }
}

#[test]
fn repairs_combined_refusal_incident_without_changing_queued_response() {
    let fixture = fixture();
    let path = create_incident(&fixture);
    let report =
        crate::ops::database_health::inspect_deep(fixture.root.path()).expect("full health check");
    let notification = report
        .stores
        .iter()
        .find(|store| store.id == super::super::DatabaseStoreId::NotificationCenter)
        .expect("Notification Center report");
    assert_eq!(
        notification.check.state,
        super::super::DatabaseCheckState::Attention
    );
    // The seven duplicate diagnostics are accompanied by two deliberately
    // stale visible-item index entries: nine missing entries and two wrong
    // counts, all repaired in the same physical database.
    assert_eq!(notification.check.integrity_issue_count, Some(11));
    assert_eq!(notification.check.foreign_key_issue_count, Some(0));
    assert!(notification.repair.can_prepare_repair);
    assert_eq!(notification.repair.queued_response_count, 1);

    let before = read_connection(&path).expect("read damaged notification database");
    let immutable_before: Vec<_> = TARGET_TABLES
        .iter()
        .filter(|table| **table != "notification_source_errors")
        .map(|table| {
            (
                (*table).to_owned(),
                table_digest(&before, table).expect("table digest"),
            )
        })
        .collect();
    let source_before = table_digest(&before, "notification_source_errors").expect("source digest");
    let physical_findings = integrity_findings(&before).expect("physical corruption findings");
    assert_eq!(physical_findings.len(), 11);
    assert_eq!(
        physical_findings
            .iter()
            .filter(|finding| finding.contains("missing from index"))
            .count(),
        9
    );
    assert_eq!(
        physical_findings
            .iter()
            .filter(|finding| finding.contains("wrong # of entries in index"))
            .count(),
        2
    );
    drop(before);
    let sync_path = fixture.config.sync_dir().join("sync-state.sqlite");
    let sync_before = table_digest(
        &read_connection(&sync_path).expect("read sync"),
        "sync_outbox_v2",
    )
    .expect("sync digest");
    let sync_tables_before = {
        let sync = read_connection(&sync_path).expect("read sync");
        all_table_digests(&sync)
    };
    let sync_bytes_before = std::fs::read(&sync_path).expect("complete sync file");
    let canonical_before = crate::ops::export::canonical_inventory(fixture.root.path())
        .expect("canonical inventory")
        .0;
    let audit_before =
        std::fs::read(fixture.config.sync_dir().join("audit.jsonl")).expect("sync audit sentinel");
    let credentials_before =
        std::fs::read(fixture.config.sync_dir().join("tokens.enc")).expect("credential sentinel");

    let plan = prepare_notification_repair(fixture.root.path()).expect("repair preparation");
    let token = plan.confirmation_id.expect("confirmation token");
    let result = repair_notification_center(fixture.root.path(), &token).expect("repair incident");
    assert!(result.repaired);
    assert_eq!(result.duplicate_diagnostics_removed, 7);
    assert_eq!(result.queued_responses_preserved, 1);
    assert!(result.recurrence_receipt_recorded);
    assert!(receipt_path(fixture.root.path())
        .expect("receipt path")
        .is_file());
    let backup = result.backup_path.expect("private backup");
    assert!(backup.is_file());
    let backup_connection = read_connection(&backup).expect("backup");
    assert_eq!(
        table_digest(&backup_connection, "notification_source_errors")
            .expect("backup source digest"),
        source_before
    );
    assert!(!integrity_findings(&backup_connection)
        .expect("backup integrity")
        .is_empty());

    let after = read_connection(&path).expect("read repaired notification database");
    assert!(integrity_findings(&after).expect("integrity").is_empty());
    assert_eq!(
        pragma_count(&after, "PRAGMA foreign_key_check").expect("foreign keys"),
        0
    );
    for (table, before_digest) in immutable_before {
        assert_eq!(
            table_digest(&after, &table).expect("after digest"),
            before_digest,
            "{table}"
        );
    }
    assert_eq!(
        after
            .query_row(
                "SELECT COUNT(*) FROM notification_source_errors NOT INDEXED",
                [],
                |row| row.get::<_, i64>(0)
            )
            .expect("source row count"),
        7
    );
    for index in 0..7 {
        assert_eq!(
            after
                .query_row(
                    "SELECT updated_at FROM notification_source_errors NOT INDEXED WHERE source_key=?1",
                    [format!("diagnostic-{index}")],
                    |row| row.get::<_, String>(0),
                )
                .expect("newest diagnostic retained"),
            "2026-01-02T00:00:00Z"
        );
    }
    drop(after);
    assert_eq!(
        table_digest(
            &read_connection(&sync_path).expect("sync"),
            "sync_outbox_v2"
        )
        .expect("sync digest"),
        sync_before
    );
    assert_eq!(
        std::fs::read(&sync_path).expect("complete sync file"),
        sync_bytes_before
    );
    let sync_tables_after = {
        let sync = read_connection(&sync_path).expect("read sync");
        all_table_digests(&sync)
    };
    assert_eq!(sync_tables_after, sync_tables_before);
    let canonical_after = crate::ops::export::canonical_inventory(fixture.root.path())
        .expect("canonical inventory")
        .0;
    assert_eq!(canonical_after.files, canonical_before.files);
    assert_eq!(canonical_after.directories, canonical_before.directories);
    assert_eq!(
        std::fs::read(fixture.config.sync_dir().join("audit.jsonl")).expect("sync audit sentinel"),
        audit_before
    );
    assert_eq!(
        std::fs::read(fixture.config.sync_dir().join("tokens.enc")).expect("credential sentinel"),
        credentials_before
    );

    let rechecked =
        crate::ops::database_health::inspect_deep(fixture.root.path()).expect("recheck");
    let notification = rechecked
        .stores
        .iter()
        .find(|store| store.id == super::super::DatabaseStoreId::NotificationCenter)
        .expect("Notification Center report");
    assert_eq!(
        notification.check.state,
        super::super::DatabaseCheckState::Ok
    );
    assert_eq!(source_before.rows - 7, 7);
}
