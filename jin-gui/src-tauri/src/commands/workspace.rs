//! Provider-neutral workspace health commands.
//!
//! A file provider owns replication. Jin only reports facts it can verify from
//! the selected workspace and never infers whether an external service has
//! uploaded a change.

use std::path::Path;

use chrono::{SecondsFormat, Utc};
use serde::Serialize;

use crate::error::JinErrorDto;
use crate::state::{AppState, CalendarSyncActivity, CalendarSyncKind, CalendarSyncLease};

use super::migration_switch::{self, CompletedMigrationProof};
use super::sync_cmd::calendar_sync_in_progress_error;

pub type DatabaseHealthReportDto = jin_core::ops::database_health::DatabaseHealthReport;

fn sanitize_database_health_error(error: JinErrorDto) -> JinErrorDto {
    let reason = match error.details.as_ref() {
        Some(crate::error::JinErrorDetails::OperationConflict { reason, .. })
        | Some(crate::error::JinErrorDetails::OperationBlocked { reason, .. }) => reason.as_str(),
        _ => "",
    };
    let (kind, message, retriable) = match reason {
        "confirmation_expired" | "repair_plan_stale" => (
            "integrity",
            "The repair details expired or changed. Run the full check again.",
            false,
        ),
        "database_busy" | "sync_database_busy" | "index_in_use" | "calendar_sync_in_progress" => (
            "busy",
            "Jin is using local calendar data. Wait for that work to finish, then try again.",
            true,
        ),
        "backup_verification_failed" | "post_repair_validation_failed" => (
            "integrity",
            "Jin stopped before completing the repair. Keep the original database and contact support with the health report.",
            false,
        ),
        "pending_notification_work" | "active_notification_attempts" => (
            "busy",
            "Notification work is still pending. Wait for it to finish, then run the full check again.",
            true,
        ),
        "migration_active_operational_work" | "migration_operational_state_unavailable" => (
            "busy",
            "Jin found local work that must be resolved before moving this workspace.",
            false,
        ),
        "migration_destination_not_empty" | "migration_destination_overlaps_source" | "migration_path_alias" => (
            "integrity",
            "Choose a new empty folder outside the current workspace, then preview again.",
            false,
        ),
        "migration_insufficient_space" => (
            "integrity",
            "The selected disk does not have enough verified free space for a safe copy. Free space or choose another folder, then preview again.",
            false,
        ),
        "migration_source_became_portable" => (
            "integrity",
            "This workspace changed storage mode. Review the workspace again before migrating.",
            false,
        ),
        "migration_runtime_unavailable" => (
            "integrity",
            "The files were verified and copied, but Jin could not prepare the local index. Your original workspace is still selected.",
            false,
        ),
        "migration_plan_stale" | "migration_source_changed" | "migration_manifest_mismatch" => (
            "integrity",
            "The workspace or selected folder changed. Review the migration preview again.",
            false,
        ),
        _ => (
            "integrity",
            "Jin could not complete this database action safely. Keep the original database and copy the health report for support.",
            false,
        ),
    };
    JinErrorDto {
        code: error.code,
        kind: kind.to_string(),
        message: message.to_string(),
        retriable,
        details: None,
    }
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseRepairResultDto {
    pub repaired: bool,
    pub duplicate_diagnostics_removed: u32,
    pub backup_location: Option<String>,
    pub backup_created_at: Option<String>,
    pub queued_responses_preserved: u32,
    pub recurrence_receipt_recorded: bool,
    pub validation: DatabaseRepairValidationDto,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseRepairValidationDto {
    pub integrity_ok: bool,
    pub foreign_key_violations: u32,
}

pub type DatabaseIndexRebuildResultDto = jin_core::ops::database_health::DatabaseIndexRebuildResult;

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct WorkspaceConflictDto {
    pub kind: String,
    pub id: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct WorkspaceStatusDto {
    pub status: String,
    pub portable: bool,
    pub root_path: String,
    pub recovery_path: String,
    pub checked_at: String,
    pub canonical_file_count: usize,
    pub conflicts: Vec<WorkspaceConflictDto>,
    pub message: Option<String>,
}

fn relative_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

pub fn workspace_status_fn(root: &Path) -> Result<WorkspaceStatusDto, JinErrorDto> {
    let config = jin_core::Config::load(root).map_err(JinErrorDto::from)?;
    let missing_required_dirs = ["notes", "tasks", "events"]
        .into_iter()
        .filter(|name| !root.join(name).is_dir())
        .collect::<Vec<_>>();
    if !missing_required_dirs.is_empty() {
        return Ok(WorkspaceStatusDto {
            status: "attention".to_string(),
            portable: jin_core::workspace::is_shared(root),
            root_path: root.display().to_string(),
            recovery_path: config.jin_dir().join("history").display().to_string(),
            checked_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
            canonical_file_count: 0,
            conflicts: Vec::new(),
            message: Some(format!(
                "Workspace files are unavailable because {} is missing. Let your provider finish restoring it, then check again. Jin did not refresh its local view.",
                missing_required_dirs.join(", ")
            )),
        });
    }
    let (files, duplicate_identities) =
        jin_core::store::canonical_scan::inspect_identities(root).map_err(JinErrorDto::from)?;
    let conflicts = duplicate_identities
        .into_iter()
        .map(|conflict| WorkspaceConflictDto {
            kind: conflict.kind.to_string(),
            id: conflict.id,
            paths: conflict
                .paths
                .iter()
                .map(|path| relative_path(root, path))
                .collect(),
        })
        .collect::<Vec<_>>();
    let message = (!conflicts.is_empty()).then(|| "Jin found two files with the same identity. Both versions are preserved. Review the listed files in your workspace, then check again.".to_string());
    Ok(WorkspaceStatusDto {
        status: if conflicts.is_empty() {
            "ready"
        } else {
            "attention"
        }
        .to_string(),
        portable: jin_core::workspace::is_shared(root),
        root_path: root.display().to_string(),
        recovery_path: config.jin_dir().join("history").display().to_string(),
        checked_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
        canonical_file_count: files.len(),
        conflicts,
        message,
    })
}

pub fn refresh_workspace_projection_fn(root: &Path) -> Result<WorkspaceStatusDto, JinErrorDto> {
    let status = workspace_status_fn(root)?;
    if status.status == "attention" {
        return Ok(status);
    }
    jin_core::ops::api::refresh(root).map_err(JinErrorDto::from)?;
    workspace_status_fn(root)
}

/// Return quick read-only storage facts. It never creates a database, runs a
/// migration, or changes the selected workspace.
pub fn database_health_fn(root: &Path) -> Result<DatabaseHealthReportDto, JinErrorDto> {
    jin_core::ops::database_health::inspect(root)
        .map_err(JinErrorDto::from)
        .map_err(sanitize_database_health_error)
}

/// Run the optional full SQLite consistency checks. Each database reports its
/// own availability so a damaged local store cannot hide the others.
pub fn check_database_health_fn(root: &Path) -> Result<DatabaseHealthReportDto, JinErrorDto> {
    jin_core::ops::database_health::inspect_deep(root)
        .map_err(JinErrorDto::from)
        .map_err(sanitize_database_health_error)
}

/// Repair only the bounded Notification Center condition prepared by a recent
/// full health check. The core confirmation token is opaque, root-bound, and
/// single-use; the bridge intentionally does not disclose its private backup
/// filesystem path.
pub fn repair_notification_center_fn(
    root: &Path,
    confirmation_id: &str,
) -> Result<DatabaseRepairResultDto, JinErrorDto> {
    let result = jin_core::ops::database_health::notification_repair::repair_notification_center(
        root,
        confirmation_id,
    )
    .map_err(JinErrorDto::from)
    .map_err(sanitize_database_health_error)?;
    Ok(DatabaseRepairResultDto {
        repaired: result.repaired,
        duplicate_diagnostics_removed: result.duplicate_diagnostics_removed,
        backup_location: result
            .backup_path
            .map(|_| "Jin's private local recovery folder".to_string()),
        backup_created_at: result.backup_created_at,
        queued_responses_preserved: result.queued_responses_preserved,
        recurrence_receipt_recorded: result.recurrence_receipt_recorded,
        validation: DatabaseRepairValidationDto {
            integrity_ok: result.validation.integrity_ok,
            foreign_key_violations: result.validation.foreign_key_violations,
        },
    })
}

pub type PortableMigrationPreviewDto =
    jin_core::ops::database_health::migration::PortableMigrationPreview;
pub type PortableMigrationResultDto =
    jin_core::ops::database_health::migration::PortableMigrationResult;

pub fn preview_portable_migration_fn(
    root: &Path,
    destination: &Path,
) -> Result<PortableMigrationPreviewDto, JinErrorDto> {
    jin_core::ops::database_health::migration::preview_portable_migration(root, destination)
        .map_err(JinErrorDto::from)
        .map_err(sanitize_database_health_error)
}

pub fn migrate_to_portable_workspace_fn(
    root: &Path,
    destination: &Path,
    confirmation_id: &str,
) -> Result<PortableMigrationResultDto, JinErrorDto> {
    jin_core::ops::database_health::migration::migrate_to_portable_workspace(
        root,
        destination,
        confirmation_id,
    )
    .map_err(JinErrorDto::from)
    .map_err(sanitize_database_health_error)
}

fn begin_notification_repair_lease<R: tauri::Runtime>(
    activity: &CalendarSyncActivity,
    app: tauri::AppHandle<R>,
) -> Result<CalendarSyncLease<R>, JinErrorDto> {
    activity
        .try_begin(app, CalendarSyncKind::Manual)
        .ok_or_else(calendar_sync_in_progress_error)
}

/// Rebuild Jin's derived search projection only after canonical workspace
/// identities have been checked. It never invokes the normal refresh path,
/// which can perform canonical recovery work.
pub fn rebuild_database_index_fn(
    root: &Path,
) -> Result<DatabaseIndexRebuildResultDto, JinErrorDto> {
    let status = workspace_status_fn(root)?;
    if status.status != "ready" {
        return Err(jin_core::JinError::OperationConflict {
            operation_id: "database-index-rebuild".to_string(),
            reason: "workspace_requires_attention".to_string(),
        }
        .into());
    }
    jin_core::ops::database_health::rebuild_index(root)
        .map_err(JinErrorDto::from)
        .map_err(sanitize_database_health_error)
}

#[tauri::command]
pub async fn workspace_status(
    state: tauri::State<'_, AppState>,
) -> Result<WorkspaceStatusDto, JinErrorDto> {
    let root = state.root.clone();
    super::blocking::run("workspace check", move || workspace_status_fn(&root)).await
}

#[tauri::command]
pub async fn refresh_workspace_projection(
    state: tauri::State<'_, AppState>,
) -> Result<WorkspaceStatusDto, JinErrorDto> {
    let root = state.root.clone();
    super::blocking::run("refresh workspace projection", move || {
        refresh_workspace_projection_fn(&root)
    })
    .await
}

#[tauri::command]
pub async fn database_health(
    state: tauri::State<'_, AppState>,
) -> Result<DatabaseHealthReportDto, JinErrorDto> {
    let root = state.root.clone();
    super::blocking::run("database health overview", move || {
        database_health_fn(&root)
    })
    .await
}

#[tauri::command]
pub async fn check_database_health(
    state: tauri::State<'_, AppState>,
) -> Result<DatabaseHealthReportDto, JinErrorDto> {
    let root = state.root.clone();
    super::blocking::run("database health check", move || {
        check_database_health_fn(&root)
    })
    .await
}

#[tauri::command]
pub async fn repair_notification_center<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: tauri::State<'_, AppState>,
    confirmation_id: String,
) -> Result<DatabaseRepairResultDto, JinErrorDto> {
    let activity = state.calendar_sync_activity.clone();
    let lease = begin_notification_repair_lease(&activity, app)?;
    let root = state.root.clone();
    super::blocking::run("repair notification center", move || {
        let result = repair_notification_center_fn(&root, &confirmation_id);
        lease.finish();
        result
    })
    .await
}

#[tauri::command]
pub async fn rebuild_database_index(
    state: tauri::State<'_, AppState>,
) -> Result<DatabaseIndexRebuildResultDto, JinErrorDto> {
    let root = state.root.clone();
    super::blocking::run("rebuild local search index", move || {
        rebuild_database_index_fn(&root)
    })
    .await
}

#[tauri::command]
pub async fn preview_portable_migration(
    state: tauri::State<'_, AppState>,
    destination: String,
) -> Result<PortableMigrationPreviewDto, JinErrorDto> {
    let root = state.root.clone();
    super::blocking::run("preview portable migration", move || {
        preview_portable_migration_fn(&root, Path::new(&destination))
    })
    .await
}

#[tauri::command]
pub async fn migrate_to_portable_workspace<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: tauri::State<'_, AppState>,
    destination: String,
    confirmation_id: String,
) -> Result<PortableMigrationResultDto, JinErrorDto> {
    let activity = state.calendar_sync_activity.clone();
    let lease = begin_notification_repair_lease(&activity, app)?;
    let root = state.root.clone();
    super::blocking::run("migrate portable workspace", move || {
        let result =
            migrate_to_portable_workspace_fn(&root, Path::new(&destination), &confirmation_id);
        if result.is_ok() {
            let source = root
                .canonicalize()
                .map_err(|error| JinErrorDto::from(jin_core::JinError::Io(error)))?;
            let destination = Path::new(&destination)
                .canonicalize()
                .map_err(|error| JinErrorDto::from(jin_core::JinError::Io(error)))?;
            let (source_manifest, _) = jin_core::ops::export::canonical_inventory(&source)
                .map_err(JinErrorDto::from)
                .map_err(sanitize_database_health_error)?;
            let (destination_manifest, _) =
                jin_core::ops::export::canonical_inventory(&destination)
                    .map_err(JinErrorDto::from)
                    .map_err(sanitize_database_health_error)?;
            let portable_workspace_marker =
                std::fs::read(jin_core::Config::portable_workspace_path(&destination))
                    .map_err(|error| JinErrorDto::from(jin_core::JinError::Io(error)))?;
            migration_switch::record(CompletedMigrationProof {
                source,
                destination,
                source_manifest,
                destination_manifest,
                portable_workspace_marker,
                created: std::time::Instant::now(),
            });
        }
        lease.finish();
        result
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use jin_core::ops;
    use jin_core::ops::notes::{create_note, CreateNoteParams};

    #[test]
    fn database_health_errors_do_not_expose_paths_or_sql_to_the_browser() {
        let sanitized = sanitize_database_health_error(JinErrorDto {
            code: 7,
            kind: "integrity".to_string(),
            message: "/private/vault/.jin/notification-center.sqlite: malformed; SELECT secret"
                .to_string(),
            retriable: false,
            details: Some(crate::error::JinErrorDetails::OperationConflict {
                operation_id: "database-repair".to_string(),
                reason: "repair_plan_stale".to_string(),
            }),
        });
        assert_eq!(
            sanitized.message,
            "The repair details expired or changed. Run the full check again."
        );
        assert!(!sanitized.message.contains("/private"));
        assert!(!sanitized.message.contains("SELECT"));
        assert!(sanitized.details.is_none());
    }

    #[test]
    fn migration_space_error_is_actionable_and_redacted() {
        let sanitized = sanitize_database_health_error(JinErrorDto {
            code: 7,
            kind: "integrity".to_string(),
            message: "/private/selected-volume has no space".to_string(),
            retriable: false,
            details: Some(crate::error::JinErrorDetails::OperationConflict {
                operation_id: "portable-migration".to_string(),
                reason: "migration_insufficient_space".to_string(),
            }),
        });
        assert_eq!(sanitized.kind, "integrity");
        assert!(sanitized.message.contains("free space"));
        assert!(!sanitized.message.contains("/private"));
        assert!(sanitized.details.is_none());
    }

    #[test]
    fn notification_repair_refuses_when_calendar_activity_already_has_the_lease() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let activity = CalendarSyncActivity::default();
        let existing = activity
            .try_begin(app.handle().clone(), CalendarSyncKind::Manual)
            .unwrap();

        let error = begin_notification_repair_lease(&activity, app.handle().clone())
            .err()
            .expect("a calendar activity lease must block repair");
        assert_eq!(error.kind, "busy");
        assert_eq!(error.message, "calendar_sync_in_progress");
        drop(existing);
    }

    #[test]
    fn reports_duplicate_workspace_files_and_pauses_refresh_without_replacing_them() {
        let workspace = tempfile::tempdir().unwrap();
        ops::init(workspace.path()).unwrap();
        let note = create_note(
            &workspace.path().join("notes"),
            CreateNoteParams {
                title: "Original".to_string(),
                body: "Keep this text".to_string(),
                tags: vec![],
                folder: String::new(),
            },
        )
        .unwrap();
        let original =
            jin_core::store::fs::find_note_path(&workspace.path().join("notes"), note.id())
                .unwrap();
        let duplicate = workspace.path().join("notes/provider-conflict.md");
        std::fs::copy(&original, &duplicate).unwrap();
        let before_original = std::fs::read(&original).unwrap();
        let before_duplicate = std::fs::read(&duplicate).unwrap();

        let status = workspace_status_fn(workspace.path()).unwrap();
        assert_eq!(status.status, "attention");
        assert_eq!(status.canonical_file_count, 2);
        assert_eq!(status.conflicts.len(), 1);
        assert_eq!(status.conflicts[0].paths.len(), 2);
        assert!(status.conflicts[0]
            .paths
            .iter()
            .all(|path| path.starts_with("notes/")));

        let paused = refresh_workspace_projection_fn(workspace.path()).unwrap();
        assert_eq!(paused.status, "attention");
        assert_eq!(std::fs::read(&original).unwrap(), before_original);
        assert_eq!(std::fs::read(&duplicate).unwrap(), before_duplicate);
    }

    #[test]
    fn reports_healthy_local_workspace_and_refreshes_projection() {
        let workspace = tempfile::tempdir().unwrap();
        ops::init(workspace.path()).unwrap();
        let status = refresh_workspace_projection_fn(workspace.path()).unwrap();
        assert_eq!(status.status, "ready");
        assert!(status.conflicts.is_empty());
        assert!(!status.checked_at.is_empty());
    }

    #[test]
    fn pauses_refresh_when_a_required_workspace_folder_is_missing() {
        let workspace = tempfile::tempdir().unwrap();
        ops::init(workspace.path()).unwrap();
        std::fs::remove_dir(workspace.path().join("events")).unwrap();
        let status = refresh_workspace_projection_fn(workspace.path()).unwrap();
        assert_eq!(status.status, "attention");
        assert!(status.message.unwrap().contains("events"));
    }

    #[test]
    fn reports_missing_runtime_databases_without_creating_them() {
        let workspace = tempfile::tempdir().unwrap();
        ops::init(workspace.path()).unwrap();
        let report = database_health_fn(workspace.path()).unwrap();

        assert_eq!(report.stores.len(), 4);
        let notification = report
            .stores
            .iter()
            .find(|store| {
                store.id == jin_core::ops::database_health::DatabaseStoreId::NotificationCenter
            })
            .unwrap();
        let reminders = report
            .stores
            .iter()
            .find(|store| {
                store.id == jin_core::ops::database_health::DatabaseStoreId::ReminderState
            })
            .unwrap();
        assert_eq!(
            notification.presence,
            jin_core::ops::database_health::DatabasePresence::Missing
        );
        assert_eq!(
            reminders.presence,
            jin_core::ops::database_health::DatabasePresence::Missing
        );
    }

    #[test]
    fn serializes_database_health_with_camel_case_nested_fields() {
        let workspace = tempfile::tempdir().unwrap();
        ops::init(workspace.path()).unwrap();
        let report = database_health_fn(workspace.path()).unwrap();
        let value = serde_json::to_value(report).unwrap();

        assert!(value.get("scannedAt").is_some());
        assert!(value.get("storageMode").is_some());
        let store = value["stores"].as_array().unwrap().first().unwrap();
        assert!(store.get("runtimeScope").is_some());
        assert!(store["bytes"].get("pageSizeBytes").is_none());
        assert!(store["check"].get("integrityIssueCount").is_some());
        assert!(store["repair"].get("canPrepareRepair").is_some());
        assert!(store["repair"].get("duplicateDiagnostics").is_some());
        assert!(store["repair"].get("confirmationId").is_some());
        assert!(store.get("runtime_scope").is_none());
    }

    #[test]
    fn portable_migration_preview_does_not_create_selected_folder() {
        let workspace = tempfile::tempdir().unwrap();
        let destination_parent = tempfile::tempdir().unwrap();
        ops::init(workspace.path()).unwrap();
        let destination = destination_parent.path().join("portable-preview-only");

        let preview = preview_portable_migration_fn(workspace.path(), &destination).unwrap();

        assert!(preview.can_prepare_migration);
        assert!(!destination.exists());
        assert!(preview.confirmation_id.is_some());
    }
}
