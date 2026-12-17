//! Narrow, confirmation-gated repair for the notification projection.
//!
//! This deliberately repairs only the two corruption signatures that can be
//! proven safe: damaged derived indexes and duplicate organiser diagnostics
//! that block rebuilding the source-error primary-key index. It never rebuilds
//! or replaces a database file and it never deletes notification/action data.

use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, SystemTime},
};

use chrono::{DateTime, FixedOffset};
use rusqlite::{types::ValueRef, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{config::Config, JinError, Result};

#[cfg(test)]
use std::cell::Cell;

const PLAN_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_DUPLICATE_GROUPS: usize = 32;
const RECEIPT_VERSION: u8 = 1;
const REPAIRABLE_DUPLICATE_ERROR_CODES: &[&str] = &["organizer_owned", "mapping_missing"];
const TARGET_TABLES: &[&str] = &[
    "notification_center_meta",
    "notification_items",
    "notification_action_attempts",
    "notification_action_attempt_audit",
    "notification_source_tombstones",
    "notification_source_errors",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationRepairAvailability {
    pub can_prepare_repair: bool,
    pub reason: Option<String>,
    pub duplicate_diagnostics: u32,
    pub queued_response_count: u32,
    pub pending_recovery: bool,
    pub recurrence: RepairRecurrence,
}

#[cfg(test)]
mod refusal_incident;

/// Safe, content-free context for an owner after a full check. The receipt
/// itself stays on this device. It never identifies the records that matched.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RepairRecurrence {
    pub state: RepairRecurrenceState,
    pub repaired_at: Option<String>,
    pub detected_at: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RepairRecurrenceState {
    None,
    Returned,
    Unavailable,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationRepairPreparation {
    pub availability: NotificationRepairAvailability,
    pub confirmation_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseRepairResult {
    pub repaired: bool,
    pub duplicate_diagnostics_removed: u32,
    /// Deliberately returned only after success. It is a private local recovery
    /// location, not included in health reports or telemetry.
    pub backup_path: Option<PathBuf>,
    pub backup_created_at: Option<String>,
    pub queued_responses_preserved: u32,
    pub recurrence_receipt_recorded: bool,
    pub validation: RepairValidation,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairValidation {
    pub integrity_ok: bool,
    pub foreign_key_violations: u32,
}

#[derive(Clone)]
struct RepairPlan {
    root: PathBuf,
    database: PathBuf,
    prepared_at: SystemTime,
    before: Facts,
    rows_to_remove: Vec<i64>,
    expected_source_errors: TableDigest,
    queued_work: Option<QueuedWork>,
    sync_outbox: Option<TableDigest>,
}

#[derive(Clone, PartialEq, Eq)]
struct Facts {
    schema: String,
    tables: BTreeMap<String, TableDigest>,
    integrity: Vec<String>,
    foreign_key_violations: usize,
    duplicate_groups: Vec<DuplicateGroup>,
    active_attempts: Vec<ActiveAttempt>,
    action_pending_items: i64,
}

#[derive(Clone, PartialEq, Eq)]
struct ActiveAttempt {
    operation_id: String,
    item_id: String,
    requested_action: String,
    recurrence_scope: Option<String>,
    state: String,
    provider: Option<String>,
    account_id: Option<String>,
    calendar_id: Option<String>,
    canonical_event_id: Option<String>,
    google_event_id: Option<String>,
    recurrence_key: Option<String>,
    source_revision: String,
    auth_generation: Option<i64>,
    route_generation: Option<i64>,
    base_etag: Option<String>,
    self_email: Option<String>,
    provider_subject: Option<String>,
    created_at: String,
}

struct PendingInvitationItem {
    status: String,
    source_kind: String,
    source_key: String,
    source_revision: String,
    payload_json: String,
    created_at: String,
    updated_at: String,
}

#[derive(Clone, PartialEq, Eq)]
struct QueuedWork {
    digest: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RepairReceipt {
    version: u8,
    workspace: String,
    repaired_at: String,
    contract: String,
    removed: u32,
    backup: String,
    fingerprints: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct TableDigest {
    rows: u64,
    digest: String,
}

#[derive(Clone, PartialEq, Eq)]
struct DuplicateGroup {
    older_rowids: Vec<i64>,
}

#[derive(Clone)]
struct SourceError {
    rowid: i64,
    source_kind: String,
    source_key: String,
    error_code: String,
    error_message: String,
    updated_at: String,
}

fn plans() -> &'static Mutex<HashMap<String, RepairPlan>> {
    static PLANS: OnceLock<Mutex<HashMap<String, RepairPlan>>> = OnceLock::new();
    PLANS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn prepare_notification_repair(root: &Path) -> Result<NotificationRepairPreparation> {
    let config = Config::load(root)?;
    let database = config.notification_center_path();
    if !database.exists() {
        return Ok(unavailable(
            "Notification Center has no local database yet.",
        ));
    }
    reject_symlink(&database)?;
    let connection = read_connection(&database)?;
    let facts = collect_facts(&connection)?;
    let sync_path = config.sync_dir().join("sync-state.sqlite");
    // A receipt is strictly advisory. A missing, damaged, or inaccessible
    // local receipt must never prevent the underlying repair.
    let recurrence = recurrence(root, &connection);
    let active_sync_work = active_sync_outbox(&sync_path).unwrap_or(i64::MAX);
    let queued_work = eligible_queued_work(&connection, &sync_path, &facts)
        .ok()
        .flatten();
    let activity_blocker = if (!facts.active_attempts.is_empty()
        || active_sync_work != 0
        || facts.action_pending_items != 0)
        && queued_work.is_none()
    {
        Some("Jin can repair only when one queued response has a matching pending calendar operation.")
    } else {
        None
    };
    let availability = eligible(&facts, queued_work.as_ref(), recurrence, activity_blocker);
    if !availability.can_prepare_repair {
        return Ok(NotificationRepairPreparation {
            availability,
            confirmation_id: None,
        });
    }

    let rows_to_remove: Vec<i64> = facts
        .duplicate_groups
        .iter()
        .flat_map(|group| group.older_rowids.iter().copied())
        .collect();
    if rows_to_remove.len() > 128 {
        return Ok(unavailable(
            "Too many duplicate diagnostics for automatic repair.",
        ));
    }
    let sync_outbox = if sync_path.exists() {
        let sync = read_connection(&sync_path)?;
        Some(table_digest(&sync, "sync_outbox_v2")?)
    } else {
        None
    };
    let expected_source_errors = source_error_digest_excluding(&connection, &rows_to_remove)?;
    let token = ulid::Ulid::new().to_string();
    let canonical_root = canonical_root(root)?;
    let mut stored = plans()
        .lock()
        .map_err(|_| JinError::Integrity("repair planner unavailable".into()))?;
    stored.retain(|_, plan| {
        plan.prepared_at
            .elapsed()
            .map(|age| age <= PLAN_TTL)
            .unwrap_or(false)
    });
    stored.insert(
        token.clone(),
        RepairPlan {
            root: canonical_root,
            database,
            prepared_at: SystemTime::now(),
            before: facts,
            rows_to_remove,
            expected_source_errors,
            queued_work,
            sync_outbox,
        },
    );
    Ok(NotificationRepairPreparation {
        availability,
        confirmation_id: Some(token),
    })
}

pub fn repair_notification_center(
    root: &Path,
    confirmation_id: &str,
) -> Result<DatabaseRepairResult> {
    let plan = plans()
        .lock()
        .map_err(|_| JinError::Integrity("repair planner unavailable".into()))?
        .remove(confirmation_id)
        .ok_or_else(|| JinError::OperationConflict {
            operation_id: "database-repair".into(),
            reason: "confirmation_expired".into(),
        })?;
    if plan
        .prepared_at
        .elapsed()
        .unwrap_or(PLAN_TTL + Duration::from_secs(1))
        > PLAN_TTL
        || plan.root != canonical_root(root)?
    {
        return Err(JinError::OperationConflict {
            operation_id: "database-repair".into(),
            reason: "confirmation_expired".into(),
        });
    }

    reject_symlink(&plan.database)?;
    let config = Config::load(root)?;
    if config.notification_center_path() != plan.database {
        return Err(conflict("repair_plan_stale"));
    }
    let sync_path = config.sync_dir().join("sync-state.sqlite");
    // Take the operational sync writer reservation before touching the
    // notification database. It closes the check-to-commit race for an
    // existing sync store and has the same bounded wait as the repair itself.
    let sync_reservation = reserve_sync_state(&sync_path)?;
    let live = write_connection(&plan.database)?;
    live.execute_batch("BEGIN IMMEDIATE")
        .map_err(|_| conflict("database_busy"))?;
    let outcome = (|| {
        let locked_facts = collect_facts(&live)?;
        // Scheduler housekeeping may adjust unrelated timestamps. Exact affected
        // row signatures, schema and every non-affected table must still match.
        verify_under_lock(&plan, &locked_facts)?;
        let queued_work =
            eligible_queued_work_reserved(&live, sync_reservation.as_ref(), &locked_facts)?;
        if queued_work != plan.queued_work {
            return Err(conflict("repair_plan_stale"));
        }
        if sync_table_digest(sync_reservation.as_ref())? != plan.sync_outbox {
            return Err(conflict("repair_plan_stale"));
        }

        failpoint("before_backup_directory")?;
        let backup = backup_path(&plan.root)?;
        failpoint("after_backup_directory")?;
        backup_database(&plan.database, &backup)?;
        failpoint("after_backup_copy")?;
        let backup_facts = collect_facts(&read_connection(&backup)?)?;
        if backup_facts != locked_facts {
            return Err(conflict("backup_verification_failed"));
        }
        if sync_reservation.is_some() && plan.queued_work.is_some() {
            let sync_backup = sync_backup_path(&backup)?;
            backup_database(&sync_path, &sync_backup)?;
            if sync_table_digest(Some(&read_connection(&sync_backup)?))? != plan.sync_outbox {
                return Err(conflict("sync_backup_verification_failed"));
            }
        }
        failpoint("after_backup_verification")?;
        failpoint("after_backup")?;

        // Receipt material is calculated only after confirmation, from the
        // exact rows held by this transaction. Failure is intentionally
        // non-fatal and merely leaves recurrence reporting unavailable.
        let fingerprints = receipt_key_for_write(&plan.root)
            .and_then(|key| fingerprints_for_rows(&key, &live, &plan.rows_to_remove))
            .ok();

        for rowid in &plan.rows_to_remove {
            let affected = live.execute(
                "DELETE FROM notification_source_errors WHERE rowid=?1",
                [rowid],
            )?;
            if affected != 1 {
                return Err(conflict("repair_plan_stale"));
            }
        }
        failpoint("after_delete")?;
        live.execute_batch(
            "REINDEX notification_source_errors; REINDEX idx_notification_items_visible;",
        )?;
        failpoint("after_reindex")?;
        let after = collect_facts(&live)?;
        failpoint("before_validation")?;
        verify_after(&plan, &locked_facts, &after)?;
        if sync_table_digest(sync_reservation.as_ref())? != plan.sync_outbox {
            return Err(conflict("unexpected_sync_change"));
        }
        Ok((
            backup,
            plan.rows_to_remove.len() as u32,
            plan.queued_work.is_some() as u32,
            fingerprints,
        ))
    })();
    match outcome {
        Ok((backup, removed, queued_responses_preserved, fingerprints)) => {
            live.execute_batch("COMMIT")?;
            if let Some(sync) = sync_reservation.as_ref() {
                let _ = sync.execute_batch("ROLLBACK");
            }
            let receipt_recorded = fingerprints
                .as_deref()
                .map(|fingerprints| write_receipt(&plan, &backup, removed, fingerprints).is_ok())
                .unwrap_or(false);
            Ok(DatabaseRepairResult {
                repaired: true,
                duplicate_diagnostics_removed: removed,
                backup_path: Some(backup),
                backup_created_at: Some(chrono::Utc::now().to_rfc3339()),
                queued_responses_preserved,
                recurrence_receipt_recorded: receipt_recorded,
                validation: RepairValidation {
                    integrity_ok: true,
                    foreign_key_violations: 0,
                },
            })
        }
        Err(error) => {
            let _ = live.execute_batch("ROLLBACK");
            if let Some(sync) = sync_reservation.as_ref() {
                let _ = sync.execute_batch("ROLLBACK");
            }
            Err(error)
        }
    }
}

fn unavailable(reason: &str) -> NotificationRepairPreparation {
    NotificationRepairPreparation {
        availability: NotificationRepairAvailability {
            can_prepare_repair: false,
            reason: Some(reason.into()),
            duplicate_diagnostics: 0,
            queued_response_count: 0,
            pending_recovery: false,
            recurrence: RepairRecurrence {
                state: RepairRecurrenceState::None,
                repaired_at: None,
                detected_at: None,
            },
        },
        confirmation_id: None,
    }
}

fn eligible(
    facts: &Facts,
    queued_work: Option<&QueuedWork>,
    recurrence: RepairRecurrence,
    activity_blocker: Option<&str>,
) -> NotificationRepairAvailability {
    let duplicate_diagnostics = facts
        .duplicate_groups
        .iter()
        .map(|group| group.older_rowids.len() as u32)
        .sum();
    let reason = if let Some(reason) = activity_blocker {
        Some(reason.to_owned())
    } else if facts.foreign_key_violations != 0 {
        Some("Foreign-key consistency needs manual support.".into())
    } else if !supported_integrity(&facts.integrity) {
        Some("This database condition needs manual support.".into())
    } else if facts.duplicate_groups.len() > MAX_DUPLICATE_GROUPS {
        Some("Too many duplicate diagnostics for automatic repair.".into())
    } else {
        None
    };
    NotificationRepairAvailability {
        can_prepare_repair: reason.is_none(),
        reason,
        duplicate_diagnostics,
        queued_response_count: queued_work.is_some() as u32,
        pending_recovery: queued_work.is_some(),
        recurrence,
    }
}

fn supported_integrity(lines: &[String]) -> bool {
    !lines.is_empty() && lines.iter().all(|line| supported_integrity_line(line))
}

fn supported_integrity_line(line: &str) -> bool {
    let known_index = line.ends_with("index idx_notification_items_visible")
        || line.ends_with("index sqlite_autoindex_notification_source_errors_1");
    known_index
        && (line.starts_with("row ") && line.contains(" missing from index ")
            || line.starts_with("wrong # of entries in index "))
}

fn verify_under_lock(plan: &RepairPlan, actual: &Facts) -> Result<()> {
    if actual.schema != plan.before.schema
        || actual.integrity != plan.before.integrity
        || actual.foreign_key_violations != 0
        || actual.active_attempts != plan.before.active_attempts
        || actual.duplicate_groups != plan.before.duplicate_groups
    {
        return Err(conflict("repair_plan_stale"));
    }
    for table in TARGET_TABLES {
        if actual.tables.get(*table) != plan.before.tables.get(*table) {
            return Err(conflict("repair_plan_stale"));
        }
    }
    Ok(())
}

fn verify_after(plan: &RepairPlan, before: &Facts, after: &Facts) -> Result<()> {
    if !after.integrity.is_empty()
        || after.foreign_key_violations != 0
        || after.schema != before.schema
    {
        return Err(conflict("post_repair_validation_failed"));
    }
    if after.active_attempts != before.active_attempts {
        return Err(conflict("unexpected_notification_change"));
    }
    for table in TARGET_TABLES {
        if *table != "notification_source_errors"
            && after.tables.get(*table) != before.tables.get(*table)
        {
            return Err(conflict("unexpected_notification_change"));
        }
    }
    let expected_rows =
        before.tables["notification_source_errors"].rows - plan.rows_to_remove.len() as u64;
    if after.tables["notification_source_errors"].rows != expected_rows
        || !after.duplicate_groups.is_empty()
        || after.tables["notification_source_errors"] != plan.expected_source_errors
    {
        return Err(conflict("post_repair_validation_failed"));
    }
    Ok(())
}

fn collect_facts(connection: &Connection) -> Result<Facts> {
    assert_supported_schema(connection)?;
    let schema = schema_digest(connection)?;
    let mut tables = BTreeMap::new();
    for table in TARGET_TABLES {
        tables.insert((*table).to_owned(), table_digest(connection, table)?);
    }
    let integrity = integrity_findings(connection)?;
    let foreign_key_violations = pragma_count(connection, "PRAGMA foreign_key_check")?;
    let duplicate_groups = duplicate_groups(connection)?;
    let active_attempts = connection
        .prepare(
            "SELECT operation_id,item_id,requested_action,recurrence_scope,state,provider,account_id,calendar_id, \
                    canonical_event_id,google_event_id,recurrence_key,source_revision,auth_generation,route_generation,base_etag,self_email,provider_subject,created_at \
             FROM notification_action_attempts NOT INDEXED \
             WHERE state IN ('preparing','queued','sending','failed_retryable') \
             ORDER BY operation_id",
        )?
        .query_map([], |row| {
            Ok(ActiveAttempt {
                operation_id: row.get(0)?,
                item_id: row.get(1)?,
                requested_action: row.get(2)?,
                recurrence_scope: row.get(3)?,
                state: row.get(4)?,
                provider: row.get(5)?,
                account_id: row.get(6)?,
                calendar_id: row.get(7)?,
                canonical_event_id: row.get(8)?,
                google_event_id: row.get(9)?,
                recurrence_key: row.get(10)?,
                source_revision: row.get(11)?,
                auth_generation: row.get(12)?,
                route_generation: row.get(13)?,
                base_etag: row.get(14)?,
                self_email: row.get(15)?,
                provider_subject: row.get(16)?,
                created_at: row.get(17)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let action_pending_items = connection.query_row(
        "SELECT COUNT(*) FROM notification_items NOT INDEXED WHERE status='action_pending'",
        [],
        |row| row.get(0),
    )?;
    Ok(Facts {
        schema,
        tables,
        integrity,
        foreign_key_violations,
        duplicate_groups,
        active_attempts,
        action_pending_items,
    })
}

/// Active response work is preserved only when it is exactly one local queued
/// attempt and one matching pending outbox row. This function deliberately
/// reads every active row, so a second unrelated action fails closed.
fn eligible_queued_work(
    notification: &Connection,
    sync_path: &Path,
    facts: &Facts,
) -> Result<Option<QueuedWork>> {
    if facts.active_attempts.is_empty() {
        return Ok(None);
    }
    if !sync_path.exists() {
        return Ok(None);
    }
    reject_symlink(sync_path)?;
    let sync = read_connection(sync_path)?;
    eligible_queued_work_reserved(notification, Some(&sync), facts)
}

fn eligible_queued_work_reserved(
    notification: &Connection,
    sync: Option<&Connection>,
    facts: &Facts,
) -> Result<Option<QueuedWork>> {
    let Some(sync) = sync else { return Ok(None) };
    if facts.active_attempts.len() != 1 {
        return Ok(None);
    }
    let attempt = &facts.active_attempts[0];
    if attempt.state != "queued" {
        return Ok(None);
    }
    let action_pending: i64 = notification.query_row(
        "SELECT COUNT(*) FROM notification_items NOT INDEXED WHERE status='action_pending'",
        [],
        |row| row.get(0),
    )?;
    if action_pending != 1 {
        return Ok(None);
    }
    let item: Option<PendingInvitationItem> = notification
        .query_row(
            "SELECT status,source_kind,source_key,source_revision,kind_payload_json,created_at,updated_at \
             FROM notification_items NOT INDEXED WHERE id=?1",
            [&attempt.item_id],
            |row| {
                Ok(PendingInvitationItem {
                    status: row.get(0)?,
                    source_kind: row.get(1)?,
                    source_key: row.get(2)?,
                    source_revision: row.get(3)?,
                    payload_json: row.get(4)?,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            },
        )
        .optional()?;
    let Some(item) = item else {
        return Ok(None);
    };
    if item.status != "action_pending"
        || item.source_kind != "calendar_invitation"
        || item.source_key.trim().is_empty()
        || !valid_attempt_recurrence_target(attempt)
        || !(item.source_revision == attempt.source_revision
            || is_newer_needs_action_projection(&item, attempt))
    {
        return Ok(None);
    }
    if !has_table(sync, "sync_outbox_v2")? {
        return Ok(None);
    }
    let rows = sync
        .prepare(
            "SELECT operation_id,provider,account_id,calendar_id,jin_id,recurrence_key,google_event_id,operation, \
                    base_etag,canonical_revision,auth_generation,route_generation,payload_json,state,pause_reason,reviewed,attempts \
             FROM sync_outbox_v2 NOT INDEXED \
             WHERE state NOT IN ('complete','succeeded','failed_terminal','cancelled','obsolete','superseded') \
             ORDER BY operation_id",
        )?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, Option<String>>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, i64>(10)?,
                row.get::<_, i64>(11)?,
                row.get::<_, Option<String>>(12)?,
                row.get::<_, String>(13)?,
                row.get::<_, Option<String>>(14)?,
                row.get::<_, i64>(15)?,
                row.get::<_, i64>(16)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let Some((
        operation_id,
        provider,
        account_id,
        calendar_id,
        jin_id,
        recurrence_key,
        google_event_id,
        operation,
        base_etag,
        _canonical_revision,
        auth_generation,
        route_generation,
        payload_json,
        state,
        pause_reason,
        reviewed,
        attempts,
    )) = rows.into_iter().next()
    else {
        return Ok(None);
    };
    let (Some(attempt_auth_generation), Some(attempt_route_generation)) =
        (attempt.auth_generation, attempt.route_generation)
    else {
        return Ok(None);
    };
    if state != "pending"
        || pause_reason.is_some()
        || reviewed != 0
        || attempts != 0
        || operation != "respond_invitation"
        || provider != "google"
        || operation_id != attempt.operation_id
        || provider != attempt.provider.as_deref().unwrap_or_default()
        || account_id != attempt.account_id.as_deref().unwrap_or_default()
        || calendar_id != attempt.calendar_id.as_deref().unwrap_or_default()
        || jin_id != attempt.canonical_event_id.as_deref().unwrap_or_default()
        || recurrence_key != attempt.recurrence_key.as_deref().unwrap_or_default()
        || google_event_id != attempt.google_event_id
        || auth_generation != attempt_auth_generation
        || route_generation != attempt_route_generation
        || base_etag != attempt.base_etag
        || provider.trim().is_empty()
        || account_id.trim().is_empty()
        || calendar_id.trim().is_empty()
        || jin_id.trim().is_empty()
        || recurrence_key.trim().is_empty()
        || base_etag.as_deref().map(|value| value.trim().is_empty()) != Some(false)
        || _canonical_revision.trim().is_empty()
        || operation_id.trim().is_empty()
        || attempt.operation_id.trim().is_empty()
        || google_event_id
            .as_deref()
            .map(|value| value.trim().is_empty())
            != Some(false)
        || attempt
            .google_event_id
            .as_deref()
            .map(|value| value.trim().is_empty())
            != Some(false)
        || attempt
            .self_email
            .as_deref()
            .map(|value| value.trim().is_empty())
            != Some(false)
        || attempt
            .provider_subject
            .as_deref()
            .map(|value| value.trim().is_empty())
            != Some(false)
    {
        return Ok(None);
    }
    // The queued mutation must still carry a parseable event payload. We do
    // not interpret or rebuild it here, which would turn repair into a
    // calendar write. A malformed payload is an ambiguous response and fails
    // closed before any database mutation.
    let Some(payload) = payload_json
        .as_deref()
        .and_then(|payload| serde_json::from_str::<serde_json::Value>(payload).ok())
    else {
        return Ok(None);
    };
    let expected_response = match attempt.requested_action.as_str() {
        "allow" => "accepted",
        "maybe" => "tentative",
        "refuse" => "declined",
        _ => return Ok(None),
    };
    if payload
        .get("schemaVersion")
        .and_then(serde_json::Value::as_i64)
        != Some(1)
        || payload
            .get("responseStatus")
            .and_then(serde_json::Value::as_str)
            != Some(expected_response)
    {
        return Ok(None);
    }
    if payload.get("selfEmail").and_then(serde_json::Value::as_str) != attempt.self_email.as_deref()
        || payload
            .get("providerSubject")
            .and_then(serde_json::Value::as_str)
            != attempt.provider_subject.as_deref()
    {
        return Ok(None);
    }
    let active_count: i64 = sync.query_row(
        "SELECT COUNT(*) FROM sync_outbox_v2 NOT INDEXED \
         WHERE state NOT IN ('complete','succeeded','failed_terminal','cancelled','obsolete','superseded')",
        [],
        |row| row.get(0),
    )?;
    if active_count != 1 {
        return Ok(None);
    }
    let mut hasher = Sha256::new();
    for value in [
        attempt.operation_id.as_str(),
        attempt.item_id.as_str(),
        attempt.requested_action.as_str(),
        attempt.provider.as_deref().unwrap_or_default(),
        attempt.account_id.as_deref().unwrap_or_default(),
        attempt.calendar_id.as_deref().unwrap_or_default(),
        attempt.canonical_event_id.as_deref().unwrap_or_default(),
        attempt.google_event_id.as_deref().unwrap_or_default(),
        attempt.recurrence_key.as_deref().unwrap_or_default(),
    ] {
        hasher.update((value.len() as u64).to_le_bytes());
        hasher.update(value.as_bytes());
    }
    Ok(Some(QueuedWork {
        digest: format!("{:x}", hasher.finalize()),
    }))
}

/// A later provider projection may legitimately update an already queued
/// invitation.  The action attempt remains bound to the older ETag, while the
/// visible item is the current `needsAction` response cycle.  This accepts
/// that one shape only.  Every value that identifies the response target is
/// still required to match the immutable queued attempt.
fn is_newer_needs_action_projection(item: &PendingInvitationItem, attempt: &ActiveAttempt) -> bool {
    if item.source_revision == attempt.source_revision
        || item.source_revision.trim().is_empty()
        || attempt.base_etag.as_deref() != Some(attempt.source_revision.as_str())
    {
        return false;
    }
    let Ok(crate::notification_center::NotificationPayload::CalendarInvitation(payload)) =
        serde_json::from_str::<crate::notification_center::NotificationPayload>(&item.payload_json)
    else {
        return false;
    };
    let (Ok(item_created), Ok(attempt_created), Ok(item_updated)) = (
        DateTime::<FixedOffset>::parse_from_rfc3339(&item.created_at),
        DateTime::<FixedOffset>::parse_from_rfc3339(&attempt.created_at),
        DateTime::<FixedOffset>::parse_from_rfc3339(&item.updated_at),
    ) else {
        return false;
    };
    if !matches_persisted_recurrence_target(attempt, &payload.recurrence, &payload.google_event_id)
    {
        return false;
    }
    item_created <= attempt_created
        && item_updated >= attempt_created
        && payload.schema_version == crate::notification_center::NOTIFICATION_PAYLOAD_SCHEMA_VERSION
        && payload.provider_response_status == "needsAction"
        && !payload.etag.trim().is_empty()
        && payload.etag == item.source_revision
        && payload.account_id == attempt.account_id.as_deref().unwrap_or_default()
        && payload.calendar_id == attempt.calendar_id.as_deref().unwrap_or_default()
        && payload.canonical_event_id == attempt.canonical_event_id.as_deref().unwrap_or_default()
        && payload.self_email == attempt.self_email.as_deref().unwrap_or_default()
        && payload.provider_subject == attempt.provider_subject.as_deref().unwrap_or_default()
        && u64::try_from(attempt.auth_generation.unwrap_or(-1)).ok()
            == Some(payload.auth_generation)
        && u64::try_from(attempt.route_generation.unwrap_or(-1)).ok()
            == Some(payload.route_generation)
}

/// Binds a refreshed payload's recurrence target to the fields that the
/// queued attempt actually persists. The mutation executor uses these same
/// fields, so no historical field is invented during recovery.
fn matches_persisted_recurrence_target(
    attempt: &ActiveAttempt,
    recurrence: &crate::notification_center::InvitationRecurrenceIdentity,
    payload_google_event_id: &str,
) -> bool {
    let Some(recurrence_key) = attempt.recurrence_key.as_deref() else {
        return false;
    };
    if payload_google_event_id.trim().is_empty() {
        return false;
    }
    match (attempt.recurrence_scope.as_deref(), recurrence) {
        (None, crate::notification_center::InvitationRecurrenceIdentity::Single) => {
            recurrence_key == "master"
                && attempt.google_event_id.as_deref() == Some(payload_google_event_id)
        }
        (
            Some("entire_series"),
            crate::notification_center::InvitationRecurrenceIdentity::SeriesMaster {
                master_google_event_id,
            },
        ) => {
            recurrence_key == "master"
                && master_google_event_id == payload_google_event_id
                && attempt.google_event_id.as_deref() == Some(payload_google_event_id)
        }
        (
            Some("this_occurrence"),
            crate::notification_center::InvitationRecurrenceIdentity::Instance {
                instance_google_event_id,
                recurring_event_id,
                original_start,
                ..
            },
        ) => {
            !recurring_event_id.trim().is_empty()
                && !original_start.trim().is_empty()
                && recurrence_key != "master"
                && recurrence.recurrence_key() == recurrence_key
                && instance_google_event_id == payload_google_event_id
                && attempt.google_event_id.as_deref() == Some(payload_google_event_id)
        }
        _ => false,
    }
}

/// Reject malformed historical attempts even when no refreshed payload must be
/// interpreted. These are the only recurrence scope/key pairs production can
/// enqueue for invitation responses.
fn valid_attempt_recurrence_target(attempt: &ActiveAttempt) -> bool {
    match (
        attempt.recurrence_scope.as_deref(),
        attempt.recurrence_key.as_deref(),
    ) {
        (None, Some("master")) | (Some("entire_series"), Some("master")) => true,
        (Some("this_occurrence"), Some(key)) => !key.trim().is_empty() && key != "master",
        _ => false,
    }
}

fn has_table(connection: &Connection, table: &str) -> Result<bool> {
    connection
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1",
            [table],
            |_| Ok(()),
        )
        .optional()
        .map(|value| value.is_some())
        .map_err(Into::into)
}

fn sync_table_digest(connection: Option<&Connection>) -> Result<Option<TableDigest>> {
    let Some(connection) = connection else {
        return Ok(None);
    };
    if !has_table(connection, "sync_outbox_v2")? {
        return Ok(None);
    }
    Ok(Some(table_digest(connection, "sync_outbox_v2")?))
}

/// Repair SQL is deliberately bound to this projection schema. Triggers or
/// additional application tables could make a narrowly targeted deletion have
/// side effects we cannot prove, so automatic repair refuses them.
fn assert_supported_schema(connection: &Connection) -> Result<()> {
    let tables = connection
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut expected = TARGET_TABLES
        .iter()
        .map(|table| table.to_string())
        .collect::<Vec<_>>();
    expected.sort();
    if tables != expected {
        return Err(conflict("unsupported_notification_schema"));
    }
    let triggers: i64 = connection.query_row(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger'",
        [],
        |row| row.get(0),
    )?;
    if triggers != 0 {
        return Err(conflict("unsupported_notification_schema"));
    }
    Ok(())
}

fn schema_digest(connection: &Connection) -> Result<String> {
    let mut statement = connection.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE type IN ('table','index','trigger') ORDER BY type,name")?;
    let mut hasher = Sha256::new();
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        for index in 0..4 {
            hash_value(&mut hasher, row.get_ref(index)?);
        }
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn table_digest(connection: &Connection, table: &str) -> Result<TableDigest> {
    let mut statement = connection.prepare(&format!(
        "SELECT rowid,* FROM {table} NOT INDEXED ORDER BY rowid"
    ))?;
    let columns = statement.column_count();
    let mut rows = statement.query([])?;
    let mut count = 0;
    let mut hasher = Sha256::new();
    while let Some(row) = rows.next()? {
        count += 1;
        for index in 0..columns {
            hash_value(&mut hasher, row.get_ref(index)?);
        }
    }
    Ok(TableDigest {
        rows: count,
        digest: format!("{:x}", hasher.finalize()),
    })
}

fn source_error_digest_excluding(connection: &Connection, excluded: &[i64]) -> Result<TableDigest> {
    let mut statement = connection
        .prepare("SELECT rowid,* FROM notification_source_errors NOT INDEXED ORDER BY rowid")?;
    let columns = statement.column_count();
    let mut rows = statement.query([])?;
    let mut count = 0;
    let mut hasher = Sha256::new();
    while let Some(row) = rows.next()? {
        let rowid: i64 = row.get(0)?;
        if excluded.contains(&rowid) {
            continue;
        }
        count += 1;
        for index in 0..columns {
            hash_value(&mut hasher, row.get_ref(index)?);
        }
    }
    Ok(TableDigest {
        rows: count,
        digest: format!("{:x}", hasher.finalize()),
    })
}

fn hash_value(hasher: &mut Sha256, value: ValueRef<'_>) {
    match value {
        ValueRef::Null => hasher.update([0]),
        ValueRef::Integer(value) => {
            hasher.update([1]);
            hasher.update(value.to_le_bytes());
        }
        ValueRef::Real(value) => {
            hasher.update([2]);
            hasher.update(value.to_le_bytes());
        }
        ValueRef::Text(value) => {
            hasher.update([3]);
            hasher.update((value.len() as u64).to_le_bytes());
            hasher.update(value);
        }
        ValueRef::Blob(value) => {
            hasher.update([4]);
            hasher.update((value.len() as u64).to_le_bytes());
            hasher.update(value);
        }
    }
}

fn integrity_findings(connection: &Connection) -> Result<Vec<String>> {
    let mut statement = connection.prepare("PRAGMA integrity_check")?;
    let values = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(values.into_iter().filter(|value| value != "ok").collect())
}

fn pragma_count(connection: &Connection, pragma: &str) -> Result<usize> {
    let mut statement = connection.prepare(pragma)?;
    let rows = statement.query_map([], |_| Ok(()))?;
    let mut count = 0;
    for row in rows {
        row?;
        count += 1;
    }
    Ok(count)
}

fn duplicate_groups(connection: &Connection) -> Result<Vec<DuplicateGroup>> {
    let mut statement = connection.prepare(
        "SELECT rowid,source_kind,source_key,error_code,error_message,updated_at \
         FROM notification_source_errors NOT INDEXED ORDER BY source_kind,source_key,updated_at,rowid",
    )?;
    let errors = statement
        .query_map([], |row| {
            Ok(SourceError {
                rowid: row.get(0)?,
                source_kind: row.get(1)?,
                source_key: row.get(2)?,
                error_code: row.get(3)?,
                error_message: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut grouped: BTreeMap<(String, String), Vec<SourceError>> = BTreeMap::new();
    for error in errors {
        grouped
            .entry((error.source_kind.clone(), error.source_key.clone()))
            .or_default()
            .push(error);
    }
    let mut result = Vec::new();
    for (_, group) in grouped {
        if group.len() == 1 {
            continue;
        }
        if group.iter().any(|row| {
            row.source_kind != "calendar_invitation"
                || !REPAIRABLE_DUPLICATE_ERROR_CODES.contains(&row.error_code.as_str())
                || row.error_code.trim().is_empty()
                || row.error_message.trim().is_empty()
        }) || !group.iter().all(|row| {
            row.error_message == group[0].error_message && row.error_code == group[0].error_code
        }) {
            return Err(conflict("unsupported_duplicate_diagnostics"));
        }
        let mut ordered = group
            .iter()
            .map(|row| {
                DateTime::<FixedOffset>::parse_from_rfc3339(&row.updated_at)
                    .map(|time| (time, row.rowid))
                    .map_err(|_| conflict("unsupported_duplicate_diagnostics"))
            })
            .collect::<Result<Vec<_>>>()?;
        ordered.sort();
        let latest = ordered
            .last()
            .ok_or_else(|| conflict("unsupported_duplicate_diagnostics"))?
            .0;
        if ordered.iter().filter(|(time, _)| *time == latest).count() != 1 {
            return Err(conflict("unsupported_duplicate_diagnostics"));
        }
        result.push(DuplicateGroup {
            older_rowids: ordered[..ordered.len() - 1]
                .iter()
                .map(|(_, rowid)| *rowid)
                .collect(),
        });
    }
    Ok(result)
}

fn read_connection(path: &Path) -> Result<Connection> {
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_FULL_MUTEX,
    )?;
    connection.busy_timeout(Duration::from_secs(3))?;
    Ok(connection)
}

fn write_connection(path: &Path) -> Result<Connection> {
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_FULL_MUTEX,
    )?;
    connection.busy_timeout(Duration::from_secs(3))?;
    Ok(connection)
}

fn active_sync_outbox(path: &Path) -> Result<i64> {
    if !path.exists() {
        return Ok(0);
    }
    reject_symlink(path)?;
    let connection = read_connection(path)?;
    let has_table: i64 = connection.query_row(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name='sync_outbox_v2'",
        [],
        |row| row.get(0),
    )?;
    if has_table == 0 {
        return Ok(0);
    }
    connection.query_row(
        "SELECT COUNT(*) FROM sync_outbox_v2 NOT INDEXED WHERE state NOT IN ('complete','succeeded','failed_terminal','cancelled','obsolete','superseded')",
        [], |row| row.get(0),
    ).map_err(Into::into)
}

fn reserve_sync_state(path: &Path) -> Result<Option<Connection>> {
    if !path.exists() {
        return Ok(None);
    }
    reject_symlink(path)?;
    let connection = write_connection(path)?;
    connection
        .execute_batch("BEGIN IMMEDIATE")
        .map_err(|_| conflict("sync_database_busy"))?;
    Ok(Some(connection))
}

fn reject_symlink(path: &Path) -> Result<()> {
    if fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(JinError::Integrity(
            "automatic repair refuses symlinked database paths".into(),
        ));
    }
    Ok(())
}

fn canonical_root(root: &Path) -> Result<PathBuf> {
    root.canonicalize().map_err(JinError::Io)
}

fn backup_path(root: &Path) -> Result<PathBuf> {
    #[cfg(test)]
    let base = PathBuf::from(std::env::var_os("JIN_STATE_DIR").ok_or_else(|| {
        JinError::Integrity("notification repair tests require isolated state".into())
    })?)
    .canonicalize()?
    .join("jin-notification-repair-tests");
    #[cfg(not(test))]
    let base = dirs::data_local_dir()
        .ok_or_else(|| JinError::Integrity("no local application-data directory".into()))?
        .join("jin")
        .join("recovery")
        .join("notification-center");
    let root_real = canonical_root(root)?;
    if base.starts_with(&root_real) {
        return Err(JinError::Integrity(
            "recovery location must be outside the workspace".into(),
        ));
    }
    for ancestor in base.ancestors() {
        if ancestor.exists() {
            reject_symlink(ancestor)?;
        }
    }
    fs::create_dir_all(&base)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&base, fs::Permissions::from_mode(0o700))?;
    }
    let root_hash = format!(
        "{:x}",
        Sha256::digest(canonical_root(root)?.as_os_str().as_encoded_bytes())
    );
    let directory = base.join(&root_hash[..16]);
    if directory.exists() {
        reject_symlink(&directory)?;
    }
    fs::create_dir_all(&directory)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))?;
    }
    if directory.starts_with(&root_real) {
        return Err(JinError::Integrity(
            "recovery location must be outside the workspace".into(),
        ));
    }
    Ok(directory.join(format!("notification-center-{}.sqlite", ulid::Ulid::new())))
}

fn sync_backup_path(notification_backup: &Path) -> Result<PathBuf> {
    let directory = notification_backup.parent().ok_or_else(|| {
        JinError::Integrity("notification backup has no recovery directory".into())
    })?;
    Ok(directory.join(format!("sync-state-{}.sqlite", ulid::Ulid::new())))
}

fn backup_database(source_path: &Path, destination: &Path) -> Result<()> {
    let source = read_connection(source_path)?;
    // `Connection::backup` uses SQLite's online-backup API and includes the
    // current WAL snapshot. The separate read-only handle avoids self-deadlock
    // with the writer reservation held by the promoting connection.
    source.backup("main", destination, None)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(destination, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

fn receipt_base() -> Result<PathBuf> {
    #[cfg(test)]
    let base = PathBuf::from(std::env::var_os("JIN_STATE_DIR").ok_or_else(|| {
        JinError::Integrity("notification repair tests require isolated state".into())
    })?)
    .canonicalize()?
    .join("jin-repair-receipts");
    #[cfg(not(test))]
    let base = dirs::data_local_dir()
        .ok_or_else(|| JinError::Integrity("no local application-data directory".into()))?
        .join("Jin")
        .join("recovery")
        .join("repair-receipts");
    Ok(base)
}

fn workspace_hash(root: &Path) -> Result<String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(canonical_root(root)?.as_os_str().as_encoded_bytes())
    ))
}

fn prepare_receipt_base(root: &Path) -> Result<PathBuf> {
    let base = receipt_base()?;
    if base.starts_with(canonical_root(root)?) {
        return Err(JinError::Integrity(
            "repair receipt location must be outside the workspace".into(),
        ));
    }
    for ancestor in base.ancestors() {
        if ancestor.exists() {
            reject_symlink(ancestor)?;
        }
    }
    fs::create_dir_all(&base)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&base, fs::Permissions::from_mode(0o700))?;
    }
    Ok(base)
}

/// This is deliberately called only from the confirmed repair transaction.
/// Health checks must not create application state.
fn receipt_key_for_write(root: &Path) -> Result<Vec<u8>> {
    let base = prepare_receipt_base(root)?;
    let key_path = base.join("fingerprint-key-v1");
    if key_path.exists() {
        reject_symlink(&key_path)?;
        let key = fs::read(&key_path)?;
        if key.len() >= 16 {
            return Ok(key);
        }
        return Err(JinError::Integrity(
            "invalid local repair receipt key".into(),
        ));
    }
    let key = ulid::Ulid::new().to_string().into_bytes();
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&key_path)?;
    file.write_all(&key)?;
    file.sync_all()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600))?;
    }
    Ok(key)
}

fn receipt_key_for_read(_root: &Path) -> Result<Vec<u8>> {
    let key_path = receipt_base()?.join("fingerprint-key-v1");
    reject_symlink(&key_path)?;
    let key = fs::read(key_path)?;
    if key.len() < 16 {
        return Err(JinError::Integrity(
            "invalid local repair receipt key".into(),
        ));
    }
    Ok(key)
}

fn receipt_path(root: &Path) -> Result<PathBuf> {
    Ok(receipt_base()?.join(format!("{}.json", workspace_hash(root)?)))
}

fn fingerprint_row(key: &[u8], row: &rusqlite::Row<'_>, start: usize) -> Result<String> {
    let mut hasher = Sha256::new();
    hasher.update(key);
    for index in start..row.as_ref().column_count() {
        hash_value(&mut hasher, row.get_ref(index)?);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn fingerprints_for_rows(
    key: &[u8],
    connection: &Connection,
    rowids: &[i64],
) -> Result<Vec<String>> {
    let mut statement = connection
        .prepare("SELECT rowid,* FROM notification_source_errors NOT INDEXED ORDER BY rowid")?;
    let mut rows = statement.query([])?;
    let mut fingerprints = Vec::new();
    while let Some(row) = rows.next()? {
        let rowid: i64 = row.get(0)?;
        if rowids.contains(&rowid) {
            fingerprints.push(fingerprint_row(key, row, 1)?);
        }
    }
    if fingerprints.len() != rowids.len() {
        return Err(conflict("repair_plan_stale"));
    }
    fingerprints.sort();
    Ok(fingerprints)
}

fn write_receipt(
    plan: &RepairPlan,
    backup: &Path,
    removed: u32,
    fingerprints: &[String],
) -> Result<()> {
    let base = prepare_receipt_base(&plan.root)?;
    let path = receipt_path(&plan.root)?;
    if path.exists() {
        reject_symlink(&path)?;
    }
    let backup_reference = format!(
        "{:x}",
        Sha256::digest(backup.as_os_str().as_encoded_bytes())
    );
    let receipt = RepairReceipt {
        version: RECEIPT_VERSION,
        workspace: workspace_hash(&plan.root)?,
        repaired_at: chrono::Utc::now().to_rfc3339(),
        contract: "notification-center-index-v1".to_string(),
        removed,
        backup: backup_reference,
        fingerprints: fingerprints.to_vec(),
    };
    let bytes = serde_json::to_vec(&receipt)
        .map_err(|error| JinError::Integrity(format!("serialize repair receipt: {error}")))?;
    let temporary = base.join(format!(".{}.tmp", ulid::Ulid::new()));
    fs::write(&temporary, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600))?;
    }
    fs::rename(temporary, path)?;
    Ok(())
}

/// Compare a closed, full-check database with the device-local receipt. Receipt
/// failures never alter eligibility and never name a sync provider.
fn recurrence(root: &Path, connection: &Connection) -> RepairRecurrence {
    let unavailable = || RepairRecurrence {
        state: RepairRecurrenceState::Unavailable,
        repaired_at: None,
        detected_at: None,
    };
    let Ok(path) = receipt_path(root) else {
        return unavailable();
    };
    if !path.exists() {
        return RepairRecurrence {
            state: RepairRecurrenceState::None,
            repaired_at: None,
            detected_at: None,
        };
    }
    if reject_symlink(&path).is_err() {
        return unavailable();
    }
    let expected_workspace = match workspace_hash(root) {
        Ok(value) => value,
        Err(_) => return unavailable(),
    };
    let receipt: RepairReceipt = match fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<RepairReceipt>(&bytes).ok())
    {
        Some(receipt)
            if receipt.version == RECEIPT_VERSION
                && receipt.workspace == expected_workspace
                && receipt.contract == "notification-center-index-v1"
                && receipt.removed > 0
                && receipt.backup.len() == 64
                && receipt.fingerprints.len() == receipt.removed as usize
                && receipt.fingerprints.iter().all(|value| value.len() == 64)
                && DateTime::parse_from_rfc3339(&receipt.repaired_at).is_ok() =>
        {
            receipt
        }
        _ => return unavailable(),
    };
    let key = match receipt_key_for_read(root) {
        Ok(key) => key,
        Err(_) => return unavailable(),
    };
    let Ok(mut statement) = connection
        .prepare("SELECT rowid,* FROM notification_source_errors NOT INDEXED ORDER BY rowid")
    else {
        return unavailable();
    };
    let Ok(mut rows) = statement.query([]) else {
        return unavailable();
    };
    let mut current = Vec::new();
    loop {
        let row = match rows.next() {
            Ok(Some(row)) => row,
            Ok(None) => break,
            Err(_) => return unavailable(),
        };
        match fingerprint_row(&key, row, 1) {
            Ok(fingerprint) => current.push(fingerprint),
            Err(_) => return unavailable(),
        }
    }
    let returned = receipt
        .fingerprints
        .iter()
        .any(|fingerprint| current.contains(fingerprint));
    let repaired_at = DateTime::parse_from_rfc3339(&receipt.repaired_at)
        .map(|value| value.to_rfc3339())
        .ok();
    RepairRecurrence {
        state: if returned {
            RepairRecurrenceState::Returned
        } else {
            RepairRecurrenceState::None
        },
        repaired_at: returned.then_some(repaired_at).flatten(),
        detected_at: returned.then(|| chrono::Utc::now().to_rfc3339()),
    }
}

fn conflict(reason: &str) -> JinError {
    JinError::OperationConflict {
        operation_id: "database-repair".into(),
        reason: reason.into(),
    }
}

#[cfg(test)]
thread_local! {
    static REPAIR_FAILPOINT: Cell<Option<&'static str>> = const { Cell::new(None) };
}

#[cfg(test)]
fn failpoint(point: &str) -> Result<()> {
    if REPAIR_FAILPOINT.with(|configured| configured.get() == Some(point)) {
        REPAIR_FAILPOINT.with(|configured| configured.set(None));
        return Err(conflict("injected_repair_failure"));
    }
    Ok(())
}

#[cfg(not(test))]
fn failpoint(_point: &str) -> Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        root: tempfile::TempDir,
        _state: tempfile::TempDir,
        _state_env: crate::test_support::EnvGuard,
        config: Config,
    }

    fn fixture() -> Fixture {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let state_env = crate::test_support::EnvGuard::set(
            "JIN_STATE_DIR",
            state.path().to_str().unwrap(),
            &crate::test_support::STATE_DIR_ENV_LOCK,
        );
        let config = crate::ops::init_portable_workspace(root.path()).unwrap();
        Fixture {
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
            .unwrap();
        let bytes = fs::read(path).unwrap();
        let page_size = u16::from_be_bytes([bytes[16], bytes[17]]) as usize;
        let offset = (root_page as usize - 1) * page_size;
        (offset, bytes[offset..offset + page_size].to_vec())
    }

    fn restore_page(path: &Path, page: (usize, Vec<u8>)) {
        let (offset, contents) = page;
        let mut bytes = fs::read(path).unwrap();
        bytes[offset..offset + contents.len()].copy_from_slice(&contents);
        fs::write(path, bytes).unwrap();
    }

    /// Creates only the Notification Center projection schema needed by the
    /// repair contract. The damage is physical SQLite index damage, never a
    /// mock or an application-level shortcut.
    fn damaged_notification_center(fixture: &Fixture) -> PathBuf {
        damaged_notification_center_with_status(fixture, "acted")
    }

    fn damaged_notification_center_with_status(fixture: &Fixture, status: &str) -> PathBuf {
        damaged_notification_center_with_status_and_setup(fixture, status, |_| {})
    }

    fn damaged_notification_center_with_status_and_setup<F>(
        fixture: &Fixture,
        status: &str,
        setup_item: F,
    ) -> PathBuf
    where
        F: FnOnce(&Connection),
    {
        assert!(matches!(status, "acted" | "action_pending"));
        let path = fixture.config.notification_center_path();
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch("PRAGMA journal_mode=DELETE;")
            .unwrap();
        connection
            .execute_batch(crate::notification_center::SCHEMA)
            .unwrap();
        let visible_empty = page_snapshot(&connection, "idx_notification_items_visible", &path);
        let source_empty = page_snapshot(
            &connection,
            "sqlite_autoindex_notification_source_errors_1",
            &path,
        );
        connection.execute(
            &format!("INSERT INTO notification_items(id,source_kind,source_key,source_revision,kind_payload_json,status,native_state,created_at,updated_at,last_seen_at) VALUES('item','calendar_invitation','event','source-etag-representation','{{}}','{status}','not_requested','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')"),
            [],
        ).unwrap();
        connection.execute(
            "INSERT INTO notification_source_errors VALUES('calendar_invitation','invite','organizer_owned','Same diagnostic','2026-01-01T00:00:00Z')",
            [],
        ).unwrap();
        setup_item(&connection);
        drop(connection);

        // Return both index leaf pages to their pre-insert state. SQLite then
        // has real missing-index entries while the tables still retain rows.
        restore_page(&path, visible_empty);
        restore_page(&path, source_empty);

        let connection = Connection::open(&path).unwrap();
        connection.execute(
            "INSERT INTO notification_source_errors VALUES('calendar_invitation','invite','organizer_owned','Same diagnostic','2026-01-02T00:00:00Z')",
            [],
        ).unwrap();
        drop(connection);
        path
    }

    fn repair_token(fixture: &Fixture) -> String {
        let prepared = prepare_notification_repair(fixture.root.path()).unwrap();
        assert!(
            prepared.availability.can_prepare_repair,
            "{:?}",
            prepared.availability.reason
        );
        prepared.confirmation_id.unwrap()
    }

    fn add_exact_queued_response(fixture: &Fixture, path: &Path, payload: &str) {
        add_exact_queued_response_with_recurrence(fixture, path, payload, "occurrence")
    }

    fn add_exact_queued_response_with_recurrence(
        fixture: &Fixture,
        path: &Path,
        payload: &str,
        recurrence_key: &str,
    ) {
        let recurrence_scope = match recurrence_key {
            "master" => None,
            _ => Some("this_occurrence"),
        };
        let notification = Connection::open(path).unwrap();
        notification.execute(
            "INSERT INTO notification_action_attempts(operation_id,item_id,requested_action,recurrence_scope,state,intent_hash,source_revision,provider,account_id,calendar_id,canonical_event_id,google_event_id,recurrence_key,self_email,provider_subject,auth_generation,route_generation,base_etag,created_at,updated_at) VALUES('operation','item','allow',?1,'queued','intent','source-etag-representation','google','account','calendar','jin-event','provider-event',?2,'self@example.test','subject',7,9,'source-etag-representation','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            (recurrence_scope, recurrence_key),
        ).unwrap();
        drop(notification);
        fs::create_dir_all(fixture.config.sync_dir()).unwrap();
        let sync = Connection::open(fixture.config.sync_dir().join("sync-state.sqlite")).unwrap();
        sync.execute_batch(
            "CREATE TABLE sync_outbox_v2 (
                operation_id TEXT NOT NULL, provider TEXT NOT NULL, account_id TEXT NOT NULL,
                calendar_id TEXT NOT NULL, jin_id TEXT NOT NULL, recurrence_key TEXT NOT NULL,
                google_event_id TEXT, operation TEXT NOT NULL, base_etag TEXT,
                canonical_revision TEXT NOT NULL, auth_generation INTEGER NOT NULL,
                route_generation INTEGER NOT NULL, payload_json TEXT, state TEXT NOT NULL,
                pause_reason TEXT, reviewed INTEGER NOT NULL DEFAULT 0,
                attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY(provider,account_id,calendar_id,operation_id)
            );",
        )
        .unwrap();
        sync.execute(
            "INSERT INTO sync_outbox_v2(operation_id,provider,account_id,calendar_id,jin_id,recurrence_key,google_event_id,operation,base_etag,canonical_revision,auth_generation,route_generation,payload_json,state,created_at,updated_at) VALUES('operation','google','account','calendar','jin-event',?1,'provider-event','respond_invitation','source-etag-representation','canonical-bytes-revision',7,9,?2,'pending','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            (recurrence_key, payload),
        ).unwrap();
    }

    fn newer_needs_action_payload() -> crate::notification_center::NotificationPayload {
        crate::notification_center::NotificationPayload::CalendarInvitation(Box::new(
            crate::notification_center::CalendarInvitationPayload {
                schema_version: crate::notification_center::NOTIFICATION_PAYLOAD_SCHEMA_VERSION,
                account_id: "account".into(),
                account_alias: "Account".into(),
                calendar_id: "calendar".into(),
                calendar_name: "Calendar".into(),
                canonical_event_id: "jin-event".into(),
                google_event_id: "provider-event".into(),
                recurrence: crate::notification_center::InvitationRecurrenceIdentity::Single,
                title: "Synthetic invitation".into(),
                organizer_name: None,
                organizer_email: None,
                start: "2026-01-01T00:00:00Z".into(),
                end: "2026-01-01T01:00:00Z".into(),
                start_utc: Some("2026-01-01T00:00:00Z".into()),
                end_utc: Some("2026-01-01T01:00:00Z".into()),
                all_day: false,
                timezone: Some("UTC".into()),
                location: None,
                self_email: "self@example.test".into(),
                provider_response_status: "needsAction".into(),
                etag: "newer-etag".into(),
                provider_subject: "subject".into(),
                auth_generation: 7,
                route_generation: 9,
                capabilities: crate::notification_center::NotificationCapabilities {
                    can_respond: true,
                    ..crate::notification_center::NotificationCapabilities::default()
                },
            },
        ))
    }

    fn damaged_notification_center_with_newer_needs_action(fixture: &Fixture) -> PathBuf {
        let payload = newer_needs_action_payload();
        damaged_notification_center_with_status_and_setup(fixture, "action_pending", |connection| {
            connection
                .execute(
                    "UPDATE notification_items SET source_revision='newer-etag',kind_payload_json=?1,updated_at='2026-01-02T00:00:00Z' WHERE id='item'",
                    [serde_json::to_string(&payload).unwrap()],
                )
                .unwrap();
        })
    }

    #[test]
    fn detects_a_real_visible_index_defect() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("notification.sqlite");
        let connection = Connection::open(&path).unwrap();
        connection.execute_batch("CREATE TABLE notification_items(id TEXT PRIMARY KEY, status TEXT, visible_after TEXT, read_at TEXT, updated_at TEXT); CREATE INDEX idx_notification_items_visible ON notification_items(status, visible_after, read_at, updated_at, id); INSERT INTO notification_items VALUES('test','active',NULL,NULL,'2026-01-01T00:00:00Z');").unwrap();
        let root_page: u32 = connection
            .query_row(
                "SELECT rootpage FROM sqlite_schema WHERE name='idx_notification_items_visible'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        drop(connection);
        let mut bytes = fs::read(&path).unwrap();
        let page_size = u16::from_be_bytes([bytes[16], bytes[17]]) as usize;
        let offset = (root_page as usize - 1) * page_size;
        bytes[offset + 3] = 0;
        bytes[offset + 4] = 0;
        fs::write(&path, bytes).unwrap();
        let damaged = read_connection(&path).unwrap();
        let findings = integrity_findings(&damaged).unwrap();
        assert!(!findings.is_empty());
        assert!(
            findings.iter().any(|finding| finding.starts_with("row ")
                && finding.contains(" missing from index idx_notification_items_visible")),
            "{findings:?}"
        );
    }

    #[test]
    fn duplicate_diagnostics_require_the_exact_safe_shape() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE notification_source_errors(source_kind TEXT,source_key TEXT,error_code TEXT,error_message TEXT,updated_at TEXT); INSERT INTO notification_source_errors VALUES ('calendar_invitation','synthetic','organizer_owned','same','2026-01-01T00:00:00Z'),('calendar_invitation','synthetic','organizer_owned','same','2026-01-02T00:00:00Z');").unwrap();
        let groups = duplicate_groups(&connection).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].older_rowids.len(), 1);
        connection
            .execute(
                "UPDATE notification_source_errors SET error_code='other' WHERE rowid=1",
                [],
            )
            .unwrap();
        assert!(duplicate_groups(&connection).is_err());
    }

    #[test]
    fn duplicate_diagnostics_accept_the_observed_mapping_missing_shape_only_when_equivalent() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE notification_source_errors(source_kind TEXT,source_key TEXT,error_code TEXT,error_message TEXT,updated_at TEXT); INSERT INTO notification_source_errors VALUES ('calendar_invitation','synthetic','mapping_missing','same','2026-01-01T00:00:00Z'),('calendar_invitation','synthetic','mapping_missing','same','2026-01-02T00:00:00Z');").unwrap();
        assert_eq!(
            duplicate_groups(&connection).unwrap()[0].older_rowids.len(),
            1
        );
        connection
            .execute(
                "UPDATE notification_source_errors SET error_message='different' WHERE rowid=1",
                [],
            )
            .unwrap();
        assert!(duplicate_groups(&connection).is_err());
    }

    #[test]
    fn duplicate_diagnostics_refuse_ambiguous_values_and_timestamps() {
        for (kind, code, message, first, second) in [
            (
                "task_reminder",
                "organizer_owned",
                "same",
                "2026-01-01T00:00:00Z",
                "2026-01-02T00:00:00Z",
            ),
            (
                "calendar_invitation",
                "other",
                "same",
                "2026-01-01T00:00:00Z",
                "2026-01-02T00:00:00Z",
            ),
            (
                "calendar_invitation",
                "organizer_owned",
                "different",
                "2026-01-01T00:00:00Z",
                "2026-01-02T00:00:00Z",
            ),
            (
                "calendar_invitation",
                "organizer_owned",
                "same",
                "not-a-time",
                "2026-01-02T00:00:00Z",
            ),
            (
                "calendar_invitation",
                "organizer_owned",
                "same",
                "2026-01-02T00:00:00Z",
                "2026-01-02T00:00:00Z",
            ),
        ] {
            let connection = Connection::open_in_memory().unwrap();
            connection.execute_batch("CREATE TABLE notification_source_errors(source_kind TEXT,source_key TEXT,error_code TEXT,error_message TEXT,updated_at TEXT);").unwrap();
            let (first_kind, first_code, first_message) = if kind == "task_reminder" {
                (kind, code, message)
            } else {
                ("calendar_invitation", "organizer_owned", "same")
            };
            connection
                .execute(
                    "INSERT INTO notification_source_errors VALUES(?1,'same-key',?2,?3,?4)",
                    [first_kind, first_code, first_message, first],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO notification_source_errors VALUES(?1,'same-key',?2,?3,?4)",
                    [kind, code, message, second],
                )
                .unwrap();
            assert!(
                duplicate_groups(&connection).is_err(),
                "{kind} {code} {message} {first} {second}"
            );
        }
    }

    #[test]
    fn physical_duplicate_refusals_do_not_issue_a_token_or_write() {
        for (sql, label) in [
            (
                "UPDATE notification_source_errors SET error_code='unknown' WHERE rowid=1",
                "unknown code",
            ),
            (
                "UPDATE notification_source_errors SET error_message='' WHERE rowid=1",
                "blank message",
            ),
            (
                "UPDATE notification_source_errors SET error_code='' WHERE rowid=1",
                "blank code",
            ),
            (
                "UPDATE notification_source_errors SET error_code='mapping_missing' WHERE rowid=1",
                "mixed code",
            ),
            (
                "UPDATE notification_source_errors SET error_message='different' WHERE rowid=1",
                "differing message",
            ),
            (
                "UPDATE notification_source_errors SET updated_at='not-a-time' WHERE rowid=1",
                "malformed timestamp",
            ),
            (
                "UPDATE notification_source_errors SET updated_at='2026-01-02T00:00:00Z' WHERE rowid=1",
                "tied timestamp",
            ),
        ] {
            let fixture = fixture();
            let path = damaged_notification_center(&fixture);
            let connection = Connection::open(&path).unwrap();
            connection.execute(sql, []).unwrap();
            drop(connection);
            let before = fs::read(&path).unwrap();
            let plans_before = plans().lock().unwrap().len();
            let error = prepare_notification_repair(fixture.root.path()).unwrap_err();
            assert!(matches!(
                error,
                JinError::OperationConflict { ref reason, .. }
                    if reason == "unsupported_duplicate_diagnostics"
            ), "{label}: {error}");
            assert_eq!(
                plans().lock().unwrap().len(),
                plans_before,
                "{label} must not store a confirmation token"
            );
            assert_eq!(fs::read(&path).unwrap(), before, "{label}");
        }
    }

    #[test]
    fn too_many_duplicate_groups_are_not_eligible() {
        let facts = Facts {
            schema: String::new(),
            tables: BTreeMap::new(),
            integrity: vec!["row 1 missing from index idx_notification_items_visible".into()],
            foreign_key_violations: 0,
            duplicate_groups: (0..MAX_DUPLICATE_GROUPS + 1)
                .map(|rowid| DuplicateGroup {
                    older_rowids: vec![rowid as i64],
                })
                .collect(),
            active_attempts: Vec::new(),
            action_pending_items: 0,
        };
        assert!(
            !eligible(
                &facts,
                None,
                RepairRecurrence {
                    state: RepairRecurrenceState::None,
                    repaired_at: None,
                    detected_at: None,
                },
                None,
            )
            .can_prepare_repair
        );
    }

    #[test]
    fn repairs_real_database_damage_with_a_verified_private_backup() {
        let fixture = fixture();
        let path = damaged_notification_center(&fixture);
        let report = crate::ops::database_health::inspect_deep(fixture.root.path()).unwrap();
        assert_eq!(
            report
                .stores
                .iter()
                .find(|store| store.id == super::super::DatabaseStoreId::NotificationCenter)
                .unwrap()
                .check
                .state,
            super::super::DatabaseCheckState::Attention
        );
        let token = repair_token(&fixture);
        let result = repair_notification_center(fixture.root.path(), &token).unwrap();
        let backup = result.backup_path.unwrap();
        assert!(backup.is_file());
        assert!(!backup.starts_with(fixture.root.path()));
        assert!(!integrity_findings(&read_connection(&backup).unwrap())
            .unwrap()
            .is_empty());
        let repaired = read_connection(&path).unwrap();
        assert!(integrity_findings(&repaired).unwrap().is_empty());
        assert_eq!(
            repaired
                .query_row("SELECT COUNT(*) FROM notification_items", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            repaired
                .query_row(
                    "SELECT COUNT(*) FROM notification_source_errors NOT INDEXED",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        assert_eq!(result.duplicate_diagnostics_removed, 1);
        fs::remove_file(backup).unwrap();
    }

    #[test]
    fn preserves_one_exact_queued_response_without_equating_revision_types() {
        let fixture = fixture();
        let path = damaged_notification_center_with_status(&fixture, "action_pending");
        let payload = r#"{"schemaVersion":1,"selfEmail":"self@example.test","responseStatus":"accepted","providerSubject":"subject"}"#;
        add_exact_queued_response_with_recurrence(&fixture, &path, payload, "master");
        let token = repair_token(&fixture);
        let result = repair_notification_center(fixture.root.path(), &token).unwrap();
        assert_eq!(result.queued_responses_preserved, 1);
        let notification = read_connection(&path).unwrap();
        assert_eq!(
            notification
                .query_row(
                    "SELECT state FROM notification_action_attempts",
                    [],
                    |row| row.get::<_, String>(0)
                )
                .unwrap(),
            "queued"
        );
        let sync = read_connection(&fixture.config.sync_dir().join("sync-state.sqlite")).unwrap();
        assert_eq!(
            sync.query_row("SELECT payload_json FROM sync_outbox_v2", [], |row| row
                .get::<_, String>(
                0
            ))
            .unwrap(),
            payload
        );
        assert_eq!(
            sync.query_row("SELECT canonical_revision FROM sync_outbox_v2", [], |row| {
                row.get::<_, String>(0)
            })
            .unwrap(),
            "canonical-bytes-revision"
        );
    }

    #[test]
    fn preserves_exact_queued_response_when_the_item_has_a_newer_needs_action_projection() {
        let fixture = fixture();
        let path = damaged_notification_center_with_newer_needs_action(&fixture);
        let payload = r#"{"schemaVersion":1,"selfEmail":"self@example.test","responseStatus":"accepted","providerSubject":"subject"}"#;
        add_exact_queued_response_with_recurrence(&fixture, &path, payload, "master");
        let before = read_connection(&path).unwrap();
        let item_digest = table_digest(&before, "notification_items").unwrap();
        let attempt_digest = table_digest(&before, "notification_action_attempts").unwrap();
        drop(before);

        let token = repair_token(&fixture);
        let result = repair_notification_center(fixture.root.path(), &token).unwrap();
        assert_eq!(result.queued_responses_preserved, 1);

        let after = read_connection(&path).unwrap();
        assert_eq!(
            table_digest(&after, "notification_items").unwrap(),
            item_digest
        );
        assert_eq!(
            table_digest(&after, "notification_action_attempts").unwrap(),
            attempt_digest
        );
    }

    #[test]
    fn refuses_newer_item_projection_that_changes_an_immutable_queue_identity() {
        let payload = r#"{"schemaVersion":1,"selfEmail":"self@example.test","responseStatus":"accepted","providerSubject":"subject"}"#;
        for mutation in [
            "account",
            "calendar",
            "canonical_event",
            "google_event",
            "self_email",
            "provider_subject",
            "schema_version",
            "auth_generation",
            "route_generation",
            "etag",
            "response_status",
            "malformed_json",
        ] {
            let fixture = fixture();
            let path = damaged_notification_center_with_newer_needs_action(&fixture);
            add_exact_queued_response_with_recurrence(&fixture, &path, payload, "master");
            let connection = Connection::open(&path).unwrap();
            let item_payload: String = connection
                .query_row(
                    "SELECT kind_payload_json FROM notification_items WHERE id='item'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            let replacement = if mutation == "malformed_json" {
                "not-json".to_string()
            } else {
                let mut item_payload = serde_json::from_str::<
                    crate::notification_center::NotificationPayload,
                >(&item_payload)
                .unwrap();
                let crate::notification_center::NotificationPayload::CalendarInvitation(invitation) =
                    &mut item_payload
                else {
                    panic!("fixture must contain an invitation");
                };
                match mutation {
                    "account" => invitation.account_id = "other-account".into(),
                    "calendar" => invitation.calendar_id = "other-calendar".into(),
                    "canonical_event" => invitation.canonical_event_id = "other-event".into(),
                    "google_event" => invitation.google_event_id = "other-provider-event".into(),
                    "self_email" => invitation.self_email = "other@example.test".into(),
                    "provider_subject" => invitation.provider_subject = "other-subject".into(),
                    "schema_version" => invitation.schema_version += 1,
                    "auth_generation" => invitation.auth_generation += 1,
                    "route_generation" => invitation.route_generation += 1,
                    "etag" => invitation.etag = "other-etag".into(),
                    "response_status" => invitation.provider_response_status = "declined".into(),
                    _ => unreachable!(),
                }
                serde_json::to_string(&item_payload).unwrap()
            };
            connection
                .execute(
                    "UPDATE notification_items SET kind_payload_json=?1 WHERE id='item'",
                    [replacement],
                )
                .unwrap();
            drop(connection);
            let before = fs::read(&path).unwrap();
            let plans_before = plans().lock().unwrap().len();
            let prepared = prepare_notification_repair(fixture.root.path()).unwrap();
            assert!(
                !prepared.availability.can_prepare_repair && prepared.confirmation_id.is_none(),
                "{mutation}"
            );
            assert_eq!(plans().lock().unwrap().len(), plans_before, "{mutation}");
            assert_eq!(fs::read(&path).unwrap(), before, "{mutation}");
        }
    }

    #[test]
    fn preserves_newer_needs_action_projection_when_responding_is_currently_disabled() {
        let fixture = fixture();
        let path = damaged_notification_center_with_newer_needs_action(&fixture);
        let payload = r#"{"schemaVersion":1,"selfEmail":"self@example.test","responseStatus":"accepted","providerSubject":"subject"}"#;
        add_exact_queued_response_with_recurrence(&fixture, &path, payload, "master");
        let connection = Connection::open(&path).unwrap();
        let item_payload: String = connection
            .query_row(
                "SELECT kind_payload_json FROM notification_items WHERE id='item'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let mut item_payload =
            serde_json::from_str::<crate::notification_center::NotificationPayload>(&item_payload)
                .unwrap();
        let crate::notification_center::NotificationPayload::CalendarInvitation(payload) =
            &mut item_payload
        else {
            panic!("fixture must contain an invitation");
        };
        payload.capabilities.can_respond = false;
        connection
            .execute(
                "UPDATE notification_items SET kind_payload_json=?1 WHERE id='item'",
                [serde_json::to_string(&item_payload).unwrap()],
            )
            .unwrap();
        drop(connection);

        let token = repair_token(&fixture);
        let result = repair_notification_center(fixture.root.path(), &token).unwrap();
        assert_eq!(result.queued_responses_preserved, 1);
    }

    #[test]
    fn refreshed_projection_drift_after_confirmation_refuses_before_repair() {
        let fixture = fixture();
        let path = damaged_notification_center_with_newer_needs_action(&fixture);
        let payload = r#"{"schemaVersion":1,"selfEmail":"self@example.test","responseStatus":"accepted","providerSubject":"subject"}"#;
        add_exact_queued_response_with_recurrence(&fixture, &path, payload, "master");
        let token = repair_token(&fixture);
        let connection = Connection::open(&path).unwrap();
        let payload_json: String = connection
            .query_row(
                "SELECT kind_payload_json FROM notification_items WHERE id='item'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let mut payload =
            serde_json::from_str::<crate::notification_center::NotificationPayload>(&payload_json)
                .unwrap();
        let crate::notification_center::NotificationPayload::CalendarInvitation(payload) =
            &mut payload
        else {
            panic!("fixture must contain an invitation");
        };
        payload.provider_response_status = "declined".into();
        connection
            .execute(
                "UPDATE notification_items SET kind_payload_json=?1 WHERE id='item'",
                [serde_json::to_string(&payload).unwrap()],
            )
            .unwrap();
        drop(connection);
        assert!(repair_notification_center(fixture.root.path(), &token).is_err());
    }

    #[test]
    fn refreshed_recurrence_target_requires_a_production_scope_shape() {
        let attempt = |scope: Option<&str>, key: &str, google_event_id: &str| ActiveAttempt {
            operation_id: "operation".into(),
            item_id: "item".into(),
            requested_action: "allow".into(),
            recurrence_scope: scope.map(str::to_owned),
            state: "queued".into(),
            provider: Some("google".into()),
            account_id: Some("account".into()),
            calendar_id: Some("calendar".into()),
            canonical_event_id: Some("event".into()),
            google_event_id: Some(google_event_id.into()),
            recurrence_key: Some(key.into()),
            source_revision: "old-etag".into(),
            auth_generation: Some(7),
            route_generation: Some(9),
            base_etag: Some("old-etag".into()),
            self_email: Some("self@example.test".into()),
            provider_subject: Some("subject".into()),
            created_at: "2026-01-01T00:00:00Z".into(),
        };
        use crate::notification_center::InvitationRecurrenceIdentity as Recurrence;

        assert!(matches_persisted_recurrence_target(
            &attempt(None, "master", "single"),
            &Recurrence::Single,
            "single"
        ));
        assert!(matches_persisted_recurrence_target(
            &attempt(Some("entire_series"), "master", "series"),
            &Recurrence::SeriesMaster {
                master_google_event_id: "series".into(),
            },
            "series"
        ));
        assert!(matches_persisted_recurrence_target(
            &attempt(Some("this_occurrence"), "2026-01-02T10:00:00Z", "instance"),
            &Recurrence::Instance {
                instance_google_event_id: "instance".into(),
                recurring_event_id: "series".into(),
                original_start: "2026-01-02T10:00:00Z".into(),
                original_start_tzid: None,
            },
            "instance"
        ));
        assert!(!matches_persisted_recurrence_target(
            &attempt(None, "master", "series"),
            &Recurrence::SeriesMaster {
                master_google_event_id: "series".into(),
            },
            "series"
        ));
        assert!(!matches_persisted_recurrence_target(
            &attempt(Some("entire_series"), "master", "series"),
            &Recurrence::Instance {
                instance_google_event_id: "instance".into(),
                recurring_event_id: "series".into(),
                original_start: "2026-01-02T10:00:00Z".into(),
                original_start_tzid: None,
            },
            "instance"
        ));
        assert!(!matches_persisted_recurrence_target(
            &attempt(Some("this_occurrence"), "other-start", "instance"),
            &Recurrence::Instance {
                instance_google_event_id: "instance".into(),
                recurring_event_id: "series".into(),
                original_start: "2026-01-02T10:00:00Z".into(),
                original_start_tzid: None,
            },
            "instance"
        ));
        assert!(!matches_persisted_recurrence_target(
            &attempt(Some("this_occurrence"), "2026-01-02T10:00:00Z", "instance"),
            &Recurrence::Instance {
                instance_google_event_id: "other-instance".into(),
                recurring_event_id: "".into(),
                original_start: "".into(),
                original_start_tzid: None,
            },
            "other-instance"
        ));
    }

    #[test]
    fn refuses_queued_response_with_a_semantically_drifting_payload() {
        let fixture = fixture();
        let path = damaged_notification_center_with_status(&fixture, "action_pending");
        add_exact_queued_response(
            &fixture,
            &path,
            r#"{"schemaVersion":1,"selfEmail":"self@example.test","responseStatus":"declined","providerSubject":"subject"}"#,
        );
        let prepared = prepare_notification_repair(fixture.root.path()).unwrap();
        assert!(!prepared.availability.can_prepare_repair);
        assert_eq!(prepared.availability.queued_response_count, 0);
        assert!(!prepared.availability.pending_recovery);
        assert_eq!(
            prepared.availability.recurrence.state,
            RepairRecurrenceState::None
        );
    }

    #[test]
    fn refuses_each_ambiguous_or_claimed_queued_pair_shape() {
        let payload = r#"{"schemaVersion":1,"selfEmail":"self@example.test","responseStatus":"accepted","providerSubject":"subject"}"#;
        for mutation in [
            "UPDATE sync_outbox_v2 SET state='sending'",
            "UPDATE sync_outbox_v2 SET pause_reason='manual'",
            "UPDATE sync_outbox_v2 SET reviewed=1",
            "UPDATE sync_outbox_v2 SET attempts=1",
            "UPDATE sync_outbox_v2 SET operation_id='other'",
            "UPDATE sync_outbox_v2 SET google_event_id=''",
            "UPDATE sync_outbox_v2 SET provider='other'",
            "UPDATE sync_outbox_v2 SET base_etag=NULL",
        ] {
            let fixture = fixture();
            let path = damaged_notification_center_with_status(&fixture, "action_pending");
            add_exact_queued_response(&fixture, &path, payload);
            let sync =
                Connection::open(fixture.config.sync_dir().join("sync-state.sqlite")).unwrap();
            sync.execute(mutation, []).unwrap();
            drop(sync);
            assert!(
                !prepare_notification_repair(fixture.root.path())
                    .unwrap()
                    .availability
                    .can_prepare_repair,
                "{mutation}"
            );
        }
    }

    #[test]
    fn refuses_an_orphaned_action_pending_item() {
        let fixture = fixture();
        damaged_notification_center_with_status(&fixture, "action_pending");
        let prepared = prepare_notification_repair(fixture.root.path()).unwrap();
        assert!(!prepared.availability.can_prepare_repair);
        assert!(!prepared.availability.pending_recovery);
    }

    #[test]
    fn ignores_malformed_or_empty_receipts() {
        let fixture = fixture();
        let path = damaged_notification_center(&fixture);
        let base = receipt_base().unwrap();
        fs::create_dir_all(&base).unwrap();
        fs::write(receipt_path(fixture.root.path()).unwrap(), b"not a receipt").unwrap();
        assert_eq!(
            recurrence(fixture.root.path(), &read_connection(&path).unwrap()).state,
            RepairRecurrenceState::Unavailable
        );
        fs::write(receipt_path(fixture.root.path()).unwrap(), br#"{"version":1,"workspace":"foreign","repaired_at":"2026-01-01T00:00:00Z","contract":"notification-center-index-v1","removed":0,"backup":"","fingerprints":[]}"#).unwrap();
        assert_eq!(
            recurrence(fixture.root.path(), &read_connection(&path).unwrap()).state,
            RepairRecurrenceState::Unavailable
        );
    }

    #[test]
    fn records_and_detects_a_returned_diagnostic_without_storing_its_content() {
        let fixture = fixture();
        let path = damaged_notification_center(&fixture);
        let token = repair_token(&fixture);
        let result = repair_notification_center(fixture.root.path(), &token).unwrap();
        assert!(result.recurrence_receipt_recorded);

        let receipt = receipt_path(fixture.root.path()).unwrap();
        let receipt_text = fs::read_to_string(receipt).unwrap();
        assert!(!receipt_text.contains("Same diagnostic"));
        assert!(!receipt_text.contains("invite"));

        let live = Connection::open(&path).unwrap();
        live.execute("DELETE FROM notification_source_errors", [])
            .unwrap();
        live.execute(
            "INSERT INTO notification_source_errors VALUES('calendar_invitation','invite','organizer_owned','Same diagnostic','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        drop(live);
        let live = read_connection(&path).unwrap();
        let recurrence = recurrence(fixture.root.path(), &live);
        assert_eq!(recurrence.state, RepairRecurrenceState::Returned);
        assert!(recurrence.repaired_at.is_some());
        assert!(recurrence.detected_at.is_some());
    }

    #[test]
    fn refuses_a_stale_plan_without_mutating_the_damaged_database() {
        let fixture = fixture();
        let path = damaged_notification_center(&fixture);
        let token = repair_token(&fixture);
        let connection = Connection::open(&path).unwrap();
        connection
            .execute(
                "INSERT INTO notification_center_meta VALUES('drift','1')",
                [],
            )
            .unwrap();
        drop(connection);
        assert!(repair_notification_center(fixture.root.path(), &token).is_err());
        let connection = read_connection(&path).unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM notification_source_errors NOT INDEXED",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            2
        );
        assert!(!integrity_findings(&connection).unwrap().is_empty());
    }

    #[test]
    fn refuses_pending_action_or_sync_work_before_confirmation() {
        {
            let fixture = fixture();
            let path = damaged_notification_center(&fixture);
            let connection = Connection::open(&path).unwrap();
            connection
                .execute(
                    "INSERT INTO notification_action_attempts(operation_id,item_id,requested_action,state,intent_hash,source_revision,created_at,updated_at) VALUES('action','item','allow','queued','intent','revision','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                    [],
                )
                .unwrap();
            drop(connection);
            assert!(
                !prepare_notification_repair(fixture.root.path())
                    .unwrap()
                    .availability
                    .can_prepare_repair
            );
        }

        let fixture = fixture();
        damaged_notification_center(&fixture);
        fs::create_dir_all(fixture.config.sync_dir()).unwrap();
        let sync = Connection::open(fixture.config.sync_dir().join("sync-state.sqlite")).unwrap();
        sync.execute_batch("CREATE TABLE sync_outbox_v2(state TEXT); INSERT INTO sync_outbox_v2 VALUES('pending');").unwrap();
        drop(sync);
        assert!(
            !prepare_notification_repair(fixture.root.path())
                .unwrap()
                .availability
                .can_prepare_repair
        );
    }

    #[test]
    fn rejects_sync_work_added_after_confirmation_before_any_repair_write() {
        let fixture = fixture();
        let path = damaged_notification_center(&fixture);
        fs::create_dir_all(fixture.config.sync_dir()).unwrap();
        let sync_path = fixture.config.sync_dir().join("sync-state.sqlite");
        let sync = Connection::open(&sync_path).unwrap();
        sync.execute_batch("CREATE TABLE sync_outbox_v2(state TEXT);")
            .unwrap();
        drop(sync);
        let token = repair_token(&fixture);
        let sync = Connection::open(&sync_path).unwrap();
        sync.execute("INSERT INTO sync_outbox_v2 VALUES('pending')", [])
            .unwrap();
        drop(sync);
        assert!(repair_notification_center(fixture.root.path(), &token).is_err());
        let connection = read_connection(&path).unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM notification_source_errors NOT INDEXED",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            2
        );
    }

    #[test]
    fn refuses_when_an_existing_sync_store_has_a_writer_reservation() {
        let fixture = fixture();
        let path = damaged_notification_center(&fixture);
        fs::create_dir_all(fixture.config.sync_dir()).unwrap();
        let sync_path = fixture.config.sync_dir().join("sync-state.sqlite");
        let sync = Connection::open(&sync_path).unwrap();
        sync.execute_batch("CREATE TABLE sync_outbox_v2(state TEXT);")
            .unwrap();
        let token = repair_token(&fixture);
        sync.execute_batch("BEGIN EXCLUSIVE;").unwrap();
        assert!(repair_notification_center(fixture.root.path(), &token).is_err());
        sync.execute_batch("ROLLBACK").unwrap();
        let connection = read_connection(&path).unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM notification_source_errors NOT INDEXED",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            2
        );
    }

    #[test]
    fn rollback_keeps_damaged_rows_for_each_repair_failure_boundary() {
        for point in [
            "before_backup_directory",
            "after_backup_directory",
            "after_backup_copy",
            "after_backup_verification",
            "after_backup",
            "after_delete",
            "after_reindex",
            "before_validation",
        ] {
            let fixture = fixture();
            let path = damaged_notification_center(&fixture);
            let token = repair_token(&fixture);
            REPAIR_FAILPOINT.with(|configured| configured.set(Some(point)));
            assert!(
                repair_notification_center(fixture.root.path(), &token).is_err(),
                "{point}"
            );
            let connection = read_connection(&path).unwrap();
            assert_eq!(
                connection
                    .query_row(
                        "SELECT COUNT(*) FROM notification_source_errors NOT INDEXED",
                        [],
                        |row| row.get::<_, i64>(0)
                    )
                    .unwrap(),
                2,
                "{point}"
            );
            assert!(
                !integrity_findings(&connection).unwrap().is_empty(),
                "{point}"
            );
        }
    }
}
