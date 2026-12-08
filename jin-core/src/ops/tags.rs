//! Tag operations — auto-create, list, recolor (§1.3 / EPIC P4).
//!
//! Source of truth:
//!   - Tag membership:  note and task frontmatter `tags` (vec of slugs)
//!   - Tag metadata:    `<root>/tags/<slug>.md`
//!
//! The index `tags` + `task_tags` tables are derived and rebuilt on demand.

use chrono::Local;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::dto::tag::TagDto;
use crate::index::{self, query};
use crate::model::tag::{Tag, TagFrontmatter};
use crate::store::fs;
use crate::{Config, JinError, Result};

use super::lists::{normalize_color, JIN_PALETTE};

// ── Slug helpers ──────────────────────────────────────────────────────────────

/// Slugify a user-supplied tag input: lowercase, alphanumeric + hyphens only,
/// strip leading/trailing hyphens, collapse runs of hyphens.
pub fn slugify_tag(input: &str) -> String {
    let s: String = input
        .chars()
        .flat_map(char::to_lowercase)
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect();
    let mut out = String::with_capacity(s.len());
    let mut prev_dash = false;
    for c in s.chars() {
        if c == '-' {
            if !prev_dash {
                out.push(c);
            }
            prev_dash = true;
        } else {
            out.push(c);
            prev_dash = false;
        }
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        "untagged".to_string()
    } else {
        out
    }
}

/// Create a named tag with a stable slug and deterministic palette color.
/// The exclusive filesystem create prevents a concurrent creator from being overwritten.
pub fn create_tag(root: &Path, name: String) -> Result<TagDto> {
    let name = name.trim();
    let slug = slugify_tag(name);
    if !name.chars().any(char::is_alphanumeric) {
        return Err(JinError::InvalidInput(
            "tag name must contain letters or numbers".into(),
        ));
    }
    if list_tags(root)?.iter().any(|tag| tag.slug == slug) {
        return Err(JinError::InvalidInput(format!(
            "tag already exists: {slug}"
        )));
    }
    let cfg = Config::load(root)?;
    let now = Local::now().fixed_offset();
    let tag = Tag {
        frontmatter: TagFrontmatter {
            slug: slug.clone(),
            kind: "tag".into(),
            name: name.to_string(),
            color: default_tag_color(&slug).into(),
            created: now,
        },
        body: String::new(),
    };
    fs::create_tag(&cfg.tags_dir(), &tag)?;
    crate::ops::api::refresh(root)?;
    tag_dto(root, &slug, name, &tag.frontmatter.color)
}

/// Deterministic default color for a tag: stable hash of slug → Jin palette index.
pub fn default_tag_color(slug: &str) -> &'static str {
    let hash: usize = slug
        .bytes()
        .fold(0usize, |acc, b| acc.wrapping_add(b as usize));
    let idx = hash % JIN_PALETTE.len();
    JIN_PALETTE[idx]
}

fn display_tag_color(color: &str) -> String {
    match color.trim().to_ascii_lowercase().as_str() {
        "blue" => "sky".to_string(),
        "red" => "danger".to_string(),
        "green" => "success".to_string(),
        "yellow" => "warning".to_string(),
        _ => normalize_color(color).unwrap_or_else(|_| "accent".to_string()),
    }
}

// ── Public ops ────────────────────────────────────────────────────────────────

/// Idempotently ensure `tags/<slug>.md` exists. Creates it with a deterministic
/// default color if absent. Returns the `Tag`.
pub fn ensure_tag(root: &Path, slug: &str) -> Result<Tag> {
    let cfg = Config::load(root)?;
    let tags_dir = cfg.tags_dir();
    if let Ok(path) = fs::find_tag_path(&tags_dir, slug) {
        return fs::read_tag(&path);
    }

    let now = Local::now().fixed_offset();
    let color = default_tag_color(slug);
    let fm = TagFrontmatter {
        slug: slug.to_string(),
        kind: "tag".to_string(),
        name: slug.to_string(), // name = slug by default; user can rename via set_tag_color
        color: display_tag_color(color),
        created: now,
    };
    let tag = Tag {
        frontmatter: fm,
        body: String::new(),
    };
    fs::write_tag(&tags_dir, &tag)?;
    Ok(tag)
}

/// List all tags from the index with their task_count.
pub fn list_tags(root: &Path) -> Result<Vec<TagDto>> {
    let cfg = Config::load(root)?;
    let conn = index::open(&cfg.index_path())?;
    let rows = query::list_tags(&conn).map_err(JinError::Index)?;
    let mut metadata = BTreeMap::new();
    for row in rows {
        metadata.insert(row.slug, (row.name, row.color));
    }
    let mut members: BTreeSet<String> = query::note_tag_slugs(&conn)
        .map_err(JinError::Index)?
        .into_iter()
        .collect();
    let task_counts: BTreeMap<String, u32> = query::task_tag_counts(&conn)
        .map_err(JinError::Index)?
        .into_iter()
        .collect();
    members.extend(task_counts.keys().cloned());
    members.extend(metadata.keys().cloned());
    Ok(members
        .into_iter()
        .map(|slug| {
            let meta = metadata.get(&slug);
            TagDto {
                name: meta
                    .map(|tag| tag.0.clone())
                    .unwrap_or_else(|| slug.clone()),
                color: meta
                    .map(|tag| display_tag_color(&tag.1))
                    .unwrap_or_else(|| default_tag_color(&slug).to_string()),
                task_count: task_counts.get(&slug).copied().unwrap_or_default(),
                slug,
            }
        })
        .collect())
}

/// Update the color of a tag. Writes the file and refreshes the index.
pub fn set_tag_color(root: &Path, slug: &str, color: String) -> Result<TagDto> {
    let cfg = Config::load(root)?;
    let tags_dir = cfg.tags_dir();
    let color = normalize_color(&color)?;
    let mut tag = ensure_tag(root, slug)?;
    tag.frontmatter.color = color.clone();
    fs::write_tag(&tags_dir, &tag)?;
    crate::ops::api::refresh(root)?;

    // Recount from index.
    let cfg2 = Config::load(root)?;
    let conn = index::open(&cfg2.index_path())?;
    let task_count =
        query::count_non_deleted_tasks_for_tag(&conn, slug).map_err(JinError::Index)? as u32;

    Ok(TagDto {
        slug: slug.to_string(),
        name: tag.frontmatter.name.clone(),
        color,
        task_count,
    })
}

/// Rename a tag's display label. Its slug remains the stable canonical membership
/// key, preserving notes, tasks, and saved collection filters without rewrites.
pub fn rename_tag(root: &Path, slug: &str, name: String) -> Result<TagDto> {
    let cfg = Config::load(root)?;
    let mut tag = ensure_tag(root, slug)?;
    tag.frontmatter.name = if name.trim().is_empty() {
        tag.frontmatter.slug.clone()
    } else {
        name.trim().to_string()
    };
    fs::write_tag(&cfg.tags_dir(), &tag)?;
    crate::ops::api::refresh(root)?;
    tag_dto(
        root,
        &tag.frontmatter.slug,
        &tag.frontmatter.name,
        &tag.frontmatter.color,
    )
}

/// Delete a tag definition and remove its membership from canonical records.
/// Records survive unchanged apart from the requested tag removal.
pub fn delete_tag(root: &Path, slug: &str) -> Result<()> {
    let cfg = Config::load(root)?;
    for path in fs::list_note_paths(&cfg.notes_dir())? {
        let note = fs::read_note(&path)?;
        if !note.is_deleted() && note.frontmatter.tags.iter().any(|item| item == slug) {
            super::notes::edit_note(
                &cfg.notes_dir(),
                note.id(),
                super::notes::EditNoteParams {
                    title: None,
                    body: None,
                    add_tags: vec![],
                    rm_tags: vec![slug.to_string()],
                    properties: None,
                    expected_revision: None,
                },
            )?;
        }
    }
    for path in fs::list_task_paths(&cfg.tasks_dir())? {
        let mut task = fs::read_task(&path)?;
        let before = task.frontmatter.tags.len();
        task.frontmatter.tags.retain(|tag| tag != slug);
        if task.frontmatter.tags.len() != before {
            fs::write_task(&cfg.tasks_dir(), &task)?;
        }
    }
    if let Ok(tag_path) = fs::find_tag_path(&cfg.tags_dir(), slug) {
        std::fs::remove_file(tag_path)?;
    }
    crate::ops::api::refresh(root)?;
    Ok(())
}

fn tag_dto(root: &Path, slug: &str, name: &str, color: &str) -> Result<TagDto> {
    let cfg = Config::load(root)?;
    let conn = index::open(&cfg.index_path())?;
    let task_count =
        query::count_non_deleted_tasks_for_tag(&conn, slug).map_err(JinError::Index)? as u32;
    Ok(TagDto {
        slug: slug.to_string(),
        name: name.to_string(),
        color: display_tag_color(color),
        task_count,
    })
}

// ── Tests ─────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ops;
    use crate::ops::tasks::{create_task, edit_task, CreateTaskParams, EditTaskParams};
    use crate::store::fs as store_fs;
    use tempfile::TempDir;

    fn init_store() -> TempDir {
        let tmp = TempDir::new().unwrap();
        ops::init(tmp.path()).unwrap();
        tmp
    }

    /// VG-P4: slugify_tag works correctly.
    #[test]
    fn vg_p4_slugify_tag_basic() {
        assert_eq!(slugify_tag("Email"), "email");
        assert_eq!(slugify_tag("work email"), "work-email");
        assert_eq!(slugify_tag("  hello  "), "hello");
        assert_eq!(slugify_tag("#email"), "email");
        assert_eq!(slugify_tag("!!!"), "untagged");
    }

    /// VG-P4: default_tag_color is deterministic and in palette.
    #[test]
    fn vg_p4_default_tag_color_deterministic() {
        let c1 = default_tag_color("email");
        let c2 = default_tag_color("email");
        assert_eq!(c1, c2, "same slug must produce same color");
        assert!(JIN_PALETTE.contains(&c1), "color must be in palette");
    }

    /// VG-P4: ensure_tag creates the tag file on first call; idempotent on second.
    #[test]
    fn vg_p4_ensure_tag_creates_and_is_idempotent() {
        let tmp = init_store();
        let root = tmp.path();

        ensure_tag(root, "email").unwrap();

        let cfg = Config::load(root).unwrap();
        let tag_path = cfg.tags_dir().join("email.md");
        assert!(tag_path.exists(), "email.md must exist");

        let tag = store_fs::read_tag(&tag_path).unwrap();
        assert_eq!(tag.frontmatter.slug, "email");

        // Second call must be idempotent.
        let before = std::fs::read(&tag_path).unwrap();
        ensure_tag(root, "email").unwrap();
        let after = std::fs::read(&tag_path).unwrap();
        assert_eq!(before, after, "second ensure_tag must not change the file");
    }

    #[test]
    fn list_tags_includes_note_only_membership_from_index() {
        let tmp = init_store();
        let root = tmp.path();
        let cfg = Config::load(root).unwrap();
        crate::ops::notes::create_note(
            &cfg.notes_dir(),
            crate::ops::notes::CreateNoteParams {
                title: "Legacy note".into(),
                body: String::new(),
                tags: vec!["legacy-only".into()],
                folder: String::new(),
            },
        )
        .unwrap();
        let archived = crate::ops::notes::create_note(
            &cfg.notes_dir(),
            crate::ops::notes::CreateNoteParams {
                title: "Archived legacy note".into(),
                body: String::new(),
                tags: vec!["archived-only".into()],
                folder: String::new(),
            },
        )
        .unwrap();
        crate::ops::notes::archive_note(&cfg.notes_dir(), archived.id()).unwrap();
        crate::ops::api::refresh(root).unwrap();
        let listed = list_tags(root).unwrap();
        let tag = listed.iter().find(|tag| tag.slug == "legacy-only").unwrap();
        assert_eq!(tag.name, "legacy-only");
        assert!(listed.iter().any(|tag| tag.slug == "archived-only"));
    }

    #[test]
    fn create_tag_supports_unicode_and_rejects_existing_legacy_membership() {
        let tmp = init_store();
        let root = tmp.path();
        let untagged = create_tag(root, "Untagged".into()).unwrap();
        assert_eq!(untagged.slug, "untagged");
        assert_eq!(untagged.name, "Untagged");
        let created = create_tag(root, "東京・仕事".into()).unwrap();
        assert_eq!(created.slug, "東京-仕事");
        assert_eq!(created.name, "東京・仕事");
        assert!(create_tag(root, "東京・仕事".into()).is_err());
        let cfg = Config::load(root).unwrap();
        crate::ops::notes::create_note(
            &cfg.notes_dir(),
            crate::ops::notes::CreateNoteParams {
                title: "Legacy member".into(),
                body: String::new(),
                tags: vec!["legacy-label".into()],
                folder: String::new(),
            },
        )
        .unwrap();
        crate::ops::api::refresh(root).unwrap();
        assert!(create_tag(root, "legacy label".into()).is_err());
    }

    /// VG-P4: add-tag asserts the slug in task frontmatter AND a tags/<slug>.md exists
    /// AND a task_tags join row is present after rebuild.
    #[test]
    fn vg_p4_add_tag_persists_slug_in_frontmatter_and_creates_tag_file_and_join_row() {
        let tmp = init_store();
        let root = tmp.path();
        let cfg = Config::load(root).unwrap();

        // Create a task.
        let task = create_task(
            &cfg.tasks_dir(),
            CreateTaskParams {
                recurrence_upcoming_count: None,
                title: "Tagged task".to_string(),
                body: String::new(),
                priority: None,
                due: None,
                list: None,
                tags: None,
                reminders: None,
                parent: None,
                recurrence: None,
            },
        )
        .unwrap();

        // Ensure tag and attach via edit_task.
        ensure_tag(root, "email").unwrap();
        edit_task(
            &cfg.tasks_dir(),
            task.frontmatter.id.as_str(),
            EditTaskParams {
                recurrence_expected: None,
                recurrence_upcoming_count: None,
                title: None,
                priority: None,
                due: None,
                list: None,
                body: None,
                tags: Some(vec!["email".to_string()]),
                section_id: None,
                clear_section: false,
                reminders: None,
                parent: None,
                recurrence: None,
                clear_recurrence: false,
                recurrence_scope: None,
            },
        )
        .unwrap();

        // Assert slug in task frontmatter.
        let task_path = cfg.tasks_dir().join(format!("{}.md", task.frontmatter.id));
        let updated = store_fs::read_task(&task_path).unwrap();
        assert!(
            updated.frontmatter.tags.contains(&"email".to_string()),
            "task frontmatter must contain 'email' slug"
        );

        // Assert tags/email.md exists.
        assert!(
            cfg.tags_dir().join("email.md").exists(),
            "tags/email.md must exist"
        );

        // Rebuild and assert task_tags join row.
        crate::ops::api::refresh(root).unwrap();
        let cfg2 = Config::load(root).unwrap();
        let conn = crate::index::open(&cfg2.index_path()).unwrap();
        let count = crate::index::query::count_task_tags(&conn, "email").unwrap();
        assert_eq!(
            count, 1,
            "task_tags must have 1 row for 'email' after rebuild"
        );
    }

    /// VG-P4: tag filter returns ONLY tasks carrying the tag.
    #[test]
    fn vg_p4_tag_filter_returns_only_tagged_tasks() {
        let tmp = init_store();
        let root = tmp.path();
        let cfg = Config::load(root).unwrap();

        // Create two tasks; tag only the first one.
        let task1 = create_task(
            &cfg.tasks_dir(),
            CreateTaskParams {
                recurrence_upcoming_count: None,
                title: "Tagged".to_string(),
                body: String::new(),
                priority: None,
                due: None,
                list: None,
                tags: None,
                reminders: None,
                parent: None,
                recurrence: None,
            },
        )
        .unwrap();
        let _task2 = create_task(
            &cfg.tasks_dir(),
            CreateTaskParams {
                recurrence_upcoming_count: None,
                title: "Untagged".to_string(),
                body: String::new(),
                priority: None,
                due: None,
                list: None,
                tags: None,
                reminders: None,
                parent: None,
                recurrence: None,
            },
        )
        .unwrap();

        ensure_tag(root, "email").unwrap();
        edit_task(
            &cfg.tasks_dir(),
            task1.frontmatter.id.as_str(),
            EditTaskParams {
                recurrence_expected: None,
                recurrence_upcoming_count: None,
                title: None,
                priority: None,
                due: None,
                list: None,
                body: None,
                tags: Some(vec!["email".to_string()]),
                section_id: None,
                clear_section: false,
                reminders: None,
                parent: None,
                recurrence: None,
                clear_recurrence: false,
                recurrence_scope: None,
            },
        )
        .unwrap();
        crate::ops::api::refresh(root).unwrap();

        let result =
            crate::ops::api::list_tasks_with_tag(root, None, None, None, Some("email"), false)
                .unwrap();
        assert_eq!(result.len(), 1, "tag filter must return only 1 task");
        assert_eq!(result[0].id, task1.frontmatter.id);
    }

    /// VG-P4: set_tag_color persists and reload reflects it.
    #[test]
    fn vg_p4_set_tag_color_persists_and_reflects() {
        let tmp = init_store();
        let root = tmp.path();
        let cfg = Config::load(root).unwrap();

        ensure_tag(root, "urgent").unwrap();
        crate::ops::api::refresh(root).unwrap();

        let dto = set_tag_color(root, "urgent", "danger".to_string()).unwrap();
        assert_eq!(dto.color, "danger");

        // Reload from disk.
        let tag_path = cfg.tags_dir().join("urgent.md");
        let on_disk = store_fs::read_tag(&tag_path).unwrap();
        assert_eq!(on_disk.frontmatter.color, "danger");
    }

    #[test]
    fn set_tag_color_normalizes_custom_hex_and_rejects_invalid_writes() {
        let tmp = init_store();
        let root = tmp.path();
        ensure_tag(root, "chroma").unwrap();
        crate::ops::api::refresh(root).unwrap();
        assert_eq!(
            set_tag_color(root, "chroma", "#a3f".to_string())
                .unwrap()
                .color,
            "#AA33FF"
        );
        assert!(set_tag_color(root, "chroma", "not-a-color".to_string()).is_err());
        let cfg = Config::load(root).unwrap();
        assert_eq!(
            store_fs::read_tag(&cfg.tags_dir().join("chroma.md"))
                .unwrap()
                .frontmatter
                .color,
            "#AA33FF"
        );
    }

    #[test]
    fn rename_and_delete_tag_update_canonical_task_membership() {
        let tmp = init_store();
        let root = tmp.path();
        let cfg = Config::load(root).unwrap();
        let task = create_task(
            &cfg.tasks_dir(),
            CreateTaskParams {
                recurrence_upcoming_count: None,
                title: "Shared label".to_string(),
                body: String::new(),
                priority: None,
                due: None,
                list: None,
                tags: Some(vec!["old".to_string()]),
                reminders: None,
                parent: None,
                recurrence: None,
            },
        )
        .unwrap();
        ensure_tag(root, "old").unwrap();
        crate::ops::api::refresh(root).unwrap();

        let renamed = rename_tag(root, "old", "New label".to_string()).unwrap();
        assert_eq!(renamed.slug, "old");
        assert_eq!(renamed.name, "New label");
        assert_eq!(
            store_fs::read_task(&cfg.tasks_dir().join(format!("{}.md", task.frontmatter.id)))
                .unwrap()
                .frontmatter
                .tags,
            vec!["old"]
        );
        assert!(cfg.tags_dir().join("old.md").exists());

        delete_tag(root, "old").unwrap();
        assert!(
            store_fs::read_task(&cfg.tasks_dir().join(format!("{}.md", task.frontmatter.id)))
                .unwrap()
                .frontmatter
                .tags
                .is_empty()
        );
        assert!(!cfg.tags_dir().join("old.md").exists());
    }
}
