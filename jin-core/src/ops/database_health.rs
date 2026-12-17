//! Read-only health and capacity facts for Jin's local SQLite stores.
//!
//! This module deliberately treats every database independently. A problem in
//! one operational store must not hide the useful facts available from the
//! others, and inspection never creates a missing database.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use chrono::{SecondsFormat, Utc};
use rusqlite::{
    backup::{Backup, StepResult},
    Connection, OpenFlags, OptionalExtension,
};
use serde::Serialize;

use crate::{Config, JinError, Result};

pub mod migration;
pub mod notification_repair;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseHealthReport {
    pub scanned_at: String,
    pub storage_mode: DatabaseStorageMode,
    pub stores: Vec<DatabaseStoreHealth>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseStorageMode {
    Legacy,
    Portable,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseStoreHealth {
    pub id: DatabaseStoreId,
    pub label: String,
    pub layer: DatabaseLayer,
    pub runtime_scope: DatabaseRuntimeScope,
    pub presence: DatabasePresence,
    pub bytes: DatabaseBytes,
    pub check: DatabaseCheck,
    pub statistics: Vec<DatabaseStatistic>,
    pub repair: DatabaseRepairAvailability,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseStoreId {
    Index,
    NotificationCenter,
    ReminderState,
    SyncState,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseLayer {
    Derived,
    Operational,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseRuntimeScope {
    Local,
    Workspace,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabasePresence {
    Present,
    Missing,
    Unavailable,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseBytes {
    pub main: u64,
    pub wal: u64,
    pub shm: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseCheck {
    pub state: DatabaseCheckState,
    pub checked_at: Option<String>,
    pub integrity_issue_count: Option<u64>,
    pub foreign_key_issue_count: Option<u64>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseCheckState {
    NotChecked,
    Ok,
    Attention,
    Unavailable,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseStatistic {
    pub id: String,
    pub value: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseRepairAvailability {
    pub kind: DatabaseRepairKind,
    pub can_prepare_repair: bool,
    pub reason: Option<String>,
    pub duplicate_diagnostics: u32,
    pub queued_response_count: u32,
    pub pending_recovery: bool,
    pub recurrence: notification_repair::RepairRecurrence,
    pub confirmation_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseRepairKind {
    None,
    RebuildIndex,
    RepairNotificationCenter,
}

/// Result of rebuilding Jin's disposable local search projection.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseIndexRebuildResult {
    pub rebuilt: bool,
    pub backup_created: bool,
    pub completed_at: String,
}

/// Return a quick, read-only inventory. It opens existing databases only to
/// read compact counters and never runs SQLite integrity checks.
pub fn inspect(root: &Path) -> Result<DatabaseHealthReport> {
    inspect_with_depth(root, false)
}

/// Run full integrity and foreign-key checks for each existing database.
///
/// The work is intentionally opt-in because `integrity_check` can be expensive
/// for a large local index. Each store reports failures independently.
pub fn inspect_deep(root: &Path) -> Result<DatabaseHealthReport> {
    inspect_with_depth(root, true)
}

/// Rebuild the derived search index without changing any canonical workspace
/// bytes. A validated in-memory projection is copied into the existing SQLite
/// file using SQLite's online-backup API; no file is swapped or retained.
pub fn rebuild_index(root: &Path) -> Result<DatabaseIndexRebuildResult> {
    let config = Config::load(root)?;
    let live_path = config.index_path();
    let metadata = fs::symlink_metadata(&live_path)?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(JinError::Integrity(
            "The local search index is not a regular local file, so it was left unchanged."
                .to_string(),
        ));
    }
    let report = inspect_deep(root)?;
    let index = report
        .stores
        .iter()
        .find(|store| store.id == DatabaseStoreId::Index)
        .ok_or_else(|| JinError::Integrity("The local search index is unavailable.".to_string()))?;
    if index.check.state != DatabaseCheckState::Attention {
        return Err(JinError::OperationConflict {
            operation_id: "database-index-rebuild".to_string(),
            reason: "full_check_did_not_find_rebuildable_index_damage".to_string(),
        });
    }
    let existing = open_read_only(&live_path)?;
    if !recognizable_index_schema(&existing)? {
        return Err(JinError::Integrity(
            "The local search index does not contain Jin's expected schema, so it was left unchanged."
                .to_string(),
        ));
    }
    drop(existing);
    let (_, duplicates) = crate::store::canonical_scan::inspect_identities(root)?;
    if !duplicates.is_empty() {
        return Err(JinError::OperationConflict {
            operation_id: "database-index-rebuild".to_string(),
            reason: "workspace_has_duplicate_identities".to_string(),
        });
    }

    let mut staged = Connection::open_in_memory().map_err(JinError::Index)?;
    crate::index::schema::apply(&staged).map_err(JinError::Index)?;
    crate::index::rebuild::rebuild(&mut staged, root)?;
    let check = inspect_integrity(&staged);
    if check.state != DatabaseCheckState::Ok || !recognizable_index_schema(&staged)? {
        return Err(JinError::Integrity(
            "The rebuilt local search index did not pass validation.".to_string(),
        ));
    }

    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let mut destination =
        Connection::open_with_flags(&live_path, flags).map_err(JinError::Index)?;
    destination
        .busy_timeout(Duration::from_millis(250))
        .map_err(JinError::Index)?;
    copy_staged_index(&staged, &mut destination)?;
    drop(destination);

    Ok(DatabaseIndexRebuildResult {
        rebuilt: true,
        backup_created: false,
        completed_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
    })
}

fn inspect_with_depth(root: &Path, deep: bool) -> Result<DatabaseHealthReport> {
    let config = Config::load(root)?;
    let scope = if Config::is_portable_workspace(root) {
        DatabaseRuntimeScope::Local
    } else {
        DatabaseRuntimeScope::Workspace
    };
    let stores = [
        StoreDefinition::new(
            DatabaseStoreId::Index,
            "Search index",
            DatabaseLayer::Derived,
            config.index_path(),
            scope,
            DatabaseRepairKind::RebuildIndex,
        ),
        StoreDefinition::new(
            DatabaseStoreId::NotificationCenter,
            "Notification Center",
            DatabaseLayer::Operational,
            config.notification_center_path(),
            scope,
            DatabaseRepairKind::RepairNotificationCenter,
        ),
        StoreDefinition::new(
            DatabaseStoreId::ReminderState,
            "Reminder delivery",
            DatabaseLayer::Operational,
            config.reminder_state_path(),
            scope,
            DatabaseRepairKind::None,
        ),
        StoreDefinition::new(
            DatabaseStoreId::SyncState,
            "Calendar sync state",
            DatabaseLayer::Operational,
            config.sync_dir().join("sync-state.sqlite"),
            scope,
            DatabaseRepairKind::None,
        ),
    ];

    Ok(DatabaseHealthReport {
        scanned_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
        storage_mode: if Config::is_portable_workspace(root) {
            DatabaseStorageMode::Portable
        } else {
            DatabaseStorageMode::Legacy
        },
        stores: stores
            .into_iter()
            .map(|definition| inspect_store(root, definition, deep))
            .collect(),
    })
}

struct StoreDefinition {
    id: DatabaseStoreId,
    label: &'static str,
    layer: DatabaseLayer,
    path: PathBuf,
    runtime_scope: DatabaseRuntimeScope,
    repair_kind: DatabaseRepairKind,
}

impl StoreDefinition {
    fn new(
        id: DatabaseStoreId,
        label: &'static str,
        layer: DatabaseLayer,
        path: PathBuf,
        runtime_scope: DatabaseRuntimeScope,
        repair_kind: DatabaseRepairKind,
    ) -> Self {
        Self {
            id,
            label,
            layer,
            path,
            runtime_scope,
            repair_kind,
        }
    }
}

fn inspect_store(root: &Path, definition: StoreDefinition, deep: bool) -> DatabaseStoreHealth {
    let bytes = match database_bytes(&definition.path) {
        Ok(bytes) => bytes,
        Err(error) => return unavailable_store(definition, readable_io_error(&error)),
    };
    if !definition.path.is_file() {
        return DatabaseStoreHealth {
            id: definition.id,
            label: definition.label.to_string(),
            layer: definition.layer,
            runtime_scope: definition.runtime_scope,
            presence: DatabasePresence::Missing,
            bytes,
            check: DatabaseCheck {
                state: DatabaseCheckState::NotChecked,
                checked_at: None,
                integrity_issue_count: None,
                foreign_key_issue_count: None,
                message: Some("This local database has not been created yet.".to_string()),
            },
            statistics: Vec::new(),
            repair: no_repair(definition.repair_kind),
        };
    }

    let opened = open_read_only(&definition.path);
    let (check, statistics, schema_valid) = match opened {
        Ok(connection) => {
            let schema = expected_schema_present(&connection, definition.id);
            let statistics = inspect_statistics(&connection, definition.id);
            let schema_valid = schema.as_ref().copied().unwrap_or(false);
            let check = match schema {
                Err(error) => DatabaseCheck {
                    state: DatabaseCheckState::Unavailable,
                    checked_at: None,
                    integrity_issue_count: None,
                    foreign_key_issue_count: None,
                    message: Some(readable_sqlite_error(&error)),
                },
                Ok(false) => DatabaseCheck {
                    state: DatabaseCheckState::Attention,
                    checked_at: deep.then(|| Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)),
                    integrity_issue_count: None,
                    foreign_key_issue_count: None,
                    message: Some(no_automatic_repair_message().to_string()),
                },
                Ok(true) if deep => inspect_integrity(&connection),
                Ok(true) => DatabaseCheck {
                    state: DatabaseCheckState::NotChecked,
                    checked_at: None,
                    integrity_issue_count: None,
                    foreign_key_issue_count: None,
                    message: None,
                },
            };
            if check.state == DatabaseCheckState::Attention {
                // A damaged index can make even a simple COUNT unreliable. The
                // integrity result is the useful fact here, so do not replace
                // it with a secondary statistics error or show stale counts.
                (check, Vec::new(), schema_valid)
            } else {
                match statistics {
                    Ok(statistics) => (check, statistics, schema_valid),
                    Err(error) => (
                        DatabaseCheck {
                            state: DatabaseCheckState::Unavailable,
                            checked_at: check.checked_at,
                            integrity_issue_count: None,
                            foreign_key_issue_count: None,
                            message: Some(readable_sqlite_error(&error)),
                        },
                        Vec::new(),
                        schema_valid,
                    ),
                }
            }
        }
        Err(error) => (
            DatabaseCheck {
                state: DatabaseCheckState::Unavailable,
                checked_at: None,
                integrity_issue_count: None,
                foreign_key_issue_count: None,
                message: Some(readable_sqlite_error(&error)),
            },
            Vec::new(),
            false,
        ),
    };

    let can_prepare_repair = deep
        && schema_valid
        && check.state == DatabaseCheckState::Attention
        && matches!(
            definition.repair_kind,
            DatabaseRepairKind::RebuildIndex | DatabaseRepairKind::RepairNotificationCenter
        );
    DatabaseStoreHealth {
        id: definition.id,
        label: definition.label.to_string(),
        layer: definition.layer,
        runtime_scope: definition.runtime_scope,
        presence: DatabasePresence::Present,
        bytes,
        check,
        statistics,
        repair: repair_availability(root, &definition, can_prepare_repair),
    }
}

fn repair_availability(
    root: &Path,
    definition: &StoreDefinition,
    can_prepare_repair: bool,
) -> DatabaseRepairAvailability {
    if !can_prepare_repair {
        return no_repair(definition.repair_kind);
    }
    if definition.id == DatabaseStoreId::NotificationCenter {
        return match notification_repair::prepare_notification_repair(root) {
            Ok(preparation) => DatabaseRepairAvailability {
                kind: definition.repair_kind,
                can_prepare_repair: preparation.availability.can_prepare_repair,
                reason: preparation.availability.reason,
                duplicate_diagnostics: preparation.availability.duplicate_diagnostics,
                queued_response_count: preparation.availability.queued_response_count,
                pending_recovery: preparation.availability.pending_recovery,
                recurrence: preparation.availability.recurrence,
                confirmation_id: preparation.confirmation_id,
            },
            Err(error) => DatabaseRepairAvailability {
                kind: definition.repair_kind,
                can_prepare_repair: false,
                reason: Some(notification_repair_unavailable_reason(&error).to_string()),
                duplicate_diagnostics: 0,
                queued_response_count: 0,
                pending_recovery: false,
                recurrence: notification_repair::RepairRecurrence {
                    state: notification_repair::RepairRecurrenceState::Unavailable,
                    repaired_at: None,
                    detected_at: None,
                },
                confirmation_id: None,
            },
        };
    }
    DatabaseRepairAvailability {
        kind: definition.repair_kind,
        can_prepare_repair: true,
        reason: Some("Review the rebuild details before continuing.".to_string()),
        duplicate_diagnostics: 0,
        queued_response_count: 0,
        pending_recovery: false,
        recurrence: notification_repair::RepairRecurrence {
            state: notification_repair::RepairRecurrenceState::None,
            repaired_at: None,
            detected_at: None,
        },
        confirmation_id: None,
    }
}

/// Keep implementation reasons private while explaining the one known
/// evidence-preservation refusal that an owner can act on by sharing a report.
fn notification_repair_unavailable_reason(error: &JinError) -> &'static str {
    match error {
        JinError::OperationConflict { reason, .. } if reason == "unsupported_duplicate_diagnostics" => {
            "Jin cannot safely merge this notification diagnostic history. Keep originals and backups, then copy this report for support."
        }
        _ => "Notification repair details are unavailable right now.",
    }
}

fn unavailable_store(definition: StoreDefinition, message: String) -> DatabaseStoreHealth {
    DatabaseStoreHealth {
        id: definition.id,
        label: definition.label.to_string(),
        layer: definition.layer,
        runtime_scope: definition.runtime_scope,
        presence: DatabasePresence::Unavailable,
        bytes: DatabaseBytes::default(),
        check: DatabaseCheck {
            state: DatabaseCheckState::Unavailable,
            checked_at: None,
            integrity_issue_count: None,
            foreign_key_issue_count: None,
            message: Some(message),
        },
        statistics: Vec::new(),
        repair: no_repair(definition.repair_kind),
    }
}

fn no_repair(kind: DatabaseRepairKind) -> DatabaseRepairAvailability {
    DatabaseRepairAvailability {
        kind,
        can_prepare_repair: false,
        reason: None,
        duplicate_diagnostics: 0,
        queued_response_count: 0,
        pending_recovery: false,
        recurrence: notification_repair::RepairRecurrence {
            state: notification_repair::RepairRecurrenceState::None,
            repaired_at: None,
            detected_at: None,
        },
        confirmation_id: None,
    }
}

fn database_bytes(path: &Path) -> std::io::Result<DatabaseBytes> {
    let main = file_len(path)?;
    let wal = sidecar_len(path, "-wal");
    let shm = sidecar_len(path, "-shm");
    Ok(DatabaseBytes {
        main,
        wal,
        shm,
        total: main.saturating_add(wal).saturating_add(shm),
    })
}

fn file_len(path: &Path) -> std::io::Result<u64> {
    match fs::metadata(path) {
        Ok(metadata) => Ok(metadata.len()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(error) => Err(error),
    }
}

fn sidecar_len(path: &Path, suffix: &str) -> u64 {
    sidecar_path(path, suffix)
        .and_then(|sidecar| file_len(&sidecar).ok())
        .unwrap_or(0)
}

fn sidecar_path(path: &Path, suffix: &str) -> Option<PathBuf> {
    path.file_name()
        .map(|name| path.with_file_name(format!("{}{}", name.to_string_lossy(), suffix)))
}

fn copy_staged_index(staged: &Connection, destination: &mut Connection) -> Result<()> {
    let backup = Backup::new(staged, destination).map_err(JinError::Index)?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match backup.step(64).map_err(JinError::Index)? {
            StepResult::Done => return Ok(()),
            StepResult::More => {}
            StepResult::Busy | StepResult::Locked if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(50));
            }
            StepResult::Busy | StepResult::Locked => {
                return Err(JinError::OperationConflict {
                    operation_id: "database-index-rebuild".to_string(),
                    reason: "index_in_use".to_string(),
                });
            }
            _ => {
                return Err(JinError::Integrity(
                    "SQLite returned an unsupported index backup state.".to_string(),
                ));
            }
        }
    }
}

fn recognizable_index_schema(connection: &Connection) -> rusqlite::Result<bool> {
    for (table, columns) in [
        ("notes", &["id", "title", "file_path"][..]),
        ("tasks", &["id", "title", "file_path"][..]),
        ("events", &["id", "title", "file_path"][..]),
    ] {
        let present = connection
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [table],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if !present {
            return Ok(false);
        }
        let mut statement = connection.prepare(&format!("PRAGMA table_info({table})"))?;
        let names = statement
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if columns
            .iter()
            .any(|column| !names.iter().any(|name| name == column))
        {
            return Ok(false);
        }
    }
    Ok(true)
}

fn open_read_only(path: &Path) -> rusqlite::Result<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    // Ordinary read-only mode retains SQLite's WAL snapshot and locking
    // semantics. SQLite may manage its own coordination sidecars when needed;
    // Jin itself never writes or creates a database during inspection.
    let connection = Connection::open_with_flags(path, flags)?;
    connection.busy_timeout(Duration::from_millis(250))?;
    connection.execute_batch("PRAGMA query_only = ON; PRAGMA foreign_keys = ON;")?;
    Ok(connection)
}

fn inspect_integrity(connection: &Connection) -> DatabaseCheck {
    let checked_at = Some(Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true));
    let integrity = connection
        .prepare("PRAGMA integrity_check")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()
        });
    let foreign_keys = connection
        .prepare("PRAGMA foreign_key_check")
        .and_then(|mut statement| {
            statement
                .query_map([], |_| Ok(()))?
                .collect::<rusqlite::Result<Vec<_>>>()
        });
    match (integrity, foreign_keys) {
        (Ok(integrity), Ok(foreign_keys)) => {
            let integrity_issue_count = integrity
                .iter()
                .filter(|line| line.as_str() != "ok")
                .count() as u64;
            let foreign_key_issue_count = foreign_keys.len() as u64;
            DatabaseCheck {
                state: if integrity_issue_count == 0 && foreign_key_issue_count == 0 {
                    DatabaseCheckState::Ok
                } else {
                    DatabaseCheckState::Attention
                },
                checked_at,
                integrity_issue_count: Some(integrity_issue_count),
                foreign_key_issue_count: Some(foreign_key_issue_count),
                message: (integrity_issue_count > 0 || foreign_key_issue_count > 0)
                    .then(|| "Jin found database consistency issues. Review the available repair before continuing.".to_string()),
            }
        }
        (Err(error), _) | (_, Err(error)) => DatabaseCheck {
            state: DatabaseCheckState::Unavailable,
            checked_at,
            integrity_issue_count: None,
            foreign_key_issue_count: None,
            message: Some(readable_sqlite_error(&error)),
        },
    }
}

fn inspect_statistics(
    connection: &Connection,
    id: DatabaseStoreId,
) -> rusqlite::Result<Vec<DatabaseStatistic>> {
    let mut statistics = vec![
        DatabaseStatistic {
            id: "pageCount".to_string(),
            value: pragma_u64(connection, "page_count")?,
        },
        DatabaseStatistic {
            id: "pageSizeBytes".to_string(),
            value: pragma_u64(connection, "page_size")?,
        },
    ];
    let counters: &[(&str, &str)] = match id {
        DatabaseStoreId::Index => &[("notes", "notes"), ("tasks", "tasks"), ("events", "events")],
        DatabaseStoreId::NotificationCenter => &[
            ("activeNotifications", "notification_items WHERE status = 'active'"),
            ("pendingNotificationActions", "notification_action_attempts WHERE state IN ('preparing', 'queued', 'sending', 'failed_retryable')"),
        ],
        DatabaseStoreId::ReminderState => &[("scheduledReminders", "reminder_occurrences WHERE state IN ('pending', 'claimed')")],
        DatabaseStoreId::SyncState => &[("pendingCalendarOperations", "sync_outbox_v2 WHERE state IN ('pending', 'sending', 'paused')")],
    };
    for (id, expression) in counters {
        if let Some(value) = count_expression(connection, expression)? {
            statistics.push(DatabaseStatistic {
                id: (*id).to_string(),
                value,
            });
        }
    }
    Ok(statistics)
}

fn pragma_u64(connection: &Connection, pragma: &str) -> rusqlite::Result<u64> {
    let value =
        connection.query_row(&format!("PRAGMA {pragma}"), [], |row| row.get::<_, i64>(0))?;
    Ok(value.max(0) as u64)
}

fn count_expression(connection: &Connection, expression: &str) -> rusqlite::Result<Option<u64>> {
    let table = expression.split_whitespace().next().unwrap_or_default();
    let exists = connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [table],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if !exists {
        return Ok(None);
    }
    connection
        .query_row(&format!("SELECT COUNT(*) FROM {expression}"), [], |row| {
            row.get::<_, i64>(0)
        })
        .map(|value| Some(value.max(0) as u64))
}

fn expected_schema_present(connection: &Connection, id: DatabaseStoreId) -> rusqlite::Result<bool> {
    let table = match id {
        DatabaseStoreId::Index => "notes",
        DatabaseStoreId::NotificationCenter => "notification_items",
        DatabaseStoreId::ReminderState => "reminder_occurrences",
        DatabaseStoreId::SyncState => "sync_outbox_v2",
    };
    connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [table],
            |_| Ok(()),
        )
        .optional()
        .map(|row| row.is_some())
}

fn readable_sqlite_error(error: &rusqlite::Error) -> String {
    match error {
        rusqlite::Error::SqliteFailure(code, _)
            if code.code == rusqlite::ErrorCode::DatabaseBusy =>
        {
            "The database is busy. Close the other Jin window and check again.".to_string()
        }
        rusqlite::Error::SqliteFailure(code, _)
            if code.code == rusqlite::ErrorCode::DatabaseCorrupt =>
        {
            no_automatic_repair_message().to_string()
        }
        _ => no_automatic_repair_message().to_string(),
    }
}

fn no_automatic_repair_message() -> &'static str {
    "No automatic repair is available. Keep the original database, preserve any backups, and copy this report for support."
}

fn readable_io_error(error: &std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::PermissionDenied => {
            "Jin does not have permission to inspect this database.".to_string()
        }
        _ => "Jin could not read this database right now. Try again after local activity finishes."
            .to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn absent_databases_are_reported_without_being_created() {
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let config = Config::load(root.path()).unwrap();
        let report = inspect(root.path()).unwrap();
        assert_eq!(report.stores.len(), 4);
        let notification = report
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::NotificationCenter)
            .unwrap();
        let reminders = report
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::ReminderState)
            .unwrap();
        assert_eq!(notification.presence, DatabasePresence::Missing);
        assert_eq!(reminders.presence, DatabasePresence::Missing);
        assert!(!config.notification_center_path().exists());
        assert!(!config.reminder_state_path().exists());
    }

    #[test]
    fn rejects_a_sqlite_file_without_jins_expected_schema() {
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let config = Config::load(root.path()).unwrap();
        let connection = Connection::open(config.reminder_state_path()).unwrap();
        connection
            .execute_batch("CREATE TABLE unrelated (id INTEGER PRIMARY KEY);")
            .unwrap();
        drop(connection);

        let report = inspect_deep(root.path()).unwrap();
        let reminders = report
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::ReminderState)
            .unwrap();
        assert_eq!(reminders.check.state, DatabaseCheckState::Attention);
        assert!(reminders.statistics.is_empty());
        assert!(!reminders.repair.can_prepare_repair);
        assert!(reminders
            .check
            .message
            .as_deref()
            .unwrap()
            .contains("No automatic repair"));
    }

    #[test]
    fn unreadable_operational_store_keeps_other_store_results_and_support_guidance() {
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let config = Config::load(root.path()).unwrap();
        fs::write(config.reminder_state_path(), b"not a SQLite database").unwrap();

        let report = inspect_deep(root.path()).unwrap();
        let reminders = report
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::ReminderState)
            .unwrap();
        let index = report
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::Index)
            .unwrap();
        assert_eq!(reminders.check.state, DatabaseCheckState::Unavailable);
        assert!(reminders
            .check
            .message
            .as_deref()
            .unwrap()
            .contains("No automatic repair"));
        assert_eq!(index.check.state, DatabaseCheckState::Ok);
    }

    #[test]
    fn deep_check_reports_a_read_only_index_with_named_counts() {
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        crate::ops::api::refresh(root.path()).unwrap();
        let config = Config::load(root.path()).unwrap();
        let index_before = fs::read(config.index_path()).unwrap();
        let wal_path = config.index_path().with_file_name("index.sqlite-wal");
        let wal_before = fs::metadata(&wal_path)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        let report = inspect_deep(root.path()).unwrap();
        let index = report
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::Index)
            .unwrap();
        assert_eq!(index.check.state, DatabaseCheckState::Ok);
        assert!(index.statistics.iter().any(|stat| stat.id == "notes"));
        assert_eq!(index.bytes.wal, 0);
        assert_eq!(fs::read(config.index_path()).unwrap(), index_before);
        assert_eq!(
            fs::metadata(wal_path)
                .map(|metadata| metadata.len())
                .unwrap_or(0),
            wal_before
        );
    }

    #[test]
    fn reports_exact_wal_and_shm_sizes_without_affecting_real_schema_statistics() {
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let config = Config::load(root.path()).unwrap();
        let connection = Connection::open(config.index_path()).unwrap();
        connection
            .execute_batch(
                "PRAGMA journal_mode=WAL;
             CREATE TABLE health_check_wal_marker (id INTEGER PRIMARY KEY);",
            )
            .unwrap();
        let wal_path = config.index_path().with_file_name("index.sqlite-wal");
        let shm_path = config.index_path().with_file_name("index.sqlite-shm");
        let wal = fs::metadata(&wal_path).unwrap().len();
        let shm = fs::metadata(&shm_path).unwrap().len();

        let report = inspect(root.path()).unwrap();
        let index = report
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::Index)
            .unwrap();
        assert_eq!(index.bytes.wal, wal);
        assert_eq!(index.bytes.shm, shm);
        assert_eq!(index.bytes.total, index.bytes.main + wal + shm);
        assert!(index
            .statistics
            .iter()
            .any(|statistic| statistic.id == "notes"));
    }

    #[test]
    fn busy_sqlite_error_has_actionable_message() {
        let error = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
            None,
        );
        assert_eq!(
            readable_sqlite_error(&error),
            "The database is busy. Close the other Jin window and check again."
        );
    }

    #[test]
    fn unsupported_duplicate_diagnostics_has_a_sanitized_repair_reason() {
        let unsupported = JinError::OperationConflict {
            operation_id: "database-repair".to_string(),
            reason: "unsupported_duplicate_diagnostics".to_string(),
        };
        assert_eq!(
            notification_repair_unavailable_reason(&unsupported),
            "Jin cannot safely merge this notification diagnostic history. Keep originals and backups, then copy this report for support."
        );

        let other = JinError::OperationConflict {
            operation_id: "/private/operation".to_string(),
            reason: "raw diagnostic detail".to_string(),
        };
        assert_eq!(
            notification_repair_unavailable_reason(&other),
            "Notification repair details are unavailable right now."
        );
    }

    #[test]
    fn locked_store_is_unavailable_without_hiding_other_store_results() {
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let config = Config::load(root.path()).unwrap();
        let lock = Connection::open(config.index_path()).unwrap();
        lock.execute_batch("PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE;")
            .unwrap();

        let report = inspect(root.path()).unwrap();
        let index = report
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::Index)
            .unwrap();
        let notification = report
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::NotificationCenter)
            .unwrap();
        assert_eq!(index.presence, DatabasePresence::Present);
        assert_eq!(index.check.state, DatabaseCheckState::Unavailable);
        assert_eq!(notification.presence, DatabasePresence::Missing);

        lock.execute_batch("ROLLBACK").unwrap();
    }

    #[test]
    fn portable_workspace_reports_device_local_runtime_stores() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let _state_env = crate::test_support::EnvGuard::set(
            "JIN_STATE_DIR",
            state.path().to_str().unwrap(),
            &crate::test_support::STATE_DIR_ENV_LOCK,
        );
        crate::ops::init_portable_workspace(root.path()).unwrap();

        let report = inspect(root.path()).unwrap();
        assert_eq!(report.storage_mode, DatabaseStorageMode::Portable);
        assert!(report
            .stores
            .iter()
            .all(|store| store.runtime_scope == DatabaseRuntimeScope::Local));
        assert!(!root.path().join(".jin/index.sqlite").exists());
    }

    #[test]
    fn rebuild_recovers_only_the_damaged_derived_index() {
        let root = tempfile::tempdir().unwrap();
        crate::ops::init(root.path()).unwrap();
        let note = crate::ops::notes::create_note(
            &root.path().join("notes"),
            crate::ops::notes::CreateNoteParams {
                title: "Preserved canonical note".to_string(),
                body: "Canonical bytes remain authoritative.".to_string(),
                tags: Vec::new(),
                folder: String::new(),
            },
        )
        .unwrap();
        let note_path =
            crate::store::fs::find_note_path(&root.path().join("notes"), note.id()).unwrap();
        let canonical_before = fs::read(&note_path).unwrap();
        crate::ops::api::refresh(root.path()).unwrap();
        let config = Config::load(root.path()).unwrap();
        let mut bytes = fs::read(config.index_path()).unwrap();
        let page_size = u16::from_be_bytes([bytes[16], bytes[17]]) as usize;
        let last_page = bytes.len() - page_size;
        bytes.copy_within(0..page_size, last_page);
        fs::write(config.index_path(), bytes).unwrap();

        let damaged = inspect_deep(root.path()).unwrap();
        let damaged_index = damaged
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::Index)
            .unwrap();
        assert_eq!(damaged_index.check.state, DatabaseCheckState::Attention);

        let result = rebuild_index(root.path()).unwrap();
        assert!(result.rebuilt);
        assert!(!result.backup_created);
        assert_eq!(fs::read(note_path).unwrap(), canonical_before);
        let report = inspect_deep(root.path()).unwrap();
        let index = report
            .stores
            .iter()
            .find(|store| store.id == DatabaseStoreId::Index)
            .unwrap();
        assert_eq!(index.check.state, DatabaseCheckState::Ok);
        assert!(index
            .statistics
            .iter()
            .any(|statistic| statistic.id == "notes" && statistic.value == 1));
    }
}
