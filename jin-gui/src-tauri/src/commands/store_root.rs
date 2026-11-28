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

fn prepare_store_root(path: &str, state: &AppState) -> Result<(), JinErrorDto> {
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
