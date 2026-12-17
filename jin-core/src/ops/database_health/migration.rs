//! Verified, one-way migration from a legacy workspace to a portable root.
//!
//! This deliberately goes through the export manifest rather than copying a
//! vault directory.  In particular, no SQLite database, credential, outbox,
//! audit journal, or recovery receipt can cross this boundary.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use chrono::{SecondsFormat, Utc};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::ops::export::{self, ExportManifest};
use crate::{Config, JinError, Result};

const PLAN_TTL: Duration = Duration::from_secs(10 * 60);
const AUDIT_PATH: &str = ".jin/sync/audit.jsonl";
const MIGRATION_HEADROOM_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortableMigrationPreview {
    pub source_mode: PortableMigrationSourceMode,
    pub destination_label: String,
    pub can_prepare_migration: bool,
    pub reason: Option<String>,
    pub canonical: CanonicalMigrationCounts,
    pub excluded_operational: Vec<String>,
    pub source_preserved: bool,
    pub credentials_need_reconnect: bool,
    pub external_sync_pause_required: bool,
    pub confirmation_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PortableMigrationSourceMode {
    Legacy,
    Portable,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalMigrationCounts {
    pub notes: usize,
    pub tasks: usize,
    pub events: usize,
    pub lists: usize,
    pub tags: usize,
    pub collections: usize,
    pub attachments: usize,
    pub files: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortableMigrationResult {
    pub migrated: bool,
    pub restart_required: bool,
    pub canonical_files: usize,
    pub credentials_need_reconnect: bool,
    pub completed_at: String,
}

#[derive(Clone)]
struct MigrationPlan {
    root: PathBuf,
    destination: PathBuf,
    manifest: ExportManifest,
    created: Instant,
}
static PLANS: OnceLock<Mutex<BTreeMap<String, MigrationPlan>>> = OnceLock::new();
fn plans() -> &'static Mutex<BTreeMap<String, MigrationPlan>> {
    PLANS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn conflict(reason: &str) -> JinError {
    JinError::OperationConflict {
        operation_id: "portable-migration".into(),
        reason: reason.into(),
    }
}

// The migration has five observable mutation boundaries.  Test-only
// failpoints exercise their cleanup and source-preservation contracts without
// putting a runtime switch in the product build.
#[cfg(test)]
thread_local! {
    static FAILPOINT: std::cell::RefCell<Option<&'static str>> = const { std::cell::RefCell::new(None) };
    static LAST_STAGE: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn failpoint(point: &'static str) -> Result<()> {
    if FAILPOINT.with(|active| active.borrow().is_some_and(|active| active == point)) {
        return Err(conflict("migration_test_failpoint"));
    }
    Ok(())
}

#[cfg(not(test))]
fn failpoint(_point: &'static str) -> Result<()> {
    Ok(())
}

#[cfg(test)]
fn record_stage(path: &Path) {
    LAST_STAGE.with(|stage| *stage.borrow_mut() = Some(path.to_path_buf()));
}

#[cfg(not(test))]
fn record_stage(_path: &Path) {}

fn resolved(path: &Path) -> Result<PathBuf> {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    let mut tail = Vec::new();
    let mut cursor = absolute.as_path();
    while !cursor.exists() {
        let Some(name) = cursor.file_name() else {
            break;
        };
        tail.push(name.to_os_string());
        cursor = cursor
            .parent()
            .ok_or_else(|| JinError::InvalidInput("migration path has no parent".into()))?;
    }
    let meta = fs::symlink_metadata(cursor)?;
    if meta.file_type().is_symlink() {
        return Err(conflict("migration_path_alias"));
    }
    let mut answer = cursor.canonicalize()?;
    for part in tail.iter().rev() {
        answer.push(part);
    }
    Ok(answer)
}

fn validate_destination(root: &Path, destination: &Path) -> Result<PathBuf> {
    let source = resolved(root)?;
    let destination = resolved(destination)?;
    if source == destination || source.starts_with(&destination) || destination.starts_with(&source)
    {
        return Err(conflict("migration_destination_overlaps_source"));
    }
    if destination.exists() {
        let meta = fs::symlink_metadata(&destination)?;
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(conflict("migration_destination_not_empty"));
        }
        if fs::read_dir(&destination)?.next().is_some() {
            return Err(conflict("migration_destination_not_empty"));
        }
    }
    Ok(destination)
}

/// Require room for a private canonical staging copy, the portable destination,
/// and the small local projection created during initialization.
fn ensure_space(destination: &Path, manifest: &ExportManifest) -> Result<()> {
    let required = manifest
        .files
        .iter()
        .try_fold(MIGRATION_HEADROOM_BYTES, |total, file| {
            total.checked_add(file.size.saturating_mul(2))
        })
        .ok_or_else(|| conflict("migration_insufficient_space"))?;
    #[cfg(unix)]
    {
        let parent = destination
            .parent()
            .ok_or_else(|| conflict("migration_insufficient_space"))?;
        let stats =
            rustix::fs::statvfs(parent).map_err(|_| conflict("migration_insufficient_space"))?;
        let available = stats.f_bavail.saturating_mul(stats.f_frsize);
        if available < required {
            return Err(conflict("migration_insufficient_space"));
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = required;
        Err(conflict("migration_insufficient_space"))
    }
}

/// Refuse a workspace transition while local operational work is unresolved.
/// The explicit workspace switch command uses this same fail-closed proof.
pub fn active_work(root: &Path) -> Result<()> {
    let cfg = Config::load(root)?;
    for path in [
        cfg.notification_center_path(),
        cfg.sync_dir().join("sync-state.sqlite"),
    ] {
        if !path.exists() {
            continue;
        }
        let conn = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| conflict("migration_operational_state_unavailable"))?;
        let notification = path == cfg.notification_center_path();
        if notification {
            let pending_item: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM notification_items NOT INDEXED WHERE status='action_pending' LIMIT 1",
                    [],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|_| conflict("migration_operational_state_unavailable"))?;
            if pending_item.is_some() {
                return Err(conflict("migration_active_operational_work"));
            }
        }
        let table = if notification {
            "notification_action_attempts"
        } else {
            "sync_outbox_v2"
        };
        let terminal = if table == "sync_outbox_v2" {
            "'complete','cancelled','obsolete','superseded'"
        } else {
            "'succeeded','failed_terminal','superseded','obsolete'"
        };
        let sql =
            format!("SELECT 1 FROM {table} NOT INDEXED WHERE state NOT IN ({terminal}) LIMIT 1");
        let found: Option<i64> = conn
            .query_row(&sql, [], |r| r.get(0))
            .optional()
            .map_err(|_| conflict("migration_operational_state_unavailable"))?;
        if found.is_some() {
            return Err(conflict("migration_active_operational_work"));
        }
    }
    Ok(())
}

/// Rebuild the final portable workspace's device-local projection. This is
/// deliberately callable by the explicit switch command after it rechecks
/// unresolved operational work.
pub fn rebuild_portable_projection(root: &Path) -> Result<()> {
    if !Config::is_portable_workspace(root) {
        return Err(conflict("migration_source_became_portable"));
    }
    let cfg = crate::ops::init_existing(root)?;
    let mut index = crate::index::open(&cfg.index_path())?;
    crate::index::rebuild::rebuild(&mut index, root)?;
    Ok(())
}

fn preview_manifest(root: &Path) -> Result<(ExportManifest, CanonicalMigrationCounts)> {
    let (manifest, summary) = export::canonical_inventory(root)?;
    Ok((
        manifest,
        CanonicalMigrationCounts {
            notes: summary.notes,
            tasks: summary.tasks,
            events: summary.events,
            lists: summary.lists,
            tags: summary.tags,
            collections: summary.collections,
            attachments: summary.attachments,
            files: summary.files.len(),
        },
    ))
}

/// Bind a read-only preview to a selected empty destination.  The returned
/// token is single-use and is checked again before any destination write.
pub fn preview_portable_migration(
    root: &Path,
    destination: &Path,
) -> Result<PortableMigrationPreview> {
    let source_mode = if Config::is_portable_workspace(root) {
        PortableMigrationSourceMode::Portable
    } else {
        PortableMigrationSourceMode::Legacy
    };
    let label = destination
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Selected folder")
        .to_string();
    let blocked = source_mode == PortableMigrationSourceMode::Portable;
    let destination = validate_destination(root, destination)?;
    let (manifest, canonical) = preview_manifest(root)?;
    ensure_space(&destination, &manifest)?;
    let work_status = active_work(root);
    let eligible = !blocked && work_status.is_ok();
    let reason = if blocked {
        Some("already_portable".into())
    } else if work_status.is_err() {
        Some("migration_active_operational_work".into())
    } else {
        None
    };
    let confirmation_id = eligible.then(|| ulid::Ulid::new().to_string());
    if let Some(id) = &confirmation_id {
        let mut plans = plans().lock().expect("plan lock");
        plans.retain(|_, plan| plan.created.elapsed() <= PLAN_TTL);
        plans.insert(
            id.clone(),
            MigrationPlan {
                root: resolved(root).unwrap_or_else(|_| root.to_path_buf()),
                destination,
                manifest,
                created: Instant::now(),
            },
        );
    }
    Ok(PortableMigrationPreview {
        source_mode,
        destination_label: label,
        can_prepare_migration: eligible,
        reason,
        canonical,
        excluded_operational: vec![
            "Search index".into(),
            "Notification Center".into(),
            "Reminder delivery".into(),
            "Calendar connection state".into(),
            "Credentials".into(),
            "Sync queue and recovery history".into(),
        ],
        source_preserved: true,
        credentials_need_reconnect: true,
        external_sync_pause_required: true,
        confirmation_id,
    })
}

fn same_manifest(left: &ExportManifest, right: &ExportManifest) -> bool {
    fn clean(manifest: &ExportManifest) -> Vec<crate::ops::export::ExportFile> {
        let mut files = manifest
            .files
            .iter()
            .filter(|f| f.path != AUDIT_PATH)
            .cloned()
            .collect::<Vec<_>>();
        files.sort_by(|a, b| a.path.cmp(&b.path));
        files
    }
    clean(left) == clean(right) && left.directories == right.directories
}

fn copy_manifest(source: &Path, dest: &Path, manifest: &ExportManifest) -> Result<()> {
    for directory in &manifest.directories {
        let relative = Path::new(directory);
        if relative.is_absolute()
            || relative.components().any(|c| {
                matches!(
                    c,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(conflict("migration_manifest_unsafe"));
        }
        fs::create_dir_all(dest.join(relative))?;
    }
    for entry in &manifest.files {
        if entry.path == AUDIT_PATH {
            continue;
        }
        let relative = Path::new(&entry.path);
        if relative.is_absolute()
            || relative.components().any(|c| {
                matches!(
                    c,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(conflict("migration_manifest_unsafe"));
        }
        let from = source.join(relative);
        let metadata = fs::symlink_metadata(&from)?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(conflict("migration_source_changed"));
        }
        let bytes = fs::read(&from)?;
        if bytes.len() as u64 != entry.size
            || format!("{:x}", Sha256::digest(&bytes)) != entry.sha256
        {
            return Err(conflict("migration_source_changed"));
        }
        let to = dest.join(relative);
        fs::create_dir_all(
            to.parent()
                .ok_or_else(|| conflict("migration_manifest_unsafe"))?,
        )?;
        let mut out = OpenOptions::new().write(true).create_new(true).open(&to)?;
        out.write_all(&bytes)?;
        out.sync_all()?;
    }
    Ok(())
}

/// Promote only the operation-owned candidate after proving the selected
/// directory is still empty. Rename refuses a nonempty concurrent target.
fn promote_candidate(source: &Path, candidate: &Path, destination: &Path) -> Result<()> {
    let destination = validate_destination(source, destination)?;
    fs::rename(candidate, destination)?;
    Ok(())
}

pub fn migrate_to_portable_workspace(
    root: &Path,
    destination: &Path,
    confirmation_id: &str,
) -> Result<PortableMigrationResult> {
    let plan = plans()
        .lock()
        .expect("plan lock")
        .remove(confirmation_id)
        .ok_or_else(|| conflict("confirmation_expired"))?;
    let source = resolved(root)?;
    let destination = validate_destination(root, destination)?;
    if plan.created.elapsed() > PLAN_TTL || plan.root != source || plan.destination != destination {
        return Err(conflict("migration_plan_stale"));
    }
    ensure_space(&destination, &plan.manifest)?;
    active_work(&source)?;
    if Config::is_portable_workspace(&source) {
        return Err(conflict("migration_source_became_portable"));
    }
    let stage = std::env::temp_dir().join(format!("jin-portable-migration-{}", ulid::Ulid::new()));
    let candidate = destination
        .parent()
        .ok_or_else(|| conflict("migration_destination_not_empty"))?
        .join(format!(".jin-portable-candidate-{}", ulid::Ulid::new()));
    // The staging directory can be on a different volume from the chosen
    // portable folder, so reserve space for both before any filesystem write.
    ensure_space(&stage, &plan.manifest)?;
    ensure_space(&candidate, &plan.manifest)?;
    let (source_now, _) = export::canonical_inventory(&source)?;
    if !same_manifest(&plan.manifest, &source_now) {
        return Err(conflict("migration_source_changed"));
    }
    // `create_dir` is the ownership claim. Only after it succeeds may this
    // operation remove the stage; a collision or filesystem failure leaves
    // another process's path untouched.
    fs::create_dir(&stage)?;
    record_stage(&stage);
    #[cfg(unix)]
    if let Err(error) = fs::set_permissions(&stage, fs::Permissions::from_mode(0o700)) {
        let _ = fs::remove_dir(&stage);
        return Err(error.into());
    }
    if let Err(error) = fs::create_dir(&candidate) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error.into());
    }
    #[cfg(unix)]
    if let Err(error) = fs::set_permissions(&candidate, fs::Permissions::from_mode(0o700)) {
        let _ = fs::remove_dir_all(&stage);
        let _ = fs::remove_dir_all(&candidate);
        return Err(error.into());
    }
    let mut promoted = false;
    let result = (|| {
        copy_manifest(&source, &stage, &source_now)?;
        let (staged, _) = export::canonical_inventory(&stage)?;
        if !same_manifest(&source_now, &staged) {
            return Err(conflict("migration_manifest_mismatch"));
        }
        failpoint("post_stage")?;
        let (source_after, _) = export::canonical_inventory(&source)?;
        if !same_manifest(&source_now, &source_after) {
            return Err(conflict("migration_source_changed"));
        }
        // Reacquire the operational and path proof immediately before the
        // first destination mutation; a synchronizer or local client may have
        // changed either while the private snapshot was assembled.
        validate_destination(&source, &destination)?;
        active_work(&source)?;
        if Config::is_portable_workspace(&source) {
            return Err(conflict("migration_source_became_portable"));
        }
        fs::create_dir_all(candidate.join(".jin"))?;
        Config::create_portable_workspace(&candidate)?;
        failpoint("post_initialize")?;
        copy_manifest(&stage, &candidate, &source_now)?;
        failpoint("post_copy")?;
        let (candidate_manifest, _) = export::canonical_inventory(&candidate)?;
        if !same_manifest(&source_now, &candidate_manifest) {
            return Err(conflict("migration_manifest_mismatch"));
        }
        failpoint("post_rebuild")?;
        let (source_final, _) = export::canonical_inventory(&source)?;
        if !same_manifest(&source_now, &source_final) {
            return Err(conflict("migration_source_changed"));
        }
        failpoint("pre_success")?;
        promote_candidate(&source, &candidate, &destination)?;
        promoted = true;
        rebuild_portable_projection(&destination)
            .map_err(|_| conflict("migration_runtime_unavailable"))?;
        Ok(PortableMigrationResult {
            migrated: true,
            restart_required: true,
            canonical_files: candidate_manifest
                .files
                .iter()
                .filter(|f| f.path != AUDIT_PATH)
                .count(),
            credentials_need_reconnect: true,
            completed_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
        })
    })();
    let _ = fs::remove_dir_all(&stage);
    if result.is_err() && !promoted {
        let _ = fs::remove_dir_all(&candidate);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    struct FailpointGuard;

    impl FailpointGuard {
        fn at(point: &'static str) -> Self {
            FAILPOINT.with(|active| *active.borrow_mut() = Some(point));
            LAST_STAGE.with(|stage| *stage.borrow_mut() = None);
            Self
        }
    }

    impl Drop for FailpointGuard {
        fn drop(&mut self) {
            FAILPOINT.with(|active| *active.borrow_mut() = None);
        }
    }

    fn legacy_root() -> TempDir {
        let root = TempDir::new().unwrap();
        crate::ops::init(root.path()).unwrap();
        root
    }

    #[test]
    fn preview_is_read_only_and_refuses_pending_notification_work() {
        let root = legacy_root();
        let parent = TempDir::new().unwrap();
        let cfg = Config::load(root.path()).unwrap();
        let db = Connection::open(cfg.notification_center_path()).unwrap();
        db.execute_batch("CREATE TABLE notification_items(status TEXT); CREATE TABLE notification_action_attempts(state TEXT); INSERT INTO notification_action_attempts VALUES('queued');").unwrap();
        let destination = parent.path().join("portable-target-pending");

        let preview = preview_portable_migration(root.path(), &destination).unwrap();

        assert!(!preview.can_prepare_migration);
        assert_eq!(
            preview.reason.as_deref(),
            Some("migration_active_operational_work")
        );
        assert!(
            !destination.exists(),
            "preview must not create the selected folder"
        );
    }

    #[test]
    fn verified_migration_preserves_legacy_root_and_excludes_operational_files() {
        let root = legacy_root();
        let state = TempDir::new().unwrap();
        let parent = TempDir::new().unwrap();
        let _state = crate::test_support::EnvGuard::set(
            "JIN_STATE_DIR",
            state.path().to_str().unwrap(),
            &crate::test_support::STATE_DIR_ENV_LOCK,
        );
        let destination = parent.path().join("portable-target-success");
        fs::create_dir(&destination).unwrap();
        let source_config = root.path().join(".jin/config.toml");
        let source_bytes = fs::read(&source_config).unwrap();
        fs::create_dir_all(root.path().join("notes/empty-folder")).unwrap();
        let attachment_source = parent.path().join("original-attachment.bin");
        fs::write(&attachment_source, b"canonical attachment bytes").unwrap();
        let attachment =
            crate::ops::assets::import_attachment(root.path(), &attachment_source).unwrap();
        let (source_manifest, _) = export::canonical_inventory(root.path()).unwrap();

        let preview = preview_portable_migration(root.path(), &destination).unwrap();
        let result = migrate_to_portable_workspace(
            root.path(),
            &destination,
            preview.confirmation_id.as_deref().unwrap(),
        )
        .unwrap();

        assert!(result.migrated);
        assert!(Config::is_portable_workspace(&destination));
        assert_eq!(fs::read(source_config).unwrap(), source_bytes);
        assert!(same_manifest(
            &source_manifest,
            &export::canonical_inventory(&destination).unwrap().0
        ));
        assert!(destination.join("notes/empty-folder").is_dir());
        assert!(destination
            .join(".jin/assets/sha256")
            .join(attachment.sha256)
            .is_file());
        assert!(destination.join(".jin/workspace.toml").is_file());
        assert!(!Config::load(&destination)
            .unwrap()
            .jin_dir()
            .starts_with(&destination));
        assert!(!destination.join(".jin/sync/audit.jsonl").exists());
        assert!(!destination.join(".jin/notification-center.sqlite").exists());
    }

    #[test]
    fn confirmation_refuses_canonical_source_drift_before_destination_creation() {
        let root = legacy_root();
        let parent = TempDir::new().unwrap();
        let destination = parent.path().join("portable-target-drift");
        let preview = preview_portable_migration(root.path(), &destination).unwrap();
        crate::ops::notes::create_note(
            &root.path().join("notes"),
            crate::ops::notes::CreateNoteParams {
                title: "Changed after preview".into(),
                body: "drift".into(),
                tags: Vec::new(),
                folder: String::new(),
            },
        )
        .unwrap();

        let error = migrate_to_portable_workspace(
            root.path(),
            &destination,
            preview.confirmation_id.as_deref().unwrap(),
        )
        .unwrap_err();
        assert!(
            matches!(error, JinError::OperationConflict { reason, .. } if reason == "migration_source_changed")
        );
        assert!(!destination.exists());
    }

    #[cfg(unix)]
    #[test]
    fn preview_refuses_a_symlinked_destination() {
        use std::os::unix::fs::symlink;
        let root = legacy_root();
        let parent = TempDir::new().unwrap();
        let target = parent.path().join("actual");
        fs::create_dir(&target).unwrap();
        let alias = parent.path().join("alias");
        symlink(&target, &alias).unwrap();

        let error = preview_portable_migration(root.path(), &alias).unwrap_err();
        assert!(
            matches!(error, JinError::OperationConflict { reason, .. } if reason == "migration_path_alias" || reason == "migration_destination_not_empty")
        );
    }

    #[test]
    fn preview_refuses_nonempty_destination_without_changing_it() {
        let root = legacy_root();
        let parent = TempDir::new().unwrap();
        let destination = parent.path().join("portable-target-nonempty");
        fs::create_dir(&destination).unwrap();
        let sentinel = destination.join("keep.txt");
        fs::write(&sentinel, "owner data").unwrap();

        let error = preview_portable_migration(root.path(), &destination).unwrap_err();
        assert!(
            matches!(error, JinError::OperationConflict { reason, .. } if reason == "migration_destination_not_empty")
        );
        assert_eq!(fs::read_to_string(sentinel).unwrap(), "owner data");
    }

    #[test]
    fn preview_refuses_a_destination_inside_the_legacy_workspace() {
        let root = legacy_root();
        let destination = root.path().join("portable-target");

        let error = preview_portable_migration(root.path(), &destination).unwrap_err();

        assert!(
            matches!(error, JinError::OperationConflict { reason, .. } if reason == "migration_destination_overlaps_source")
        );
        assert!(!destination.exists());
    }

    #[test]
    fn oversized_manifest_is_refused_before_any_copy() {
        let parent = TempDir::new().unwrap();
        let destination = parent.path().join("portable-target");
        let manifest = ExportManifest {
            format_version: 2,
            files: vec![crate::ops::export::ExportFile {
                path: "notes/oversized.md".into(),
                sha256: "0".repeat(64),
                size: u64::MAX,
            }],
            directories: Vec::new(),
        };

        let error = ensure_space(&destination, &manifest).unwrap_err();

        assert!(
            matches!(error, JinError::OperationConflict { reason, .. } if reason == "migration_insufficient_space")
        );
        assert!(!destination.exists());
    }

    #[test]
    fn failpoints_preserve_source_and_selected_empty_destination() {
        for point in [
            "post_stage",
            "post_initialize",
            "post_copy",
            "post_rebuild",
            "pre_success",
        ] {
            let _failpoint = FailpointGuard::at(point);
            let root = legacy_root();
            let parent = TempDir::new().unwrap();
            let destination = parent.path().join(format!("portable-target-{point}"));
            fs::create_dir(&destination).unwrap();
            let source_config = root.path().join(".jin/config.toml");
            let source_bytes = fs::read(&source_config).unwrap();
            let (source_manifest, _) = export::canonical_inventory(root.path()).unwrap();
            let preview = preview_portable_migration(root.path(), &destination).unwrap();

            let error = migrate_to_portable_workspace(
                root.path(),
                &destination,
                preview.confirmation_id.as_deref().unwrap(),
            )
            .unwrap_err();

            assert!(
                matches!(error, JinError::OperationConflict { reason, .. } if reason == "migration_test_failpoint")
            );
            assert_eq!(fs::read(source_config).unwrap(), source_bytes);
            assert!(!Config::is_portable_workspace(root.path()));
            assert!(same_manifest(
                &source_manifest,
                &export::canonical_inventory(root.path()).unwrap().0
            ));
            assert!(destination.is_dir());
            assert!(fs::read_dir(&destination).unwrap().next().is_none());
            let stage =
                LAST_STAGE.with(|stage| stage.borrow().clone().expect("owned stage recorded"));
            assert!(!stage.exists(), "owned staging directory was removed");
        }
    }

    #[test]
    fn runtime_setup_failure_leaves_a_valid_unselected_copy_for_later_attach() {
        let root = legacy_root();
        let parent = TempDir::new().unwrap();
        let destination = parent.path().join("portable-target-runtime");
        fs::create_dir(&destination).unwrap();
        let (source_manifest, _) = export::canonical_inventory(root.path()).unwrap();
        let preview = preview_portable_migration(root.path(), &destination).unwrap();
        let state = TempDir::new().unwrap();
        let blocked_state = state.path().join("not-a-directory");
        fs::write(&blocked_state, "not a state directory").unwrap();

        {
            let _state = crate::test_support::EnvGuard::set(
                "JIN_STATE_DIR",
                blocked_state.to_str().unwrap(),
                &crate::test_support::STATE_DIR_ENV_LOCK,
            );
            let error = migrate_to_portable_workspace(
                root.path(),
                &destination,
                preview.confirmation_id.as_deref().unwrap(),
            )
            .unwrap_err();
            assert!(
                matches!(error, JinError::OperationConflict { reason, .. } if reason == "migration_runtime_unavailable")
            );
        }

        assert!(Config::is_portable_workspace(&destination));
        assert!(same_manifest(
            &source_manifest,
            &export::canonical_inventory(&destination).unwrap().0
        ));
        let later_state = TempDir::new().unwrap();
        let _state = crate::test_support::EnvGuard::set(
            "JIN_STATE_DIR",
            later_state.path().to_str().unwrap(),
            &crate::test_support::STATE_DIR_ENV_LOCK,
        );
        rebuild_portable_projection(&destination).unwrap();
        assert!(active_work(&destination).is_ok());
    }
}
