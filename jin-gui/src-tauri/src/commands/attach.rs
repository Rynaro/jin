//! attach_note command.

use std::path::Path;

use serde::Serialize;

use jin_core::model::EdgeType;
use jin_core::ops::{api, attach};

use crate::error::JinErrorDto;
use crate::state::AppState;

#[derive(Debug, Serialize)]
pub struct LinkResultDto {
    pub edge_type: String,
    pub source_id: String,
    pub target_id: String,
}

pub fn attach_note_fn(
    root: &Path,
    note_id: String,
    target_id: String,
    kind: Option<String>,
) -> Result<LinkResultDto, JinErrorDto> {
    let edge_type = kind
        .as_deref()
        .map(|k| {
            EdgeType::parse(k).ok_or_else(|| JinErrorDto {
                code: 2,
                kind: "usage".to_string(),
                message: format!(
                    "unknown edge kind '{}'; expected: derived-from, prep-for, references",
                    k
                ),
                retriable: false,
                details: None,
            })
        })
        .transpose()?;

    let et =
        attach::attach_note(root, &note_id, &target_id, edge_type).map_err(JinErrorDto::from)?;

    api::refresh(root).map_err(JinErrorDto::from)?;

    Ok(LinkResultDto {
        edge_type: et.to_string(),
        source_id: note_id,
        target_id,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn attach_note(
    state: tauri::State<'_, AppState>,
    note_id: String,
    target_id: String,
    kind: Option<String>,
) -> Result<LinkResultDto, JinErrorDto> {
    attach_note_fn(&state.root, note_id, target_id, kind)
}

#[cfg(test)]
mod ipc_tests {
    use super::*;
    use chrono::NaiveDate;
    use jin_core::model::{EventSource, TemporalValue, ValueType};
    use jin_core::ops::{events, notes};

    fn local_event(root: &Path, title: &str) -> jin_core::model::Event {
        events::create_event(
            &root.join("events"),
            events::CreateEventParams {
                title: title.into(),
                body: String::new(),
                start: TemporalValue::Date(NaiveDate::from_ymd_opt(2026, 12, 1).unwrap()),
                end: TemporalValue::Date(NaiveDate::from_ymd_opt(2026, 12, 2).unwrap()),
                start_value_type: ValueType::Date,
                end_value_type: ValueType::Date,
                is_all_day: true,
                start_tzid: None,
                end_tzid: None,
                floating: false,
                ical_uid: None,
                description: None,
                location: None,
                attendees: None,
                conference_data: None,
                reminders: None,
            },
        )
        .unwrap()
    }

    fn invoke_attach(
        app: &tauri::App<tauri::test::MockRuntime>,
        note_id: &str,
        event_id: &str,
    ) -> serde_json::Value {
        let webview = tauri::WebviewWindowBuilder::new(
            app,
            format!("attach-{}", event_id),
            Default::default(),
        )
        .build()
        .unwrap();
        tauri::test::get_ipc_response(&webview, tauri::webview::InvokeRequest {
            cmd: "attach_note".into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: tauri::ipc::InvokeBody::Json(serde_json::json!({"note_id": note_id, "target_id": event_id, "kind": "prep-for"})),
            headers: Default::default(), invoke_key: tauri::test::INVOKE_KEY.to_string(),
        }).unwrap().deserialize().unwrap()
    }

    #[test]
    fn snake_case_note_attachment_arguments_reach_the_backend() {
        let root = tempfile::tempdir().unwrap();
        jin_core::ops::init(root.path()).unwrap();
        let app = tauri::test::mock_builder()
            .manage(AppState::new(
                root.path().to_path_buf(),
                crate::root_resolver::LaunchState::Ready {
                    root: root.path().to_string_lossy().into_owned(),
                },
            ))
            .invoke_handler(tauri::generate_handler![attach_note])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let response = tauri::test::get_ipc_response(
            &webview,
            tauri::webview::InvokeRequest {
                cmd: "attach_note".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(serde_json::json!({
                    "note_id": "missing-note",
                    "target_id": "missing-event",
                    "kind": "prep-for"
                })),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize::<serde_json::Value>().unwrap());
        // The domain NotFound proves both snake_case fields deserialized. A
        // casing mismatch is rejected by Tauri before the command is invoked.
        assert!(response.unwrap_err().is_object());
    }

    #[test]
    fn tauri_attachment_persists_local_and_google_occurrence_backlinks_after_rebuild() {
        let root = tempfile::tempdir().unwrap();
        jin_core::ops::init(root.path()).unwrap();
        let note = notes::create_note(
            &root.path().join("notes"),
            notes::CreateNoteParams {
                title: "Prep".into(),
                body: String::new(),
                tags: vec![],
                folder: String::new(),
            },
        )
        .unwrap();
        let local = local_event(root.path(), "Local");
        let mut google_occurrence = local_event(root.path(), "Google occurrence");
        google_occurrence.frontmatter.source = EventSource::Google;
        google_occurrence.frontmatter.authority = EventSource::Google;
        google_occurrence.frontmatter.recurring_event_id = Some("google-master".into());
        google_occurrence.frontmatter.original_start =
            Some(google_occurrence.frontmatter.start.clone());
        jin_core::store::fs::write_event(&root.path().join("events"), &google_occurrence).unwrap();
        jin_core::ops::api::refresh(root.path()).unwrap();
        let app = tauri::test::mock_builder()
            .manage(AppState::new(
                root.path().to_path_buf(),
                crate::root_resolver::LaunchState::Ready {
                    root: root.path().to_string_lossy().into_owned(),
                },
            ))
            .invoke_handler(tauri::generate_handler![attach_note])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();

        for event in [&local, &google_occurrence] {
            let result = invoke_attach(&app, note.id(), event.id());
            assert_eq!(result["edge_type"], "prep-for");
            jin_core::ops::api::refresh(root.path()).unwrap();
            let dto = jin_core::ops::api::get_event(root.path(), event.id()).unwrap();
            assert!(dto
                .backlinks
                .iter()
                .any(|link| link.source_id == note.id() && link.edge_type == "prep-for"));
        }
    }
}
