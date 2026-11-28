use std::path::Path;

use crate::config::Config;
use crate::{JinError, Result};

/// Initialize a jin root at `root`. Idempotent — re-running does not clobber
/// existing data (only creates missing dirs/files).
///
/// K1: On every call, opens the index and applies the schema (which includes the
/// idempotent ALTER for the `excerpt` column, D5 R1). When the schema sentinel
/// is absent or outdated, or the derived rows still point at a prior vault
/// location, rebuild the projection from canonical files.
pub fn init(root: &Path) -> Result<Config> {
    if Config::is_portable_workspace(root) {
        return init_portable(root);
    }
    if Config::config_path(root).exists() {
        let cfg = Config::load(root)?;
        // K1: schema apply + version-gated one-time rebuild.
        version_gate_rebuild(root, &cfg, false)?;
        return Ok(cfg);
    }

    // Fresh install: create canonical dirs.
    let dirs = [
        root.to_path_buf(),
        root.join("notes"),
        root.join("collections"),
        root.join("tasks"),
        root.join("events"),
        root.join(".jin"),
        root.join(".jin").join("assets").join("sha256"),
        root.join(".jin").join("sync"),
    ];
    for dir in &dirs {
        std::fs::create_dir_all(dir)?;
    }

    // Write config.toml
    let config = Config::new(root.to_path_buf());
    config.save()?;

    // Create a stub .jin/sync/audit.jsonl (empty)
    let audit_path = root.join(".jin").join("sync").join("audit.jsonl");
    if !audit_path.exists() {
        std::fs::write(&audit_path, "")?;
    }

    // K1: set initial version sentinel on fresh index (no rebuild needed — empty).
    version_gate_rebuild(root, &config, false)?;

    Ok(config)
}

/// Open and prepare an initialized vault without creating one when sync has
/// not supplied the selected vault's metadata yet.
pub fn init_existing(root: &Path) -> Result<Config> {
    if Config::is_portable_workspace(root) {
        return init_portable(root);
    }
    if Config::config_path(root).exists() {
        let config = Config::load(root)?;
        // Legacy vaults keep their derived index beside canonical files. A
        // current schema sentinel from another device says nothing about
        // whether that index includes files that have just arrived through a
        // synchronizer, so attachment always rebuilds the projection.
        version_gate_rebuild(root, &config, true)?;
        return Ok(config);
    }
    Err(JinError::NotInitialized {
        path: root.display().to_string(),
    })
}

/// Initialize a workspace intended for a generic synchronized folder. Only
/// canonical content and an intentionally tiny format marker live in `root`.
/// All mutable implementation state is initialized under the per-device
/// runtime directory selected by `Config::runtime_dir_for`.
pub fn init_portable(root: &Path) -> Result<Config> {
    let runtime_dir = Config::shared_state_dir(root)?.ok_or_else(|| {
        JinError::Integrity("portable initialization requires a workspace marker".to_string())
    })?;
    if runtime_dir.join(crate::config::CONFIG_FILENAME).exists() {
        let cfg = Config::load(root)?;
        crate::google::route_ownership::backfill_identities(
            &cfg.events_dir(),
            &cfg.google_registry,
        )?;
        crate::google::route_ownership::backfill_remote_bindings(
            &cfg.events_dir(),
            &cfg.sync_dir(),
            &cfg.google_registry,
        )?;
        version_gate_rebuild(root, &cfg, false)?;
        return Ok(cfg);
    }
    let dirs = [
        root.to_path_buf(),
        root.join("notes"),
        root.join("collections"),
        root.join("tasks"),
        root.join("events"),
        root.join(".jin").join("assets").join("sha256"),
    ];
    for dir in &dirs {
        std::fs::create_dir_all(dir)?;
    }
    let config = Config::new_portable(root.to_path_buf())?;
    std::fs::create_dir_all(config.jin_dir())?;
    config.save()?;
    version_gate_rebuild(root, &config, false)?;
    Ok(config)
}

/// Explicit creation path for users selecting a cloud, NAS, or ordinary shared
/// folder. Existing workspaces remain on the legacy layout until migrated by a
/// future dedicated operation.
pub fn init_portable_workspace(root: &Path) -> Result<Config> {
    if root.join(".jin").join("config.toml").exists()
        && !Config::is_portable_workspace(root)
        && !Config::has_portable_tripwire(root)
    {
        return Err(JinError::InvalidInput(
            "this is an existing legacy Jin workspace; export it and import into a fresh folder before enabling portable workspace mode".to_string(),
        ));
    }
    if Config::is_portable_workspace(root) {
        return init(root);
    }
    std::fs::create_dir_all(root.join(".jin"))?;
    Config::create_portable_workspace(root)?;
    init_portable(root)
}

/// K1 implementation: open the index (which applies the schema migration),
/// and if the schema version sentinel is missing or outdated run a full rebuild
/// to populate the `excerpt` column for pre-existing notes, then set the sentinel.
fn version_gate_rebuild(root: &Path, cfg: &Config, force: bool) -> Result<()> {
    use crate::index;
    use crate::index::schema;

    let conn = index::open(&cfg.index_path())?;
    if !force
        && schema::is_current_version(&conn).map_err(JinError::Index)?
        && projection_paths_match_root(&conn, root)?
    {
        // Already up-to-date; nothing to do.
        return Ok(());
    }

    // Drop the connection before rebuild (rebuild opens its own connection).
    drop(conn);

    // Rebuild must succeed before the version is acknowledged. In particular,
    // a blocked canonical operation keeps the old/missing sentinel so startup
    // retries the upgrade after explicit conflict resolution.
    super::api::refresh(root)?;

    // Set the sentinel so this runs only once per schema version.
    let conn2 = index::open(&cfg.index_path())?;
    schema::set_version(&conn2).map_err(JinError::Index)?;

    Ok(())
}

/// Older indexes retain absolute paths. Detect every stale row during
/// initialization so an interrupted older migration cannot reach a controller
/// before the canonical projection is rebuilt.
fn projection_paths_match_root(conn: &rusqlite::Connection, root: &Path) -> Result<bool> {
    for table in ["notes", "tasks", "events", "lists", "tags"] {
        let mut statement = conn
            .prepare(&format!("SELECT file_path FROM {table}"))
            .map_err(JinError::Index)?;
        let paths = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(JinError::Index)?;
        for path in paths {
            let path = path.map_err(JinError::Index)?;
            let path = Path::new(&path);
            if path.is_absolute() && !path.starts_with(root) {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn init_creates_layout() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();

        let cfg = init(root).unwrap();
        assert_eq!(cfg.schema_version, 1);
        assert!(root.join("notes").is_dir());
        assert!(root.join("tasks").is_dir());
        assert!(root.join("events").is_dir());
        assert!(root.join(".jin").is_dir());
        assert!(root.join(".jin").join("sync").is_dir());
        assert!(root.join(".jin").join("config.toml").is_file());
    }

    #[test]
    fn init_is_idempotent() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();

        // Write a file to notes/; it must survive second init
        init(root).unwrap();
        let sentinel = root.join("notes").join("sentinel.txt");
        std::fs::write(&sentinel, "keep me").unwrap();

        // Second init
        init(root).unwrap();
        assert!(
            sentinel.exists(),
            "sentinel should not be deleted by re-init"
        );
    }

    #[test]
    fn init_existing_never_creates_a_missing_or_empty_vault() {
        let parent = TempDir::new().unwrap();
        let missing = parent.path().join("missing");
        assert!(init_existing(&missing).is_err());

        let empty = TempDir::new().unwrap();
        assert!(init_existing(empty.path()).is_err());
        assert!(!empty.path().join(".jin").exists());
    }

    #[test]
    fn init_existing_rebuilds_a_current_legacy_index_from_newly_synced_files() {
        use crate::ops::notes::{create_note, CreateNoteParams};

        let source = TempDir::new().unwrap();
        let target = TempDir::new().unwrap();
        init(source.path()).unwrap();
        init(target.path()).unwrap();

        let _note = create_note(
            &source.path().join("notes"),
            CreateNoteParams {
                title: "Synced after index".to_string(),
                body: "canonical content".to_string(),
                tags: vec![],
                folder: String::new(),
            },
        )
        .unwrap();
        let source_note = std::fs::read_dir(source.path().join("notes"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let target_note = target
            .path()
            .join("notes")
            .join(source_note.file_name().unwrap());
        std::fs::copy(source_note, target_note).unwrap();

        init_existing(target.path()).unwrap();
        let notes = crate::ops::api::list_notes(target.path(), false, None, None).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].title, "Synced after index");
    }

    #[test]
    fn init_rebuilds_a_current_index_after_a_legacy_vault_is_moved() {
        use crate::model::event::{TemporalValue, ValueType};
        use crate::ops::events::{create_event, CreateEventParams};
        use crate::ops::lists::{create_list, CreateListParams};
        use crate::ops::notes::{create_note, CreateNoteParams};

        let parent = TempDir::new().unwrap();
        let original = parent.path().join("old-nextcloud-location");
        let relocated = parent.path().join("new-nextcloud-location");
        init(&original).unwrap();

        let note = create_note(
            &original.join("notes"),
            CreateNoteParams {
                title: "Relocated note".to_string(),
                body: "canonical note body".to_string(),
                tags: vec![],
                folder: String::new(),
            },
        )
        .unwrap();
        create_list(
            &original,
            CreateListParams {
                name: "Relocated list".to_string(),
                color: "accent".to_string(),
                icon: "list".to_string(),
                parent_id: None,
                workflow_kind: None,
            },
        )
        .unwrap();
        let today = chrono::Local::now().date_naive();
        let event = create_event(
            &original.join("events"),
            CreateEventParams {
                title: "Relocated event".to_string(),
                body: String::new(),
                start: TemporalValue::Date(today),
                end: TemporalValue::Date(today.succ_opt().unwrap()),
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
        .unwrap();
        crate::ops::api::refresh(&original).unwrap();

        // Simulate an index created by an older Jin release. Its schema is
        // current, but it serializes this canonical path as an absolute path
        // under the old synchronizer location.
        let source_note_path =
            crate::store::fs::find_note_path(&original.join("notes"), &note.frontmatter.id)
                .unwrap();
        let expected_note_path = source_note_path
            .strip_prefix(&original)
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let config = Config::load(&original).unwrap();
        let conn = crate::index::open(&config.index_path()).unwrap();
        let source_note_path = source_note_path.to_string_lossy().into_owned();
        conn.execute(
            "UPDATE notes SET file_path = ?1 WHERE id = ?2",
            [&source_note_path, &note.frontmatter.id],
        )
        .unwrap();
        drop(conn);

        std::fs::rename(&original, &relocated).unwrap();
        init(&relocated).unwrap();

        assert_eq!(
            crate::ops::api::get_note(&relocated, &note.frontmatter.id)
                .unwrap()
                .body_markdown
                .as_deref(),
            Some("canonical note body")
        );
        assert!(crate::ops::api::list_lists(&relocated)
            .unwrap()
            .iter()
            .any(|list| list.name == "Relocated list"));
        assert_eq!(
            crate::ops::api::get_event(&relocated, &event.frontmatter.id)
                .unwrap()
                .title,
            "Relocated event"
        );
        assert!(crate::ops::api::today_projection_for_date(&relocated, Some(today)).is_ok());

        let config = Config::load(&relocated).unwrap();
        let conn = crate::index::open(&config.index_path()).unwrap();
        let note_path: String = conn
            .query_row(
                "SELECT file_path FROM notes WHERE id = ?1",
                [&note.frontmatter.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(note_path, expected_note_path);
    }

    #[test]
    fn current_relative_projection_survives_a_legacy_vault_move() {
        use crate::ops::notes::{create_note, CreateNoteParams};

        let parent = TempDir::new().unwrap();
        let original = parent.path().join("first-device");
        let relocated = parent.path().join("second-device");
        init(&original).unwrap();
        let note = create_note(
            &original.join("notes"),
            CreateNoteParams {
                title: "Portable projection".to_string(),
                body: "same canonical note".to_string(),
                tags: vec![],
                folder: String::new(),
            },
        )
        .unwrap();
        crate::ops::api::refresh(&original).unwrap();
        let expected_note_path =
            crate::store::fs::find_note_path(&original.join("notes"), &note.frontmatter.id)
                .unwrap()
                .strip_prefix(&original)
                .unwrap()
                .to_string_lossy()
                .into_owned();

        std::fs::rename(&original, &relocated).unwrap();
        init(&relocated).unwrap();

        assert_eq!(
            crate::ops::api::get_note(&relocated, &note.frontmatter.id)
                .unwrap()
                .body_markdown
                .as_deref(),
            Some("same canonical note")
        );
        let config = Config::load(&relocated).unwrap();
        let conn = crate::index::open(&config.index_path()).unwrap();
        let path: String = conn
            .query_row(
                "SELECT file_path FROM notes WHERE id = ?1",
                [&note.frontmatter.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(path, expected_note_path);
    }

    #[test]
    fn version_gate_preserves_old_sentinel_when_recovery_is_blocked() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        let cfg = init(root).unwrap();
        let conn = crate::index::open(&cfg.index_path()).unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', 'old')",
            [],
        )
        .unwrap();
        drop(conn);

        let target = root.join("tasks/version-conflict.md");
        crate::store::fs::atomic_write(&target, b"before").unwrap();
        crate::ops::recoverable_operations::stage_test_operation(
            root,
            "blocked-upgrade",
            "event-1",
            vec![crate::ops::recoverable_operations::TargetPlan {
                canonical_path: target.clone(),
                before: Some(b"before".to_vec()),
                post: Some(b"post".to_vec()),
            }],
        )
        .unwrap();
        crate::store::fs::atomic_write(&target, b"external").unwrap();

        assert!(init(root).is_err());
        let conn = crate::index::open(&cfg.index_path()).unwrap();
        let stored: String = conn
            .query_row(
                "SELECT value FROM schema_meta WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored, "old");
        drop(conn);

        std::fs::remove_dir_all(root.join(".jin/operations/blocked-upgrade")).unwrap();
        init(root).unwrap();
        let conn = crate::index::open(&cfg.index_path()).unwrap();
        assert!(crate::index::schema::is_current_version(&conn).unwrap());
    }

    /// VG-K1: pre-existing notes get their excerpt populated after one init call.
    #[test]
    fn vg_k1_pre_existing_notes_get_excerpt_populated() {
        use crate::index;
        use crate::index::schema;
        use rusqlite::OptionalExtension;

        let tmp = TempDir::new().unwrap();
        let root = tmp.path();

        // 1. Perform a first init so the root + index exist.
        let cfg = init(root).unwrap();
        let index_path = cfg.index_path();

        // 2. Create a note file directly (simulates a pre-existing note).
        let note_body = "This is the pre-existing note body.";
        let note_id = "01TESTPRE000000000000000001";
        let note_path = root.join("notes").join(format!("{}.md", note_id));
        let note_content = format!(
            "---\nid: {}\ntype: note\ntitle: Pre-Existing\ncreated: 2026-01-01T00:00:00+00:00\nupdated: 2026-01-01T00:00:00+00:00\nstatus: active\n---\n{}",
            note_id, note_body
        );
        std::fs::write(&note_path, &note_content).unwrap();

        // 3. Reset the version sentinel so init thinks it's on an old schema.
        {
            let conn = index::open(&index_path).unwrap();
            conn.execute("DELETE FROM schema_meta WHERE key = 'schema_version'", [])
                .unwrap();
        }

        // 4. Call init again — it should detect the missing sentinel and rebuild.
        init(root).unwrap();

        // 5. Open the index and verify the note has a populated excerpt.
        let conn = index::open(&index_path).unwrap();
        let excerpt: Option<String> = conn
            .query_row(
                "SELECT excerpt FROM notes WHERE id = ?1",
                rusqlite::params![note_id],
                |r| r.get(0),
            )
            .optional()
            .unwrap();
        assert!(excerpt.is_some(), "note must appear in index after rebuild");
        let excerpt = excerpt.unwrap();
        assert!(
            !excerpt.is_empty(),
            "excerpt must be populated (non-empty) after version-gated rebuild"
        );
        assert!(
            excerpt.contains("pre-existing note body"),
            "excerpt must contain content from the note body"
        );

        // 6. Version sentinel must now be set.
        assert!(
            schema::is_current_version(&conn).unwrap(),
            "schema version sentinel must be set after version-gated rebuild"
        );
    }

    /// VG-K1-FOLDER (Issue 6): a note placed in a SUBFOLDER before the version-gate
    /// rebuild must have its `folder_path` column populated correctly — NOT left as "".
    ///
    /// This mirrors the Wave-1 `vg_k1_pre_existing_notes_get_excerpt_populated` test
    /// but proves the folder_path column (Wave 2A) is also populated during rebuild.
    #[test]
    fn vg_k1_foldered_note_gets_folder_path_populated_on_rebuild() {
        use crate::index;
        use crate::index::schema;
        use rusqlite::OptionalExtension;

        let tmp = TempDir::new().unwrap();
        let root = tmp.path();

        // 1. Perform a first init so the root + index + notes/ dir exist.
        let cfg = init(root).unwrap();
        let index_path = cfg.index_path();
        let notes_dir = cfg.notes_dir();

        // 2. Create a subfolder and place a note file inside it directly
        //    (simulates a note that existed before the version-gate rebuild).
        let subfolder = notes_dir.join("ProjectX");
        std::fs::create_dir_all(&subfolder).unwrap();

        let note_id = "01TESTFOLDER00000000000001";
        let note_body = "This note lives in ProjectX.";
        let note_path = subfolder.join(format!("{}--my-foldered-note.md", note_id));
        let note_content = format!(
            "---\nid: {}\ntype: note\ntitle: My Foldered Note\ncreated: 2026-01-01T00:00:00+00:00\nupdated: 2026-01-01T00:00:00+00:00\nstatus: active\ntags: []\nlinks: []\n---\n{}",
            note_id, note_body
        );
        std::fs::write(&note_path, &note_content).unwrap();

        // 3. Reset the version sentinel so init thinks the schema is stale
        //    (forcing a full rebuild on the next init call).
        {
            let conn = index::open(&index_path).unwrap();
            conn.execute("DELETE FROM schema_meta WHERE key = 'schema_version'", [])
                .unwrap();
        }

        // 4. Call init again — it must detect the stale sentinel and rebuild.
        init(root).unwrap();

        // 5. Open the index and verify the note's folder_path is "ProjectX" (not "").
        let conn = index::open(&index_path).unwrap();
        let folder_path: Option<String> = conn
            .query_row(
                "SELECT folder_path FROM notes WHERE id = ?1",
                rusqlite::params![note_id],
                |r| r.get(0),
            )
            .optional()
            .unwrap();

        assert!(
            folder_path.is_some(),
            "VG-K1-FOLDER: note must appear in index after version-gated rebuild"
        );
        let folder_path = folder_path.unwrap();
        assert_eq!(
            folder_path, "ProjectX",
            "VG-K1-FOLDER: folder_path must be 'ProjectX' (not '') after rebuild; got: {:?}",
            folder_path
        );

        // 6. Version sentinel must now be set.
        assert!(
            schema::is_current_version(&conn).unwrap(),
            "VG-K1-FOLDER: schema version sentinel must be set after version-gated rebuild"
        );
    }
}
