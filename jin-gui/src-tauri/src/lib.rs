//! jin-gui — Tauri 2.x app library.
//!
//! This is the library target used by both:
//!   1. `main.rs` → the runnable Tauri application.
//!   2. `tests/bridge.rs` → headless integration tests calling command functions
//!      directly without the Tauri runtime (VG-GUI-8).
//!
//! Architecture: jin-gui is a PURE CONSUMER of jin-core (ADR-0003 / VG4).
//! It imports jin-core's PUBLIC API only — never rusqlite, never the index module.

pub mod commands;
pub mod error;
pub mod external_links;
#[cfg(target_os = "macos")]
mod macos_maps_navigation;
pub mod notifications;
pub mod root_resolver;
pub mod scheduler;
pub mod state;

/// Build and run the Tauri application.
///
/// `root` — path to the jin root directory (the one containing `.jin/config.toml`).
/// The caller is responsible for calling `jin_core::ops::init(&root)` before `run()`
/// so the root is guaranteed to exist and be initialized.
pub fn run(root: std::path::PathBuf, launch: root_resolver::LaunchState) {
    let notification_delegate = notifications::install_notification_center_delegate();
    match notification_delegate {
        notifications::NotificationDelegateInstallOutcome::PreservedExisting => eprintln!(
            "notification capability warning: preserving an existing macOS Notification Center delegate; notification requests remain enabled, but the existing delegate controls foreground presentation"
        ),
        notifications::NotificationDelegateInstallOutcome::SkippedOffMainThread => eprintln!(
            "notification capability error: macOS notification delegate installation was not on the main thread; notification requests remain enabled, but foreground presentation is unavailable"
        ),
        notifications::NotificationDelegateInstallOutcome::SkippedUnbundled => eprintln!(
            "notification capability unavailable: running outside a bundled .app; run bundled Jin to test notifications"
        ),
        _ => {}
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state::AppState::new(root, launch.clone()))
        .setup(|app| {
            use tauri::Manager;

            let main_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .ok_or_else(|| "Missing main window configuration".to_string())?;
            let allowed = external_links::configured_main_url(app.config(), tauri::is_dev())
                .map_err(|error| format!("Invalid main navigation origin: {error}"))?;
            let policy = external_links::MainNavigationPolicy::new(allowed);
            let main_window = tauri::WebviewWindowBuilder::from_config(app.handle(), main_config)?;
            // Only macOS paints the system Sidebar material behind the WebView.
            // Other platforms retain their normal opaque window and CSS fallback.
            #[cfg(target_os = "macos")]
            let main_window =
                main_window
                    .transparent(true)
                    .effects(tauri::utils::config::WindowEffectsConfig {
                        effects: vec![tauri::utils::WindowEffect::Sidebar],
                        ..Default::default()
                    });
            #[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
            let main_window = main_window
                .on_navigation(move |url| policy.allows(url))
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            #[cfg(target_os = "macos")]
            macos_maps_navigation::install_google_maps_frame_navigation_proxy(&main_window)?;

            let state = app.state::<state::AppState>();
            if matches!(state.launch, root_resolver::LaunchState::Ready { .. }) {
                let calendar_wake = std::sync::Arc::new(tokio::sync::Notify::new());
                scheduler::spawn(
                    app.handle().clone(),
                    state.root.clone(),
                    state.reminder_wake.clone(),
                    calendar_wake.clone(),
                );
                scheduler::spawn_calendar_watch(
                    app.handle().clone(),
                    state.root.clone(),
                    calendar_wake,
                    state.calendar_sync_activity.clone(),
                );
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            external_links::open_external_url,
            commands::link_preview::resolve_note_link_preview,
            // Agenda (hero view — VG-GUI-2)
            commands::agenda::today_agenda,
            commands::agenda::today_projection,
            // Vault-managed content-addressed attachments
            commands::assets::import_attachment,
            commands::assets::import_image_bytes,
            commands::assets::list_attachments,
            commands::assets::repair_attachments,
            commands::assets::resolve_image_attachment,
            // Declarative Notes Collections
            commands::collections::list_collections,
            commands::collections::create_collection,
            commands::collections::rename_collection,
            commands::collections::update_collection_query,
            commands::collections::delete_collection,
            commands::collections::evaluate_collection,
            // Notes
            commands::notes::list_notes,
            commands::notes::get_note,
            commands::notes::search_notes,
            commands::notes::list_note_revisions,
            commands::notes::preview_note_revision,
            commands::notes::create_note,
            commands::linked_creation::create_task_from_note,
            commands::linked_creation::create_event_prep_note,
            commands::linked_creation::review_capture_create_task,
            commands::linked_creation::review_capture_attach_event,
            commands::notes::edit_note,
            commands::notes::set_note_properties,
            commands::notes::delete_note,
            commands::notes::restore_deleted_note,
            commands::notes::archive_note,
            commands::notes::restore_archived_note,
            commands::notes::move_note,
            commands::notes::restore_note_revision,
            // Folders (Wave 2A + folder-mgmt)
            commands::folders::list_folders,
            commands::folders::create_folder,
            commands::folders::rename_folder,
            commands::folders::delete_folder,
            // Tasks
            commands::tasks::list_tasks,
            commands::tasks::get_task,
            commands::tasks::create_task,
            commands::tasks::edit_task,
            commands::tasks::set_task_status,
            commands::tasks::delete_task,
            // Tasks P9: drag/drop reorder
            commands::tasks::move_task,
            commands::tasks::reseed_positions,
            // Jin's durable Notification Center
            commands::notification_center::list_notification_items,
            commands::notification_center::get_notification_item,
            commands::notification_center::notification_center_summary,
            commands::notification_center::invitation_notifications_enabled,
            commands::notification_center::set_invitation_notifications_enabled,
            commands::notification_center::set_notification_read,
            commands::notification_center::defer_notification_item,
            commands::notification_center::dismiss_notification_item,
            commands::notification_center::respond_calendar_invitation,
            commands::notification_center::retry_calendar_invitation,
            commands::notification_center::complete_notification_task,
            // Lists (P3)
            commands::lists::list_lists,
            commands::lists::create_list,
            commands::lists::edit_list,
            commands::lists::reorder_list,
            commands::lists::delete_list,
            commands::lists::preview_workflow_setup,
            commands::lists::apply_workflow_setup,
            commands::lists::create_board_column,
            commands::lists::set_initial_board_column,
            commands::lists::rename_board_column,
            commands::lists::reorder_board_column,
            commands::lists::change_board_column_type,
            commands::lists::set_board_column_color,
            commands::lists::delete_board_column,
            // Sections (P5)
            commands::lists::create_section,
            commands::lists::rename_section,
            commands::lists::reorder_section,
            commands::lists::delete_section,
            // Tags (P4)
            commands::tags::list_tags,
            commands::tags::create_tag,
            commands::tags::set_tag_color,
            commands::tags::rename_tag,
            commands::tags::delete_tag,
            // Events
            commands::events::list_events,
            commands::events::get_event,
            commands::events::get_event_detail,
            commands::events::create_event,
            commands::events::delete_event,
            commands::events::edit_event,
            commands::events::remove_time_block,
            commands::events::create_routed_event,
            commands::events::preview_recurrence,
            commands::events::edit_routed_event,
            commands::events::delete_routed_event,
            // Calendar experience S2: display-timezone truth + sparse edits
            commands::events::calendar_range_projection,
            commands::events::event_temporal_preview,
            commands::events::edit_event_delta,
            commands::events::edit_routed_event_delta,
            // Linking / promotion
            commands::promote::promote_task,
            commands::attach::attach_note,
            commands::link::link,
            // Capture
            commands::capture::capture,
            commands::capture_review::list_capture_review,
            commands::capture_review::set_capture_review,
            // Sync / auth / export
            commands::sync_cmd::run_sync,
            commands::sync_cmd::calendar_sync_activity,
            commands::sync_cmd::sync_calendar_event,
            commands::auth::auth_status,
            commands::auth::auth_login,
            commands::auth::auth_logout,
            commands::google_accounts::list_google_accounts,
            commands::google_accounts::add_google_account,
            commands::google_accounts::connect_new_google_account,
            commands::google_accounts::cancel_google_connection,
            commands::google_accounts::import_google_client_json,
            commands::google_accounts::google_client_configured,
            commands::google_accounts::google_oauth_mode_status,
            commands::google_accounts::set_google_oauth_mode,
            commands::google_accounts::connect_google_account,
            commands::google_accounts::rename_google_account,
            commands::google_accounts::disconnect_google_account,
            commands::google_accounts::refresh_google_calendars,
            commands::google_accounts::refresh_google_event_details,
            commands::google_accounts::set_google_calendar_enabled,
            commands::google_accounts::list_quarantined_sync_operations,
            commands::google_accounts::review_quarantined_sync_operation,
            commands::export::export_files,
            commands::export::app_config,
            commands::export::set_timezones,
            commands::workspace::workspace_status,
            commands::workspace::refresh_workspace_projection,
            commands::workspace::database_health,
            commands::workspace::check_database_health,
            commands::workspace::repair_notification_center,
            commands::workspace::rebuild_database_index,
            commands::workspace::preview_portable_migration,
            commands::workspace::migrate_to_portable_workspace,
            commands::first_run::open_workspace_folder,
            notifications::notification_status,
            notifications::request_notification_permission,
            notifications::open_notification_settings,
            notifications::send_test_notification,
            // Store root (P1 sovereignty — user controls store location)
            commands::store_root::set_store_root,
            commands::store_root::get_store_root,
            commands::store_root::switch_store_root,
            commands::store_root::switch_verified_portable_workspace,
            commands::store_root::close_store_root,
            // First-run setup. These commands are the only bridge surface used
            // before an initialized root exists.
            commands::first_run::get_launch_state,
            commands::first_run::choose_first_run_root,
            commands::first_run::choose_existing_vault_folder,
            commands::first_run::select_first_run_root,
            commands::first_run::select_new_vault,
            commands::first_run::attach_existing_vault,
            commands::first_run::save_first_run_step,
            commands::first_run::complete_first_run,
            commands::first_run::recover_store_root,
            commands::first_run::retry_root_unavailable,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
