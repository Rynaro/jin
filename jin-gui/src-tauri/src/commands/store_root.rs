//! Store-root commands — P1 sovereignty: the user controls where their Markdown
//! store lives (SHOULD / GUI-S0 store-root spec).
//!
//! `set_store_root(path)` — safe prepared pointer for a later restart.
//! `get_store_root()`     — returns the active root for the current session.
//!
//! Persistence mechanism: a small JSON file at
//!   `<OS config dir>/jin-gui/store_path.json`
//! (e.g., `~/.config/jin-gui/store_path.json` on Linux,
//!         `~/Library/Application Support/jin-gui/store_path.json` on macOS).

use crate::error::JinErrorDto;
use crate::root_resolver::{
    clear_persisted_root, validate_existing_vault, write_first_run_state, write_persisted_root,
    FirstRunState, LaunchState,
};
use crate::state::AppState;

use super::migration_switch::{self, CompletedMigrationProof};
use super::sync_cmd::calendar_sync_in_progress_error;

fn config_dir_or_err() -> Result<std::path::PathBuf, JinErrorDto> {
    dirs::config_dir().ok_or_else(|| JinErrorDto {
        code: 1,
        kind: "other".to_string(),
        message: "cannot determine OS config directory — store path not persisted".to_string(),
        retriable: false,
        details: None,
    })
}

/// Compatibility entry point for callers from before the explicit vault switch
/// flow. It validates and prepares the selected vault but leaves restart timing
/// to the caller.
#[tauri::command]
pub async fn set_store_root(
    path: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), JinErrorDto> {
    prepare_store_root(&path, &state)
}

fn lifecycle_error(message: impl Into<String>, retriable: bool) -> JinErrorDto {
    JinErrorDto {
        code: 1,
        kind: "other".to_string(),
        message: message.into(),
        retriable,
        details: None,
    }
}

pub(super) fn prepare_store_root(path: &str, state: &AppState) -> Result<(), JinErrorDto> {
    if std::env::var_os("JIN_ROOT").is_some_and(|value| !value.is_empty())
        || !matches!(&state.launch, LaunchState::Ready { .. })
    {
        return Err(lifecycle_error(
            "Vault selection is unavailable while Jin is starting or JIN_ROOT is set.",
            false,
        ));
    }
    let _serial = state
        .bootstrap_gate
        .lock()
        .map_err(|_| lifecycle_error("Vault selection is unavailable.", true))?;
    let root = std::path::PathBuf::from(path.trim());
    validate_existing_vault(&root).map_err(|message| JinErrorDto {
        code: 2,
        kind: "usage".to_string(),
        message,
        retriable: false,
        details: None,
    })?;
    jin_core::ops::init_existing(&root).map_err(|error| {
        lifecycle_error(
            format!("Jin could not prepare that vault on this device: {error}"),
            true,
        )
    })?;
    let config_dir = config_dir_or_err()?;
    write_persisted_root(&config_dir, &root.display().to_string()).map_err(|error| {
        lifecycle_error(format!("Could not save the selected vault: {error}"), true)
    })?;
    Ok(())
}

fn migration_switch_error() -> JinErrorDto {
    lifecycle_error(
        "The verified migration is no longer current. Run the migration preview again before switching.",
        false,
    )
}

fn manifests_match(
    left: &jin_core::ops::export::ExportManifest,
    right: &jin_core::ops::export::ExportManifest,
) -> bool {
    left.format_version == right.format_version
        && left.directories == right.directories
        && left.files.len() == right.files.len()
        && left.files.iter().zip(&right.files).all(|(left, right)| {
            left.path == right.path && left.sha256 == right.sha256 && left.size == right.size
        })
}

fn verify_completed_migration_switch(
    source: &std::path::Path,
    path: &str,
) -> Result<CompletedMigrationProof, JinErrorDto> {
    let destination = std::path::PathBuf::from(path.trim())
        .canonicalize()
        .map_err(|_| migration_switch_error())?;
    let proof = migration_switch::consume(&destination).ok_or_else(migration_switch_error)?;
    if proof.created.elapsed() > std::time::Duration::from_secs(10 * 60)
        || proof.source
            != source
                .canonicalize()
                .map_err(|_| migration_switch_error())?
        || proof.destination != destination
        || !jin_core::Config::is_portable_workspace(&destination)
        || std::fs::read(jin_core::Config::portable_workspace_path(&destination))
            .map_err(|_| migration_switch_error())?
            != proof.portable_workspace_marker
    {
        return Err(migration_switch_error());
    }
    jin_core::ops::database_health::migration::active_work(&proof.source)
        .map_err(|_| migration_switch_error())?;
    let (source_manifest, _) = jin_core::ops::export::canonical_inventory(&proof.source)
        .map_err(|_| migration_switch_error())?;
    let (destination_manifest, _) = jin_core::ops::export::canonical_inventory(&destination)
        .map_err(|_| migration_switch_error())?;
    if !manifests_match(&proof.source_manifest, &source_manifest)
        || !manifests_match(&proof.destination_manifest, &destination_manifest)
        || !manifests_match(&source_manifest, &destination_manifest)
    {
        return Err(migration_switch_error());
    }
    // Force a fresh device-local projection while all proof facts are fresh.
    // `init_existing` alone intentionally skips a current portable index.
    jin_core::ops::database_health::migration::rebuild_portable_projection(&destination)
        .map_err(|_| migration_switch_error())?;
    Ok(proof)
}

/// Promote only the exact portable workspace proven by this process's just-
/// completed migration. Generic `switch_store_root` deliberately remains more
/// permissive for ordinary user-selected vault switching.
#[tauri::command]
pub async fn switch_verified_portable_workspace<R: tauri::Runtime>(
    path: String,
    app: tauri::AppHandle<R>,
    state: tauri::State<'_, AppState>,
) -> Result<(), JinErrorDto> {
    let activity = state.calendar_sync_activity.clone();
    let lease = activity
        .try_begin(app.clone(), crate::state::CalendarSyncKind::Manual)
        .ok_or_else(calendar_sync_in_progress_error)?;
    let source = state.root.clone();
    let proof = super::blocking::run("verify portable migration switch", move || {
        verify_completed_migration_switch(&source, &path)
    })
    .await?;
    prepare_store_root(&proof.destination.display().to_string(), &state)?;
    lease.finish();
    app.request_restart();
    Ok(())
}

/// Validate and attach a vault before restarting into its immutable root.
#[tauri::command]
pub async fn switch_store_root(
    path: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), JinErrorDto> {
    prepare_store_root(&path, &state)?;
    app.request_restart();
    Ok(())
}

/// Return to setup while preserving every file in the current vault.
#[tauri::command]
pub async fn close_store_root(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), JinErrorDto> {
    if std::env::var_os("JIN_ROOT").is_some_and(|value| !value.is_empty())
        || !matches!(&state.launch, LaunchState::Ready { .. })
    {
        return Err(lifecycle_error(
            "Closing a vault is unavailable while JIN_ROOT is set.",
            false,
        ));
    }
    let _serial = state
        .bootstrap_gate
        .lock()
        .map_err(|_| lifecycle_error("Vault closure is unavailable.", true))?;
    let config_dir = config_dir_or_err()?;
    // This durable state is the authority at the next launch. It must be
    // recorded before the old pointer is removed because an initialized default
    // vault may otherwise start normally again.
    write_first_run_state(&config_dir, &FirstRunState::default())
        .map_err(|error| lifecycle_error(format!("Could not save vault closure: {error}"), true))?;
    // The pending first-run state already suppresses the old pointer. A failed
    // cleanup therefore cannot leave the vault open, and a later successful
    // setup overwrites any stale pointer atomically.
    let _ = clear_persisted_root(&config_dir);
    app.request_restart();
    Ok(())
}

/// Returns the active jin root for the current session.
///
/// This is the root that was resolved at application launch. It does **not**
/// change during the session — restart the app after `set_store_root` to apply.
#[tauri::command]
pub async fn get_store_root(state: tauri::State<'_, AppState>) -> Result<String, JinErrorDto> {
    Ok(state.root.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    static STATE_DIR_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    struct StateDirGuard {
        prior: Option<std::ffi::OsString>,
        _lock: std::sync::MutexGuard<'static, ()>,
    }
    impl StateDirGuard {
        fn set(path: &std::path::Path) -> Self {
            let lock = STATE_DIR_LOCK.lock().unwrap();
            let prior = std::env::var_os("JIN_STATE_DIR");
            std::env::set_var("JIN_STATE_DIR", path);
            Self { prior, _lock: lock }
        }
    }
    impl Drop for StateDirGuard {
        fn drop(&mut self) {
            match self.prior.take() {
                Some(value) => std::env::set_var("JIN_STATE_DIR", value),
                None => std::env::remove_var("JIN_STATE_DIR"),
            }
        }
    }

    fn record_matching_proof(source: &std::path::Path, destination: &std::path::Path) {
        let (source_manifest, _) = jin_core::ops::export::canonical_inventory(source).unwrap();
        let (destination_manifest, _) =
            jin_core::ops::export::canonical_inventory(destination).unwrap();
        migration_switch::record(CompletedMigrationProof {
            source: source.to_path_buf(),
            destination: destination.to_path_buf(),
            source_manifest,
            destination_manifest,
            portable_workspace_marker: std::fs::read(jin_core::Config::portable_workspace_path(
                destination,
            ))
            .unwrap(),
            created: std::time::Instant::now(),
        });
    }

    #[test]
    fn verified_portable_switch_refuses_missing_proof_without_pointer_write() {
        let source = TempDir::new().unwrap();
        let destination = TempDir::new().unwrap();
        jin_core::ops::init(source.path()).unwrap();
        let error =
            verify_completed_migration_switch(source.path(), destination.path().to_str().unwrap())
                .err()
                .expect("a missing proof must be refused");
        assert_eq!(error.kind, "other");
    }

    #[test]
    fn verified_portable_switch_accepts_matching_in_memory_proof() {
        let source = TempDir::new().unwrap();
        let destination = TempDir::new().unwrap();
        let state = TempDir::new().unwrap();
        let _state = StateDirGuard::set(state.path());
        jin_core::ops::init(source.path()).unwrap();
        jin_core::ops::init_portable_workspace(destination.path()).unwrap();
        let source = source.path().canonicalize().unwrap();
        let destination = destination.path().canonicalize().unwrap();
        record_matching_proof(&source, &destination);

        let proof =
            verify_completed_migration_switch(&source, destination.to_str().unwrap()).unwrap();
        assert_eq!(proof.destination, destination);
    }

    #[test]
    fn verified_portable_switch_refuses_destination_drift_after_proof() {
        let source = TempDir::new().unwrap();
        let destination = TempDir::new().unwrap();
        let state = TempDir::new().unwrap();
        let _state = StateDirGuard::set(state.path());
        jin_core::ops::init(source.path()).unwrap();
        jin_core::ops::init_portable_workspace(destination.path()).unwrap();
        let source = source.path().canonicalize().unwrap();
        let destination = destination.path().canonicalize().unwrap();
        record_matching_proof(&source, &destination);
        jin_core::ops::notes::create_note(
            &destination.join("notes"),
            jin_core::ops::notes::CreateNoteParams {
                title: "late change".into(),
                body: String::new(),
                tags: Vec::new(),
                folder: String::new(),
            },
        )
        .unwrap();

        assert!(verify_completed_migration_switch(&source, destination.to_str().unwrap()).is_err());
    }
}
