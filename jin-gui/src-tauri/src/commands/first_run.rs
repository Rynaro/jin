//! First-run bridge commands.
//!
//! They intentionally operate only on the small OS-config state file until
//! `complete_first_run` has validated and initialized the selected root. The
//! normal Jin command surface stays dormant in `FirstRun` mode.

use std::path::PathBuf;

use tauri_plugin_dialog::DialogExt;

use crate::{
    error::JinErrorDto,
    root_resolver::{
        read_first_run_state, validate_existing_vault, validate_first_run_root,
        validate_new_vault_root, write_first_run_state, write_persisted_root, FirstRunState,
        FirstRunStatus, FirstRunStep, FirstRunStorageMode, LaunchState,
    },
    state::AppState,
};

fn bootstrap_error(message: impl Into<String>, retriable: bool) -> JinErrorDto {
    JinErrorDto {
        code: 1,
        kind: "other".to_string(),
        message: message.into(),
        retriable,
        details: None,
    }
}

fn usage_error(message: impl Into<String>) -> JinErrorDto {
    JinErrorDto {
        code: 2,
        kind: "usage".to_string(),
        message: message.into(),
        retriable: false,
        details: None,
    }
}

fn config_dir_or_err() -> Result<PathBuf, JinErrorDto> {
    dirs::config_dir()
        .ok_or_else(|| bootstrap_error("Cannot determine the OS configuration folder.", false))
}

fn first_run_state(
    state: &AppState,
    config_dir: &std::path::Path,
) -> Result<FirstRunState, JinErrorDto> {
    match &state.launch {
        LaunchState::FirstRun { state, .. } => Ok(read_first_run_state(config_dir)
            .filter(|saved| saved.status == FirstRunStatus::InProgress)
            .unwrap_or_else(|| state.clone())),
        LaunchState::Ready { .. } => Err(usage_error("Jin is already set up.")),
        LaunchState::RootUnavailable {
            reason, env_locked, ..
        } if *env_locked => Err(bootstrap_error(reason, true)),
        // A disappeared persisted root can be replaced through the same
        // durable wizard. JIN_ROOT remains deliberately read-only.
        LaunchState::RootUnavailable { .. } => Ok(read_first_run_state(config_dir)
            .filter(|saved| saved.status == FirstRunStatus::InProgress)
            .unwrap_or_default()),
    }
}

fn parse_step(step: &str) -> Result<FirstRunStep, JinErrorDto> {
    match step {
        "welcome" => Ok(FirstRunStep::Welcome),
        "storage" => Ok(FirstRunStep::Storage),
        "functions" => Ok(FirstRunStep::Functions),
        "settings" => Ok(FirstRunStep::Settings),
        "review" => Ok(FirstRunStep::Review),
        _ => Err(usage_error("Unknown setup step.")),
    }
}

fn can_move_between(from: FirstRunStep, to: FirstRunStep) -> bool {
    let index = |step| match step {
        FirstRunStep::Welcome => 0_i8,
        FirstRunStep::Storage => 1,
        FirstRunStep::Functions => 2,
        FirstRunStep::Settings => 3,
        FirstRunStep::Review => 4,
    };
    (index(from) - index(to)).abs() <= 1
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RootRetryOutcome {
    RestartRequired,
}

fn root_retry_outcome(launch: &LaunchState) -> Result<RootRetryOutcome, JinErrorDto> {
    if matches!(launch, LaunchState::Ready { .. }) {
        Ok(RootRetryOutcome::RestartRequired)
    } else {
        Err(bootstrap_error(
            "Jin still cannot open the selected storage folder. Restore it or choose a replacement.",
            true,
        ))
    }
}

/// A portable folder deliberately has no derived state inside the folder. A
/// retry therefore has to rebuild this device's local state before a restart
/// can safely attach the normal controllers.
fn initialize_portable_root_with<Initialize>(
    root: &std::path::Path,
    mut initialize: Initialize,
) -> Result<(), JinErrorDto>
where
    Initialize: FnMut(&std::path::Path) -> Result<(), String>,
{
    if jin_core::Config::is_portable_workspace(root) {
        initialize(root).map_err(|error| bootstrap_error(error, true))?;
    }
    Ok(())
}

fn workspace_folder_for_open(root: &std::path::Path) -> Result<PathBuf, JinErrorDto> {
    let canonical = match std::fs::canonicalize(root) {
        Ok(path) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(bootstrap_error(
                "Jin's workspace folder is no longer available.",
                true,
            ));
        }
        Err(error) => {
            return Err(bootstrap_error(
                format!("Jin could not inspect the workspace folder: {error}"),
                true,
            ));
        }
    };
    match std::fs::metadata(&canonical) {
        Ok(metadata) if metadata.is_dir() => Ok(canonical),
        Ok(_) => Err(usage_error("Jin's workspace location is not a folder.")),
        Err(error) => Err(bootstrap_error(
            format!("Jin could not inspect the workspace folder: {error}"),
            true,
        )),
    }
}

fn reveal_workspace_folder(path: &std::path::Path) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        // Explorer can report a non-zero exit after it has accepted a folder.
        // A successful spawn is the only portable acknowledgement available.
        return std::process::Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map(|_| ());
    }

    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        let mut command = std::process::Command::new("open");
        #[cfg(target_os = "linux")]
        let mut command = std::process::Command::new("xdg-open");

        let status = command.arg(path).status()?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other(
                "The system file browser rejected the folder",
            ))
        }
    }
}

/// The durable write ordering for Finish. Kept independent of Tauri so the
/// interruption boundaries can be tested without a process restart.
fn finalize_first_run_with<SaveState, Initialize, SaveRoot>(
    first_run: &mut FirstRunState,
    root: &std::path::Path,
    mut save_state: SaveState,
    mut initialize: Initialize,
    mut save_root: SaveRoot,
) -> Result<(), JinErrorDto>
where
    SaveState: FnMut(&FirstRunState) -> Result<(), String>,
    Initialize: FnMut(&std::path::Path) -> Result<(), String>,
    SaveRoot: FnMut(&std::path::Path) -> Result<(), String>,
{
    first_run.status = FirstRunStatus::InProgress;
    first_run.step = FirstRunStep::Review;
    if first_run.storage_mode == FirstRunStorageMode::Create {
        // A retry may follow after initialization succeeded but persisting the
        // pointer did not. Record that preparation has begun so that retry can
        // safely finish the same selected creation rather than rejecting it as
        // an existing vault.
        first_run.storage_mode = FirstRunStorageMode::CreatePrepared;
    }
    save_state(first_run).map_err(|error| bootstrap_error(error, true))?;
    initialize(root).map_err(|error| bootstrap_error(error, true))?;
    save_root(root).map_err(|error| bootstrap_error(error, true))?;
    first_run.status = FirstRunStatus::Completed;
    save_state(first_run).map_err(|error| bootstrap_error(error, true))?;
    Ok(())
}

/// The attach path prepares storage before this point. Its original setup state
/// is persisted as a guard before the new root pointer, so an interrupted
/// completion never opens the new vault without the user seeing setup again.
fn finalize_existing_vault_with<SaveState, SaveRoot>(
    first_run: &mut FirstRunState,
    root: &std::path::Path,
    mut save_state: SaveState,
    mut save_root: SaveRoot,
) -> Result<(), JinErrorDto>
where
    SaveState: FnMut(&FirstRunState) -> Result<(), String>,
    SaveRoot: FnMut(&std::path::Path) -> Result<(), String>,
{
    save_state(first_run).map_err(|error| bootstrap_error(error, true))?;
    save_root(root).map_err(|error| bootstrap_error(error, true))?;
    first_run.status = FirstRunStatus::Completed;
    first_run.step = FirstRunStep::Review;
    first_run.selected_root = Some(root.display().to_string());
    save_state(first_run).map_err(|error| bootstrap_error(error, true))?;
    Ok(())
}

fn finalize_recovery_with<Initialize, SaveRoot, SaveState>(
    root: &std::path::Path,
    mut initialize: Initialize,
    mut save_root: SaveRoot,
    mut save_state: SaveState,
) -> Result<FirstRunState, JinErrorDto>
where
    Initialize: FnMut(&std::path::Path) -> Result<(), String>,
    SaveRoot: FnMut(&std::path::Path) -> Result<(), String>,
    SaveState: FnMut(&FirstRunState) -> Result<(), String>,
{
    initialize(root).map_err(|error| bootstrap_error(error, true))?;
    save_root(root).map_err(|error| bootstrap_error(error, true))?;
    let completed = FirstRunState {
        schema_version: 1,
        status: FirstRunStatus::Completed,
        step: FirstRunStep::Review,
        selected_root: Some(root.display().to_string()),
        storage_mode: FirstRunStorageMode::Unspecified,
    };
    save_state(&completed).map_err(|error| bootstrap_error(error, true))?;
    Ok(completed)
}

/// The browser's current IANA identifier is accepted only while creating a
/// new vault. Existing vaults retain their saved display zone, including UTC.
fn set_new_vault_display_timezone(
    root: &std::path::Path,
    display_tz: Option<&str>,
) -> Result<(), String> {
    let Some(display_tz) = display_tz.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(());
    };
    let mut config = jin_core::Config::load(root)
        .map_err(|error| format!("Could not load the new vault configuration: {error}"))?;
    // Device/browser identifiers are advisory. A valid new vault must remain
    // usable if an unknown platform reports an unsupported name.
    if config
        .set_timezones(display_tz.to_string(), Vec::new())
        .is_err()
    {
        return Ok(());
    }
    config
        .save()
        .map_err(|error| format!("Could not save the new vault configuration: {error}"))
}

#[tauri::command]
pub async fn get_launch_state(
    state: tauri::State<'_, AppState>,
) -> Result<LaunchState, JinErrorDto> {
    let _ = state;
    Ok(crate::root_resolver::resolve_launch_state(
        std::env::var("JIN_ROOT").ok().as_deref(),
        dirs::home_dir().as_deref(),
        dirs::config_dir().as_deref(),
    )
    .1)
}

/// Open the platform's real directory picker. Closing it returns `None` and
/// leaves the saved candidate untouched.
async fn pick_vault_folder(app: tauri::AppHandle) -> Result<Option<String>, JinErrorDto> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = sender.send(path.map(|path| path.to_string()));
    });
    receiver
        .await
        .map_err(|_| bootstrap_error("The folder picker closed unexpectedly. Try again.", true))
}

#[tauri::command]
pub async fn choose_first_run_root(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, JinErrorDto> {
    if matches!(state.launch, LaunchState::Ready { .. })
        || matches!(
            state.launch,
            LaunchState::RootUnavailable {
                env_locked: true,
                ..
            }
        )
    {
        return Err(usage_error(
            "Storage selection is only available during first-run setup.",
        ));
    }
    pick_vault_folder(app).await
}

/// Choose an existing vault from setup or Settings. The subsequent attach or
/// switch command still validates and prepares the selected folder.
#[tauri::command]
pub async fn choose_existing_vault_folder(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, JinErrorDto> {
    if matches!(
        state.launch,
        LaunchState::RootUnavailable {
            env_locked: true,
            ..
        }
    ) || std::env::var_os("JIN_ROOT").is_some_and(|value| !value.is_empty())
    {
        return Err(usage_error(
            "Vault selection is unavailable while JIN_ROOT is set.",
        ));
    }
    pick_vault_folder(app).await
}

#[tauri::command]
pub async fn select_first_run_root(
    path: String,
    state: tauri::State<'_, AppState>,
) -> Result<FirstRunState, JinErrorDto> {
    let _serial = state
        .bootstrap_gate
        .lock()
        .map_err(|_| bootstrap_error("Setup state is unavailable.", true))?;
    let config_dir = config_dir_or_err()?;
    let mut first_run = first_run_state(&state, &config_dir)?;
    let root = PathBuf::from(path.trim());
    validate_first_run_root(&root).map_err(usage_error)?;
    first_run.status = FirstRunStatus::InProgress;
    first_run.selected_root = Some(root.display().to_string());
    first_run.step = FirstRunStep::Storage;
    first_run.storage_mode = FirstRunStorageMode::Unspecified;
    write_first_run_state(&config_dir, &first_run).map_err(|error| {
        bootstrap_error(format!("Could not save setup progress: {error}"), true)
    })?;
    Ok(first_run)
}

async fn select_new_root(
    path: String,
    state: tauri::State<'_, AppState>,
) -> Result<FirstRunState, JinErrorDto> {
    let _serial = state
        .bootstrap_gate
        .lock()
        .map_err(|_| bootstrap_error("Setup state is unavailable.", true))?;
    let config_dir = config_dir_or_err()?;
    let mut first_run = first_run_state(&state, &config_dir)?;
    let root = PathBuf::from(path.trim());
    validate_new_vault_root(&root).map_err(usage_error)?;
    first_run.status = FirstRunStatus::InProgress;
    first_run.selected_root = Some(root.display().to_string());
    first_run.step = FirstRunStep::Storage;
    first_run.storage_mode = FirstRunStorageMode::Create;
    write_first_run_state(&config_dir, &first_run).map_err(|error| {
        bootstrap_error(format!("Could not save setup progress: {error}"), true)
    })?;
    Ok(first_run)
}

/// Attach a complete vault immediately and restart into its immutable root.
#[tauri::command]
pub async fn attach_existing_vault(
    path: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), JinErrorDto> {
    let _serial = state
        .bootstrap_gate
        .lock()
        .map_err(|_| bootstrap_error("Setup state is unavailable.", true))?;
    let config_dir = config_dir_or_err()?;
    let mut first_run = first_run_state(&state, &config_dir)?;
    let root = PathBuf::from(path.trim());
    validate_existing_vault(&root).map_err(usage_error)?;
    jin_core::ops::init_existing(&root).map_err(|error| {
        bootstrap_error(
            format!("Could not attach the selected vault: {error}"),
            true,
        )
    })?;
    finalize_existing_vault_with(
        &mut first_run,
        &root,
        |next| {
            write_first_run_state(&config_dir, next)
                .map_err(|error| format!("Could not save setup progress: {error}"))
        },
        |candidate| {
            write_persisted_root(&config_dir, &candidate.display().to_string())
                .map_err(|error| format!("Could not save the selected vault: {error}"))
        },
    )?;
    app.request_restart();
    Ok(())
}

#[tauri::command]
pub async fn select_new_vault(
    path: String,
    state: tauri::State<'_, AppState>,
) -> Result<FirstRunState, JinErrorDto> {
    select_new_root(path, state).await
}

#[tauri::command]
pub async fn save_first_run_step(
    step: String,
    state: tauri::State<'_, AppState>,
) -> Result<FirstRunState, JinErrorDto> {
    let _serial = state
        .bootstrap_gate
        .lock()
        .map_err(|_| bootstrap_error("Setup state is unavailable.", true))?;
    let config_dir = config_dir_or_err()?;
    let mut first_run = first_run_state(&state, &config_dir)?;
    let requested = parse_step(&step)?;
    if !can_move_between(first_run.step, requested) {
        return Err(usage_error("Complete the setup steps in order."));
    }
    if !matches!(requested, FirstRunStep::Welcome | FirstRunStep::Storage)
        && first_run.selected_root.is_none()
    {
        return Err(usage_error("Choose a storage folder before continuing."));
    }
    first_run.step = requested;
    write_first_run_state(&config_dir, &first_run).map_err(|error| {
        bootstrap_error(format!("Could not save setup progress: {error}"), true)
    })?;
    Ok(first_run)
}

/// Revalidate and initialize the candidate. Root persistence is written only
/// after init succeeds, then the app restarts into the regular immutable-root
/// launch path.
#[tauri::command]
pub async fn complete_first_run(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    display_tz: Option<String>,
) -> Result<(), JinErrorDto> {
    let _serial = state
        .bootstrap_gate
        .lock()
        .map_err(|_| bootstrap_error("Setup state is unavailable.", true))?;
    let config_dir = config_dir_or_err()?;
    let mut first_run = first_run_state(&state, &config_dir)?;
    let selected = first_run
        .selected_root
        .clone()
        .ok_or_else(|| usage_error("Choose a storage folder before finishing setup."))?;
    let root = PathBuf::from(&selected);
    if first_run.step != FirstRunStep::Review {
        return Err(usage_error("Review setup before finishing."));
    }
    match first_run.storage_mode {
        FirstRunStorageMode::Create => validate_new_vault_root(&root).map_err(usage_error)?,
        FirstRunStorageMode::CreatePrepared | FirstRunStorageMode::Unspecified => {
            validate_first_run_root(&root).map_err(usage_error)?
        }
    }

    let storage_mode = first_run.storage_mode;
    let creating_new_vault = storage_mode == FirstRunStorageMode::Create;

    finalize_first_run_with(
        &mut first_run,
        &root,
        |next| {
            write_first_run_state(&config_dir, next)
                .map_err(|error| format!("Could not save setup progress: {error}"))
        },
        |candidate| {
            if storage_mode == FirstRunStorageMode::Unspecified
                && jin_core::Config::load(candidate).is_ok()
            {
                jin_core::ops::init(candidate)
            } else {
                jin_core::ops::init_portable_workspace(candidate)
            }
            .map_err(|error| format!("Could not prepare the selected folder: {error}"))?;
            if creating_new_vault {
                set_new_vault_display_timezone(candidate, display_tz.as_deref())?;
            }
            Ok(())
        },
        |candidate| {
            write_persisted_root(&config_dir, &candidate.display().to_string())
                .map_err(|error| format!("Could not save the selected folder: {error}"))
        },
    )?;

    app.request_restart();
    Ok(())
}

/// Replace a missing previously-selected root without replaying the tutorial.
/// This is deliberately separate from first-run selection: recovery has
/// already completed the user's guided choices.
#[tauri::command]
pub async fn recover_store_root(
    path: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), JinErrorDto> {
    let LaunchState::RootUnavailable { env_locked, .. } = &state.launch else {
        return Err(usage_error("Storage recovery is not available right now."));
    };
    if *env_locked {
        return Err(usage_error(
            "JIN_ROOT is set. Update JIN_ROOT, then restart Jin.",
        ));
    }
    let _serial = state
        .bootstrap_gate
        .lock()
        .map_err(|_| bootstrap_error("Setup state is unavailable.", true))?;
    let config_dir = config_dir_or_err()?;
    let root = PathBuf::from(path.trim());
    validate_first_run_root(&root).map_err(usage_error)?;
    finalize_recovery_with(
        &root,
        |candidate| {
            jin_core::ops::init(candidate)
                .map(|_| ())
                .map_err(|error| format!("Could not prepare the replacement folder: {error}"))
        },
        |candidate| {
            write_persisted_root(&config_dir, &candidate.display().to_string())
                .map_err(|error| format!("Could not save the replacement folder: {error}"))
        },
        |completed| {
            write_first_run_state(&config_dir, completed).map_err(|error| {
                format!(
                    "The replacement folder is ready, but completion could not be saved: {error}"
                )
            })
        },
    )?;
    app.request_restart();
    Ok(())
}

/// Reveal only the immutable workspace root selected at launch. This command
/// accepts no path from the WebView, which keeps storage recovery from becoming
/// a general-purpose OS command launcher.
#[tauri::command]
pub async fn open_workspace_folder(state: tauri::State<'_, AppState>) -> Result<(), JinErrorDto> {
    let root = workspace_folder_for_open(&state.root)?;
    tokio::task::spawn_blocking(move || reveal_workspace_folder(&root))
        .await
        .map_err(|_| bootstrap_error("The workspace folder could not be opened.", true))?
        .map_err(|_| bootstrap_error("The workspace folder could not be opened.", true))
}

/// Recheck a restored persisted root from a `RootUnavailable` process. A
/// restart is mandatory: scheduler and normal services were intentionally not
/// started for this process, so a WebView-only reload would be split-brain.
#[tauri::command]
pub async fn retry_root_unavailable(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), JinErrorDto> {
    let LaunchState::RootUnavailable { .. } = &state.launch else {
        return Err(usage_error("Storage recovery is not available right now."));
    };
    initialize_portable_root_with(&state.root, |root| {
        jin_core::ops::init(root).map(|_| ()).map_err(|error| {
            format!("Jin could not rebuild local state for this workspace: {error}")
        })
    })?;
    let launch = crate::root_resolver::resolve_launch_state(
        std::env::var("JIN_ROOT").ok().as_deref(),
        dirs::home_dir().as_deref(),
        dirs::config_dir().as_deref(),
    )
    .1;
    match root_retry_outcome(&launch)? {
        RootRetryOutcome::RestartRequired => app.request_restart(),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn restored_root_requires_native_restart_before_ready_services_attach() {
        assert!(matches!(
            root_retry_outcome(&LaunchState::Ready {
                root: "/tmp/Jin".to_string(),
            }),
            Ok(RootRetryOutcome::RestartRequired)
        ));
        let error = root_retry_outcome(&LaunchState::RootUnavailable {
            root: "/tmp/Missing".to_string(),
            reason: "missing".to_string(),
            env_locked: false,
        })
        .expect_err("an unavailable root cannot reveal Ready in this process");
        assert!(error.retriable);
    }

    #[test]
    fn portable_retry_rebuilds_device_state_before_restart() {
        let workspace = tempfile::TempDir::new().unwrap();
        let marker = jin_core::Config::portable_workspace_path(workspace.path());
        std::fs::create_dir_all(marker.parent().unwrap()).unwrap();
        std::fs::write(marker, "marker").unwrap();
        let mut initialized = false;

        initialize_portable_root_with(workspace.path(), |_| {
            initialized = true;
            Ok(())
        })
        .unwrap();

        assert!(initialized);
    }

    #[test]
    fn new_vault_timezone_uses_valid_device_timezone_and_ignores_unknown_values() {
        let workspace = tempfile::TempDir::new().unwrap();
        jin_core::ops::init_portable_workspace(workspace.path()).unwrap();

        set_new_vault_display_timezone(workspace.path(), Some("America/Sao_Paulo")).unwrap();
        assert_eq!(
            jin_core::Config::load(workspace.path()).unwrap().display_tz,
            "America/Sao_Paulo"
        );

        let unsupported = tempfile::TempDir::new().unwrap();
        jin_core::ops::init_portable_workspace(unsupported.path()).unwrap();
        set_new_vault_display_timezone(unsupported.path(), Some("Browser/Unknown")).unwrap();
        assert_eq!(
            jin_core::Config::load(unsupported.path())
                .unwrap()
                .display_tz,
            "UTC"
        );
    }

    #[test]
    fn failed_portable_rebuild_keeps_recovery_active() {
        let workspace = tempfile::TempDir::new().unwrap();
        let marker = jin_core::Config::portable_workspace_path(workspace.path());
        std::fs::create_dir_all(marker.parent().unwrap()).unwrap();
        std::fs::write(marker, "marker").unwrap();

        let error = initialize_portable_root_with(workspace.path(), |_| {
            Err("duplicate files still need review".to_string())
        })
        .expect_err("a failed rebuild must prevent the restart path");

        assert!(error.retriable);
        assert!(error.message.contains("duplicate files"));
    }

    #[test]
    fn opening_workspace_requires_an_existing_directory() {
        let workspace = tempfile::TempDir::new().unwrap();
        assert_eq!(
            workspace_folder_for_open(workspace.path()).unwrap(),
            std::fs::canonicalize(workspace.path()).unwrap()
        );
        assert!(workspace_folder_for_open(&workspace.path().join("missing")).is_err());
    }

    #[test]
    fn finish_persists_pending_then_initializes_then_persists_root_then_completes() {
        let events = RefCell::new(Vec::new());
        let saved = RefCell::new(Vec::new());
        let root = std::path::Path::new("/tmp/Jin");
        let mut state = FirstRunState {
            schema_version: 1,
            status: FirstRunStatus::InProgress,
            step: FirstRunStep::Review,
            selected_root: Some(root.display().to_string()),
            storage_mode: FirstRunStorageMode::Unspecified,
        };
        finalize_first_run_with(
            &mut state,
            root,
            |next| {
                saved.borrow_mut().push(next.status.clone());
                events.borrow_mut().push("state");
                Ok(())
            },
            |_| {
                events.borrow_mut().push("init");
                Ok(())
            },
            |_| {
                events.borrow_mut().push("root");
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(&*events.borrow(), &["state", "init", "root", "state"]);
        assert_eq!(
            &*saved.borrow(),
            &[FirstRunStatus::InProgress, FirstRunStatus::Completed]
        );
        assert_eq!(state.status, FirstRunStatus::Completed);
    }

    #[test]
    fn finish_failure_keeps_pending_state_for_a_later_retry() {
        let root = std::path::Path::new("/tmp/Jin");
        let mut state = FirstRunState {
            schema_version: 1,
            status: FirstRunStatus::InProgress,
            step: FirstRunStep::Review,
            selected_root: Some(root.display().to_string()),
            storage_mode: FirstRunStorageMode::Unspecified,
        };
        let error = finalize_first_run_with(
            &mut state,
            root,
            |_| Ok(()),
            |_| Ok(()),
            |_| Err("pointer write failed".to_string()),
        )
        .expect_err("pointer failure must keep setup retryable");
        assert!(error.retriable);
        assert_eq!(state.status, FirstRunStatus::InProgress);

        finalize_first_run_with(&mut state, root, |_| Ok(()), |_| Ok(()), |_| Ok(())).unwrap();
        assert_eq!(state.status, FirstRunStatus::Completed);
    }

    #[test]
    fn existing_vault_attach_keeps_the_prior_setup_state_until_completion() {
        let root = std::path::Path::new("/tmp/Attached");
        let mut state = FirstRunState::default();
        let saved = RefCell::new(Vec::new());

        let error = finalize_existing_vault_with(
            &mut state,
            root,
            |next| {
                saved.borrow_mut().push(next.clone());
                if saved.borrow().len() == 2 {
                    Err("completion state write failed".to_string())
                } else {
                    Ok(())
                }
            },
            |_| Ok(()),
        )
        .expect_err("a failed completion write must preserve setup");

        assert!(error.retriable);
        assert_eq!(saved.borrow()[0], FirstRunState::default());
        assert_eq!(state.status, FirstRunStatus::Completed);
        assert_eq!(state.selected_root.as_deref(), Some("/tmp/Attached"));
    }

    #[test]
    fn recovery_initializes_and_persists_replacement_before_completion() {
        let events = RefCell::new(Vec::new());
        let root = std::path::Path::new("/tmp/Replacement");
        let completed = finalize_recovery_with(
            root,
            |_| {
                events.borrow_mut().push("init");
                Ok(())
            },
            |_| {
                events.borrow_mut().push("root");
                Ok(())
            },
            |_| {
                events.borrow_mut().push("complete");
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(&*events.borrow(), &["init", "root", "complete"]);
        assert_eq!(completed.status, FirstRunStatus::Completed);
        assert_eq!(completed.selected_root.as_deref(), Some("/tmp/Replacement"));
    }
}
