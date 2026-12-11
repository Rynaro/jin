//! Query helpers — all data access goes through these functions; never raw SQL
//! from outside jin-core. All types here are pub(crate): consumers use the DTO
//! layer via ops::api, never these rows directly.

use rusqlite::{params, Connection, Result as SqlResult};
use serde::{Deserialize, Serialize};

/// A summary row for notes (returned by list/show operations).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct NoteRow {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) status: String,
    pub(crate) created: String,
    pub(crate) updated: String,
    pub(crate) deleted_at: Option<String>,
    pub(crate) tags: String, // JSON array string
    pub(crate) file_path: String,
    pub(crate) excerpt: String,
    /// Wave 2A: relative folder path (/ separated); "" = root "Notes" folder.
    pub(crate) folder_path: String,
}

/// A summary row for tasks.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct TaskRow {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) status: String,
    pub(crate) priority: String,
    pub(crate) due: Option<String>,
    pub(crate) list_name: String,
    pub(crate) completed_at: Option<String>,
    pub(crate) deleted_at: Option<String>,
    pub(crate) created: String,
    pub(crate) updated: String,
    pub(crate) file_path: String,
    // P2 fields
    pub(crate) section_id: Option<String>,
    pub(crate) tags: String, // JSON array string
    pub(crate) position: String,
    pub(crate) reminders: String, // JSON array string
    /// S6 — parent task id (subtasks); `None` = top-level task.
    pub(crate) parent: Option<String>,
    pub(crate) agenda_bucket: Option<String>,
    pub(crate) board_column_id: Option<String>,
    pub(crate) recurrence: String,
    pub(crate) completion_history: String,
    pub(crate) recurrence_series: String,
    pub(crate) recurrence_instance: String,
    pub(crate) recurrence_exception: bool,
}

/// A compact, cross-domain row for the capture review projection.
///
/// This intentionally keeps capture-review fields out of generic task/note
/// projections. The sidebar and review dialog are the only consumers that
/// need them, and their query must stay index-only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CaptureReviewRow {
    pub(crate) kind: String,
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) created: String,
    pub(crate) return_on: Option<String>,
    pub(crate) state: String,
}

/// A summary row for lists (P2 — used by rebuild; full query surface in P3).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[allow(dead_code)] // Will be used in P3 list query surface.
pub(crate) struct ListRow {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) color: String,
    pub(crate) icon: String,
    pub(crate) position: String,
    pub(crate) parent_id: Option<String>,
    pub(crate) view: String,
    pub(crate) sort_mode: String,
    pub(crate) workflow_kind: Option<String>,
    pub(crate) columns: String,
    pub(crate) initial_column_id: Option<String>,
    pub(crate) archived_at: Option<String>,
    pub(crate) created: String,
    pub(crate) updated: String,
    pub(crate) file_path: String,
}

/// A summary row for tags (P2 — used by rebuild; full query surface in P4).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[allow(dead_code)] // Will be used in P4 tag query surface.
pub(crate) struct TagRow {
    pub(crate) slug: String,
    pub(crate) name: String,
    pub(crate) color: String,
    pub(crate) file_path: String,
}

/// A summary row for events (M3: all RFC-5545 fields present).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct EventRow {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) status: String,
    pub(crate) event_type: Option<String>,
    pub(crate) start: String,
    pub(crate) end_time: String,
    pub(crate) is_all_day: bool,
    pub(crate) start_tzid: Option<String>,
    pub(crate) end_tzid: Option<String>,
    pub(crate) floating: bool,
    pub(crate) ical_uid: Option<String>,
    pub(crate) created: String,
    pub(crate) updated: String,
    pub(crate) source: String,
    pub(crate) authority: String,
    pub(crate) derived_from: Option<String>,
    pub(crate) recurrence_unexpanded: bool,
    pub(crate) file_path: String,
}

/// A backlink row (target-side view).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct BacklinkRow {
    pub(crate) source_id: String,
    pub(crate) source_kind: String,
    pub(crate) edge_type: String,
    pub(crate) backlink_label: String,
}

/// A dangling edge row.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct DanglingEdgeRow {
    pub(crate) source_id: String,
    pub(crate) source_kind: String,
    pub(crate) target_id: String,
    pub(crate) edge_type: String,
    pub(crate) reason: String,
}

fn map_note_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteRow> {
    Ok(NoteRow {
        id: row.get(0)?,
        title: row.get(1)?,
        status: row.get(2)?,
        created: row.get(3)?,
        updated: row.get(4)?,
        deleted_at: row.get(5)?,
        tags: row.get(6)?,
        file_path: row.get(7)?,
        excerpt: row.get(8)?,
        folder_path: row.get(9)?,
    })
}

pub(crate) fn list_notes(
    conn: &Connection,
    include_deleted: bool,
    folder_filter: Option<&str>,
) -> SqlResult<Vec<NoteRow>> {
    let mut conditions: Vec<String> = Vec::new();
    if !include_deleted {
        conditions.push("status = 'active'".to_string());
    }
    if let Some(folder) = folder_filter {
        // SQL-level exact match on the folder_path column (D-FILTER).
        // We use a positional param to avoid SQL injection.
        let _ = folder; // used below via dynamic SQL
        conditions.push("folder_path = ?1".to_string());
    }
    let where_clause = if conditions.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", conditions.join(" AND "))
    };
    let sql = format!(
        "SELECT id, title, status, created, updated, deleted_at, tags, file_path, excerpt, folder_path \
         FROM notes {} ORDER BY id ASC",
        where_clause
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = if let Some(folder) = folder_filter {
        stmt.query_map(params![folder], map_note_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        stmt.query_map([], map_note_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    Ok(rows)
}

/// List notes, optionally filtering by tag (post-fetch) and/or folder (SQL-level).
///
/// Tags are stored as a JSON array string; filtering is done after loading
/// so we don't rely on SQLite JSON functions.
/// Folder filter is SQL-level exact match (D-FILTER).
pub(crate) fn list_notes_by_tag(
    conn: &Connection,
    include_deleted: bool,
    tag_filter: Option<&str>,
    folder_filter: Option<&str>,
) -> SqlResult<Vec<NoteRow>> {
    let all = list_notes(conn, include_deleted, folder_filter)?;
    if let Some(tag) = tag_filter {
        Ok(all
            .into_iter()
            .filter(|row| {
                let tags: Vec<String> = serde_json::from_str(&row.tags).unwrap_or_default();
                tags.iter().any(|t| t == tag)
            })
            .collect())
    } else {
        Ok(all)
    }
}

/// Return folder counts: (folder_path, count) for non-deleted notes.
/// Used by `api::list_folders` to populate note_count in FolderDto.
pub(crate) fn folder_counts(conn: &Connection) -> SqlResult<Vec<(String, usize)>> {
    let mut stmt = conn.prepare(
        "SELECT folder_path, COUNT(*) FROM notes WHERE status = 'active' GROUP BY folder_path",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? as usize))
    })?;
    rows.collect()
}

pub(crate) fn get_note(conn: &Connection, id: &str) -> SqlResult<Option<NoteRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, title, status, created, updated, deleted_at, tags, file_path, excerpt, folder_path \
         FROM notes WHERE id = ?1",
    )?;
    let mut rows = stmt.query_map(params![id], map_note_row)?;
    rows.next().transpose()
}

/// Search only the deterministic, derived FTS projection (body, strict
/// properties, and canonical-link labels). The input is quoted as one literal
/// phrase so callers cannot supply FTS operators or alter query semantics.
pub(crate) fn search_notes(conn: &Connection, text: &str) -> SqlResult<Vec<NoteRow>> {
    let phrase = format!("\"{}\"", text.replace('"', "\"\""));
    let mut stmt = conn.prepare(
        "SELECT n.id, n.title, n.status, n.created, n.updated, n.deleted_at,
                n.tags, n.file_path, n.excerpt, n.folder_path
         FROM notes_fts f
         JOIN notes n ON n.id = f.note_id
         WHERE notes_fts MATCH ?1 AND n.status = 'active'
         ORDER BY n.updated DESC, n.id ASC",
    )?;
    let rows = stmt
        .query_map(params![phrase], map_note_row)?
        .collect::<SqlResult<Vec<_>>>()?;
    Ok(rows)
}

/// List tasks with optional filters. `tag_filter` is applied as a post-fetch filter
/// (consistent with `list_notes_by_tag`; tags are stored as a JSON array in the row).
pub(crate) fn list_tasks_by_tag(
    conn: &Connection,
    list_filter: Option<&str>,
    status_filter: Option<&str>,
    priority_filter: Option<&str>,
    tag_filter: Option<&str>,
    include_deleted: bool,
) -> SqlResult<Vec<TaskRow>> {
    let all = list_tasks(
        conn,
        list_filter,
        status_filter,
        priority_filter,
        include_deleted,
    )?;
    if let Some(tag) = tag_filter {
        Ok(all
            .into_iter()
            .filter(|row| {
                let tags: Vec<String> = serde_json::from_str(&row.tags).unwrap_or_default();
                tags.iter().any(|t| t == tag)
            })
            .collect())
    } else {
        Ok(all)
    }
}

pub(crate) fn list_tasks(
    conn: &Connection,
    list_filter: Option<&str>,
    status_filter: Option<&str>,
    priority_filter: Option<&str>,
    include_deleted: bool,
) -> SqlResult<Vec<TaskRow>> {
    let mut conditions = vec![];
    if !include_deleted {
        conditions.push("status != 'deleted'".to_string());
    }
    if let Some(lf) = list_filter {
        conditions.push(format!("list_name = '{}'", lf.replace('\'', "''")));
    }
    if let Some(sf) = status_filter {
        conditions.push(format!("status = '{}'", sf.replace('\'', "''")));
    }
    if let Some(pf) = priority_filter {
        conditions.push(format!("priority = '{}'", pf.replace('\'', "''")));
    }
    let where_clause = if conditions.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", conditions.join(" AND "))
    };
    let sql = format!(
        "SELECT id, title, status, priority, due, list_name, completed_at, deleted_at, \
         created, updated, file_path, section_id, tags, position, reminders, parent, agenda_bucket, board_column_id, recurrence, completion_history, recurrence_series, recurrence_instance, recurrence_exception \
         FROM tasks {} ORDER BY id ASC",
        where_clause
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |row| {
        Ok(TaskRow {
            id: row.get(0)?,
            title: row.get(1)?,
            status: row.get(2)?,
            priority: row.get(3)?,
            due: row.get(4)?,
            list_name: row.get(5)?,
            completed_at: row.get(6)?,
            deleted_at: row.get(7)?,
            created: row.get(8)?,
            updated: row.get(9)?,
            file_path: row.get(10)?,
            section_id: row.get(11)?,
            tags: row
                .get::<_, Option<String>>(12)?
                .unwrap_or_else(|| "[]".to_string()),
            position: row.get::<_, Option<String>>(13)?.unwrap_or_default(),
            reminders: row
                .get::<_, Option<String>>(14)?
                .unwrap_or_else(|| "[]".to_string()),
            parent: row.get(15)?,
            agenda_bucket: row.get(16)?,
            board_column_id: row.get(17)?,
            recurrence: row
                .get::<_, Option<String>>(18)?
                .unwrap_or_else(|| "null".into()),
            recurrence_series: row.get(20)?,
            recurrence_instance: row.get(21)?,
            recurrence_exception: row.get::<_, i32>(22)? != 0,
            completion_history: row
                .get::<_, Option<String>>(19)?
                .unwrap_or_else(|| "[]".into()),
        })
    })?;
    rows.collect()
}

/// List capture-review candidates from the derived index.
///
/// `today` is already resolved in Jin's configured display timezone by the
/// caller. `return_on` is stored as an ISO date, so SQLite's lexical comparison
/// preserves date ordering without deriving a browser or host-local date.
pub(crate) fn list_capture_review(
    conn: &Connection,
    today: &str,
) -> SqlResult<Vec<CaptureReviewRow>> {
    let mut statement = conn.prepare(
        "SELECT kind, id, title, created, capture_review_return_on, state
         FROM (
             SELECT 'note' AS kind, id, title, created,
                    capture_review_return_on, capture_review_state AS state
             FROM notes
             WHERE status = 'active'
               AND capture_review_state IN ('pending', 'deferred')
               AND (capture_review_return_on IS NULL OR capture_review_return_on <= ?1)

             UNION ALL

             SELECT 'task' AS kind, t.id, t.title, t.created,
                    t.capture_review_return_on,
                    COALESCE(t.capture_review_state, 'pending') AS state
             FROM tasks AS t
             WHERE t.status IN ('todo', 'doing')
               AND t.parent IS NULL
               AND (
                   (t.capture_review_state IN ('pending', 'deferred')
                    AND (t.capture_review_return_on IS NULL
                         OR t.capture_review_return_on <= ?1))
                   OR (
                       t.capture_review_state IS NULL
                       AND (
                           t.list_name = 'inbox'
                           OR NOT EXISTS (
                               SELECT 1 FROM lists AS l WHERE l.id = t.list_name
                           )
                       )
                   )
               )
         )
         ORDER BY julianday(created) ASC, id ASC",
    )?;
    let rows = statement
        .query_map(params![today], |row| {
            Ok(CaptureReviewRow {
                kind: row.get(0)?,
                id: row.get(1)?,
                title: row.get(2)?,
                created: row.get(3)?,
                return_on: row.get(4)?,
                state: row.get(5)?,
            })
        })?
        .collect();
    rows
}

pub(crate) fn get_task(conn: &Connection, id: &str) -> SqlResult<Option<TaskRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, title, status, priority, due, list_name, completed_at, deleted_at, \
         created, updated, file_path, section_id, tags, position, reminders, parent, agenda_bucket, board_column_id, recurrence, completion_history, recurrence_series, recurrence_instance, recurrence_exception \
         FROM tasks WHERE id = ?1",
    )?;
    let mut rows = stmt.query_map(params![id], |row| {
        Ok(TaskRow {
            id: row.get(0)?,
            title: row.get(1)?,
            status: row.get(2)?,
            priority: row.get(3)?,
            due: row.get(4)?,
            list_name: row.get(5)?,
            completed_at: row.get(6)?,
            deleted_at: row.get(7)?,
            created: row.get(8)?,
            updated: row.get(9)?,
            file_path: row.get(10)?,
            section_id: row.get(11)?,
            tags: row
                .get::<_, Option<String>>(12)?
                .unwrap_or_else(|| "[]".to_string()),
            position: row.get::<_, Option<String>>(13)?.unwrap_or_default(),
            reminders: row
                .get::<_, Option<String>>(14)?
                .unwrap_or_else(|| "[]".to_string()),
            parent: row.get(15)?,
            agenda_bucket: row.get(16)?,
            board_column_id: row.get(17)?,
            recurrence: row
                .get::<_, Option<String>>(18)?
                .unwrap_or_else(|| "null".into()),
            recurrence_series: row.get(20)?,
            recurrence_instance: row.get(21)?,
            recurrence_exception: row.get::<_, i32>(22)? != 0,
            completion_history: row
                .get::<_, Option<String>>(19)?
                .unwrap_or_else(|| "[]".into()),
        })
    })?;
    rows.next().transpose()
}

/// Explicit flexible work only. Unknown and inactive statuses fail closed.
pub(crate) fn list_flexible_tasks(conn: &Connection) -> SqlResult<Vec<TaskRow>> {
    let all = list_tasks(conn, None, None, None, true)?;
    Ok(all
        .into_iter()
        .filter(|row| {
            row.agenda_bucket.as_deref() == Some("flexible")
                && matches!(row.status.as_str(), "todo" | "doing")
        })
        .collect())
}

/// List all lists from the index.
/// Full list/section query surface is in P3; this helper is for rebuild verification.
#[allow(dead_code)] // Will be used in P3 list commands.
pub(crate) fn list_lists(conn: &Connection) -> SqlResult<Vec<ListRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, color, icon, position, parent_id, view, sort_mode, \
         workflow_kind, columns, initial_column_id, archived_at, created, updated, file_path FROM lists ORDER BY position ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(ListRow {
            id: row.get(0)?,
            name: row.get(1)?,
            color: row.get(2)?,
            icon: row.get(3)?,
            position: row.get(4)?,
            parent_id: row.get(5)?,
            view: row.get(6)?,
            sort_mode: row.get(7)?,
            workflow_kind: row.get(8)?,
            columns: row.get(9)?,
            initial_column_id: row.get(10)?,
            archived_at: row.get(11)?,
            created: row.get(12)?,
            updated: row.get(13)?,
            file_path: row.get(14)?,
        })
    })?;
    rows.collect()
}

/// List all tags from the index.
#[allow(dead_code)] // Will be used in P4 tag commands.
pub(crate) fn list_tags(conn: &Connection) -> SqlResult<Vec<TagRow>> {
    let mut stmt =
        conn.prepare("SELECT slug, name, color, file_path FROM tags ORDER BY slug ASC")?;
    let rows = stmt.query_map([], |row| {
        Ok(TagRow {
            slug: row.get(0)?,
            name: row.get(1)?,
            color: row.get(2)?,
            file_path: row.get(3)?,
        })
    })?;
    rows.collect()
}

/// Note tag membership is indexed as JSON alongside each note projection.
pub(crate) fn note_tag_slugs(conn: &Connection) -> SqlResult<Vec<String>> {
    let mut stmt = conn.prepare("SELECT tags FROM notes WHERE status != 'deleted'")?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    let mut tags = Vec::new();
    for row in rows {
        let encoded = row?;
        tags.extend(serde_json::from_str::<Vec<String>>(&encoded).unwrap_or_default());
    }
    Ok(tags)
}

/// Task membership is normalized in task_tags; counts ignore deleted tasks.
pub(crate) fn task_tag_counts(conn: &Connection) -> SqlResult<Vec<(String, u32)>> {
    let mut stmt = conn.prepare(
        "SELECT tt.tag_slug, COUNT(*) FROM task_tags tt JOIN tasks t ON t.id = tt.task_id \
         WHERE t.status != 'deleted' GROUP BY tt.tag_slug ORDER BY tt.tag_slug",
    )?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get::<_, i64>(1)? as u32)))?;
    rows.collect()
}

/// Count task_tags rows for a given tag slug.
#[allow(dead_code)] // Used from rebuild tests; will be used in P4.
pub(crate) fn count_task_tags(conn: &Connection, tag_slug: &str) -> SqlResult<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM task_tags WHERE tag_slug = ?1",
        params![tag_slug],
        |r| r.get(0),
    )
}

/// Count non-deleted tasks that carry a given tag (via task_tags join).
/// Used by list_tags (P4) for the task_count field.
pub(crate) fn count_non_deleted_tasks_for_tag(conn: &Connection, tag_slug: &str) -> SqlResult<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM task_tags tt \
         JOIN tasks t ON t.id = tt.task_id \
         WHERE tt.tag_slug = ?1 AND t.status != 'deleted'",
        params![tag_slug],
        |r| r.get(0),
    )
}

/// Count non-deleted tasks in a given list.
/// Used by list_lists (P3) for the task_count field.
pub(crate) fn count_tasks_for_list(conn: &Connection, list_id: &str) -> SqlResult<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM tasks WHERE list_name = ?1 AND status != 'deleted'",
        params![list_id],
        |r| r.get(0),
    )
}

/// Count sections for a given list id.
#[allow(dead_code)] // Used from rebuild tests; will be used in P3/P5.
pub(crate) fn count_sections(conn: &Connection, list_id: &str) -> SqlResult<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM sections WHERE list_id = ?1",
        params![list_id],
        |r| r.get(0),
    )
}

#[cfg(test)]
#[allow(clippy::items_after_test_module)] // Event projections follow this task-specific test block.
mod capture_review_tests {
    use super::*;
    use crate::index::schema;

    fn open_index() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        schema::apply(&conn).unwrap();
        conn
    }

    fn insert_task(
        conn: &Connection,
        id: &str,
        list_name: &str,
        state: Option<&str>,
        return_on: Option<&str>,
        status: &str,
        parent: Option<&str>,
    ) {
        conn.execute(
            "INSERT INTO tasks
             (id, title, status, priority, list_name, created, updated, file_path,
              parent, capture_review_state, capture_review_return_on)
             VALUES (?1, ?2, ?3, 'none', ?4, ?5, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                id,
                status,
                list_name,
                "2026-11-22T23:30:00-03:00",
                format!("/tmp/{id}.md"),
                parent,
                state,
                return_on,
            ],
        )
        .unwrap();
    }

    #[test]
    fn capture_review_projection_respects_dates_and_legacy_inbox_semantics() {
        let conn = open_index();
        conn.execute(
            "INSERT INTO lists
             (id, name, color, icon, position, view, sort_mode, columns, created, updated, file_path)
             VALUES ('known', 'Known', 'accent', 'list', 'a', 'list', 'manual', '[]',
                     '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '/tmp/known.md')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO notes
             (id, title, status, created, updated, tags, file_path, excerpt,
              capture_review_state, capture_review_return_on)
             VALUES ('due-note', 'Due note', 'active', '2026-11-20T09:00:00Z',
                     '2026-11-20T09:00:00Z', '[]', '/tmp/due-note.md', '', 'deferred', '2026-11-23')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO notes
             (id, title, status, created, updated, tags, file_path, excerpt,
              capture_review_state, capture_review_return_on)
             VALUES ('future-note', 'Future note', 'active', '2026-11-20T10:00:00Z',
                     '2026-11-20T10:00:00Z', '[]', '/tmp/future-note.md', '', 'deferred', '2026-11-24')",
            [],
        )
        .unwrap();
        insert_task(&conn, "legacy-inbox", "inbox", None, None, "todo", None);
        insert_task(
            &conn,
            "legacy-orphan",
            "removed-list",
            None,
            None,
            "doing",
            None,
        );
        insert_task(&conn, "known-list", "known", None, None, "todo", None);
        insert_task(
            &conn,
            "future-task",
            "known",
            Some("deferred"),
            Some("2026-11-24"),
            "todo",
            None,
        );
        insert_task(
            &conn,
            "subtask",
            "inbox",
            None,
            None,
            "todo",
            Some("parent"),
        );
        insert_task(&conn, "done", "inbox", None, None, "done", None);

        let rows = list_capture_review(&conn, "2026-11-23").unwrap();
        let ids = rows.iter().map(|row| row.id.as_str()).collect::<Vec<_>>();
        assert_eq!(ids, vec!["due-note", "legacy-inbox", "legacy-orphan"]);
        assert_eq!(rows[0].state, "deferred");
        assert_eq!(rows[0].return_on.as_deref(), Some("2026-11-23"));
    }
}

/// Build the SELECT column list for events — shared by list and get.
const EVENT_COLS: &str =
    "id, title, status, event_type, start, end_time, is_all_day, start_tzid, end_tzid, floating, ical_uid,
     created, updated, source, authority, derived_from, recurrence_unexpanded, file_path";

fn row_to_event(row: &rusqlite::Row<'_>) -> rusqlite::Result<EventRow> {
    Ok(EventRow {
        id: row.get(0)?,
        title: row.get(1)?,
        status: row.get(2)?,
        event_type: row.get(3)?,
        start: row.get(4)?,
        end_time: row.get(5)?,
        is_all_day: row.get::<_, i32>(6)? != 0,
        start_tzid: row.get(7)?,
        end_tzid: row.get(8)?,
        floating: row.get::<_, i32>(9)? != 0,
        ical_uid: row.get(10)?,
        created: row.get(11)?,
        updated: row.get(12)?,
        source: row.get(13)?,
        authority: row.get(14)?,
        derived_from: row.get(15)?,
        recurrence_unexpanded: row.get::<_, i32>(16)? != 0,
        file_path: row.get(17)?,
    })
}

pub(crate) fn list_events(conn: &Connection, include_deleted: bool) -> SqlResult<Vec<EventRow>> {
    let sql = if include_deleted {
        format!("SELECT {} FROM events ORDER BY id ASC", EVENT_COLS)
    } else {
        format!(
            "SELECT {} FROM events
             WHERE status != 'cancelled'
               AND NOT EXISTS (
                   SELECT 1
                   FROM events AS master
                   WHERE master.id = events.master_id
                     AND master.status = 'cancelled'
               )
             ORDER BY id ASC",
            EVENT_COLS
        )
    };
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], row_to_event)?;
    rows.collect()
}

#[cfg(test)]
mod event_projection_tests {
    use super::*;
    use crate::index::schema;

    fn insert_event(conn: &Connection, id: &str, status: &str, master_id: Option<&str>) {
        conn.execute(
            "INSERT INTO events
             (id, title, status, start, end_time, start_value_type, end_value_type,
              created, updated, source, authority, calendar_id, file_path, master_id)
             VALUES (?1, ?1, ?2, '2026-11-30T08:00:00', '2026-11-30T09:00:00',
                     'date-time', 'date-time', '2026-11-01T00:00:00Z',
                     '2026-11-01T00:00:00Z', 'google', 'google', 'calendar', ?1, ?3)",
            params![id, status, master_id],
        )
        .unwrap();
    }

    #[test]
    fn event_projection_hides_materialized_occurrences_of_a_cancelled_master() {
        let conn = Connection::open_in_memory().unwrap();
        schema::apply(&conn).unwrap();
        insert_event(&conn, "cancelled-master", "cancelled", None);
        insert_event(
            &conn,
            "hidden-occurrence",
            "confirmed",
            Some("cancelled-master"),
        );
        insert_event(&conn, "active-master", "confirmed", None);
        insert_event(
            &conn,
            "other-series-occurrence",
            "confirmed",
            Some("active-master"),
        );
        insert_event(
            &conn,
            "individually-cancelled-occurrence",
            "cancelled",
            Some("active-master"),
        );
        insert_event(&conn, "standalone", "confirmed", None);

        let visible = list_events(&conn, false).unwrap();
        let visible_ids = visible
            .iter()
            .map(|event| event.id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            visible_ids,
            vec!["active-master", "other-series-occurrence", "standalone"]
        );

        let all = list_events(&conn, true).unwrap();
        assert_eq!(all.len(), 6, "include_deleted retains cancellation history");
    }
}

pub(crate) fn get_event(conn: &Connection, id: &str) -> SqlResult<Option<EventRow>> {
    let sql = format!("SELECT {} FROM events WHERE id = ?1", EVENT_COLS);
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query_map(params![id], row_to_event)?;
    rows.next().transpose()
}

pub(crate) fn get_backlinks(conn: &Connection, target_id: &str) -> SqlResult<Vec<BacklinkRow>> {
    let mut stmt = conn.prepare(
        "SELECT source_id, source_kind, edge_type, backlink_label
         FROM backlinks WHERE target_id = ?1 ORDER BY source_id ASC",
    )?;
    let rows = stmt.query_map(params![target_id], |row| {
        Ok(BacklinkRow {
            source_id: row.get(0)?,
            source_kind: row.get(1)?,
            edge_type: row.get(2)?,
            backlink_label: row.get(3)?,
        })
    })?;
    rows.collect()
}

pub(crate) fn list_dangling_edges(conn: &Connection) -> SqlResult<Vec<DanglingEdgeRow>> {
    let mut stmt = conn.prepare(
        "SELECT source_id, source_kind, target_id, edge_type, reason
         FROM dangling_edges ORDER BY source_id ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(DanglingEdgeRow {
            source_id: row.get(0)?,
            source_kind: row.get(1)?,
            target_id: row.get(2)?,
            edge_type: row.get(3)?,
            reason: row.get(4)?,
        })
    })?;
    rows.collect()
}
