/**
 * invoke.test.ts — offline unit tests for the typed invoke wrapper.
 *
 * All tests mock @tauri-apps/api/core so no Tauri runtime is required.
 * The tests exercise:
 *   1. That invoke is called with the correct command name.
 *   2. That parameters are forwarded faithfully.
 *   3. That errors propagate as-is (JinErrorDto pass-through).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the Tauri invoke before importing the module under test.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';
import {
  todayAgenda,
  todayProjection,
  listNotes,
  createNote,
  editNote,
  deleteNote,
  getNoteById,
  searchNotes,
  listNoteRevisions,
  previewNoteRevision,
  restoreNoteRevision,
  importAttachment,
  listCollections,
  createCollection,
  renameCollection,
  updateCollectionQuery,
  deleteCollection,
  evaluateCollection,
  listTasks,
  createTask,
  editTask,
  setTaskStatus,
  deleteTask,
  listEvents,
  getEventDetailById,
  removeTimeBlock,
  editRoutedEventDelta,
  deleteRoutedEvent,
  createEvent,
  promoteTask,
  attachNote,
  linkObjects,
  capture,
  runSync,
  authStatus,
  exportFiles,
  appConfig,
  setStoreRoot,
  getStoreRoot,
  switchStoreRoot,
  closeStoreRoot,
  listLists,
  createList,
  editList,
  reorderList,
  deleteList,
  previewWorkflowSetup,
  applyWorkflowSetup,
  createBoardColumn,
  setInitialBoardColumn,
  renameBoardColumn,
  reorderBoardColumn,
  changeBoardColumnType,
  setBoardColumnColor,
  deleteBoardColumn,
  createSection,
  renameSection,
  reorderSection,
  deleteSection,
  listTags,
  setTagColor,
  getLaunchState,
  chooseFirstRunRoot,
  chooseExistingVaultFolder,
  selectFirstRunRoot,
  saveFirstRunStep,
  completeFirstRun,
  recoverStoreRoot,
  retryRootUnavailable,
  attachExistingVault,
  selectNewVault,
  openWorkspaceFolder,
} from '../invoke';

const mockInvoke = vi.mocked(invoke);

beforeEach(() => {
  mockInvoke.mockReset();
});

describe('workflow and column native IPC payloads', () => {
  it('keeps top-level snake_case keys accepted by the Tauri command decoder', async () => {
    mockInvoke.mockResolvedValue({});
    await previewWorkflowSetup('inbox', 'checklist');
    expect(mockInvoke).toHaveBeenLastCalledWith('preview_workflow_setup', { id: 'inbox', target: 'checklist' });
    await applyWorkflowSetup('inbox', 'checklist', 'snapshot', 'operation-1');
    expect(mockInvoke).toHaveBeenLastCalledWith('apply_workflow_setup', {
      id: 'inbox', target: 'checklist', snapshot: 'snapshot', operation_id: 'operation-1',
    });

    await createBoardColumn('project', 'Backlog', 'none');
    expect(mockInvoke).toHaveBeenLastCalledWith('create_board_column', {
      id: 'project', name: 'Backlog', column_type: 'none',
    });
    await setInitialBoardColumn('project', 'backlog');
    expect(mockInvoke).toHaveBeenLastCalledWith('set_initial_board_column', { id: 'project', column_id: 'backlog' });
    await renameBoardColumn('project', 'backlog', 'Ideas');
    expect(mockInvoke).toHaveBeenLastCalledWith('rename_board_column', { id: 'project', column_id: 'backlog', name: 'Ideas' });
    await reorderBoardColumn('project', 'backlog', 'A');
    expect(mockInvoke).toHaveBeenLastCalledWith('reorder_board_column', { id: 'project', column_id: 'backlog', position: 'A' });
    await changeBoardColumnType('project', 'backlog', 'queue');
    expect(mockInvoke).toHaveBeenLastCalledWith('change_board_column_type', {
      id: 'project', column_id: 'backlog', column_type: 'queue',
    });
    await setBoardColumnColor('project', 'backlog', 'purple');
    expect(mockInvoke).toHaveBeenLastCalledWith('set_board_column_color', {
      id: 'project', column_id: 'backlog', color: 'purple',
    });
    await deleteBoardColumn('project', 'backlog', 'queue');
    expect(mockInvoke).toHaveBeenLastCalledWith('delete_board_column', {
      id: 'project', column_id: 'backlog', replacement_id: 'queue',
    });
    await deleteList('project', true);
    expect(mockInvoke).toHaveBeenLastCalledWith('delete_list', { id: 'project', confirm_doing: true });

    await createSection('project', 'Group');
    expect(mockInvoke).toHaveBeenLastCalledWith('create_section', { list_id: 'project', input: { name: 'Group' } });
    await renameSection('project', 'group', 'Review');
    expect(mockInvoke).toHaveBeenLastCalledWith('rename_section', {
      list_id: 'project', section_id: 'group', input: { name: 'Review' },
    });
    await reorderSection('project', 'group', 'A');
    expect(mockInvoke).toHaveBeenLastCalledWith('reorder_section', {
      list_id: 'project', section_id: 'group', input: { position: 'A' },
    });
    await deleteSection('project', 'group');
    expect(mockInvoke).toHaveBeenLastCalledWith('delete_section', { list_id: 'project', section_id: 'group' });
  });
});

describe('first-run setup bridge', () => {
  it('uses the narrow setup command names and payloads', async () => {
    mockInvoke.mockResolvedValueOnce({ mode: 'first_run', state: { step: 'welcome' } });
    await getLaunchState();
    expect(mockInvoke).toHaveBeenLastCalledWith('get_launch_state', {});

    mockInvoke.mockResolvedValueOnce('/Users/fixture/Jin');
    await chooseFirstRunRoot();
    expect(mockInvoke).toHaveBeenLastCalledWith('choose_first_run_root', {});

    mockInvoke.mockResolvedValueOnce('/Users/fixture/Shared Jin');
    await chooseExistingVaultFolder();
    expect(mockInvoke).toHaveBeenLastCalledWith('choose_existing_vault_folder', {});

    mockInvoke.mockResolvedValueOnce({ step: 'storage' });
    await selectFirstRunRoot('/Users/fixture/Jin');
    expect(mockInvoke).toHaveBeenLastCalledWith('select_first_run_root', { path: '/Users/fixture/Jin' });

    mockInvoke.mockResolvedValueOnce({ step: 'storage' });
    await selectNewVault('/Users/fixture/New Jin');
    expect(mockInvoke).toHaveBeenLastCalledWith('select_new_vault', { path: '/Users/fixture/New Jin' });

    mockInvoke.mockResolvedValueOnce(undefined);
    await attachExistingVault('/Users/fixture/Shared Jin');
    expect(mockInvoke).toHaveBeenLastCalledWith('attach_existing_vault', { path: '/Users/fixture/Shared Jin' });

    mockInvoke.mockResolvedValueOnce({ step: 'functions' });
    await saveFirstRunStep('functions');
    expect(mockInvoke).toHaveBeenLastCalledWith('save_first_run_step', { step: 'functions' });

    mockInvoke.mockResolvedValueOnce(undefined);
    await completeFirstRun();
    expect(mockInvoke).toHaveBeenLastCalledWith('complete_first_run', {});

    mockInvoke.mockResolvedValueOnce(undefined);
    await recoverStoreRoot('/Users/fixture/Replacement');
    expect(mockInvoke).toHaveBeenLastCalledWith('recover_store_root', { path: '/Users/fixture/Replacement' });

    mockInvoke.mockResolvedValueOnce(undefined);
    await retryRootUnavailable();
    expect(mockInvoke).toHaveBeenLastCalledWith('retry_root_unavailable', {});

    mockInvoke.mockResolvedValueOnce(undefined);
    await openWorkspaceFolder();
    expect(mockInvoke).toHaveBeenLastCalledWith('open_workspace_folder', {});
  });
});

// ── Agenda ───────────────────────────────────────────────────────────────────

describe('todayAgenda', () => {
  it('calls today_agenda with no date when omitted', async () => {
    mockInvoke.mockResolvedValueOnce({ date: '2026-06-27', timed_events: [], all_day_events: [] });
    await todayAgenda();
    expect(mockInvoke).toHaveBeenCalledWith('today_agenda', { date: undefined });
  });

  it('forwards a date string to today_agenda', async () => {
    mockInvoke.mockResolvedValueOnce({ date: '2026-06-27', timed_events: [], all_day_events: [] });
    await todayAgenda('2026-06-27');
    expect(mockInvoke).toHaveBeenCalledWith('today_agenda', { date: '2026-06-27' });
  });

  it('propagates errors from the bridge', async () => {
    const err = { code: 7, kind: 'integrity', message: 'not initialized', retriable: false };
    mockInvoke.mockRejectedValueOnce(err);
    await expect(todayAgenda()).rejects.toMatchObject({ code: 7, kind: 'integrity' });
  });
});

describe('todayProjection', () => {
  it('calls the dedicated projection command with the selected date', async () => {
    mockInvoke.mockResolvedValueOnce({
      agenda: { date: '2026-06-27', display_tz: 'UTC', timed_events: [], all_day_events: [] },
      current_date: '2026-06-27', is_current_date: true, attention_tasks: [], due_tasks: [],
      flexible_tasks: [], active_events: [], next_event: null, generated_at_utc: '2026-06-27T00:00:00Z',
    });
    await todayProjection('2026-06-27');
    expect(mockInvoke).toHaveBeenCalledWith('today_projection', { date: '2026-06-27' });
  });
});

// ── Notes ────────────────────────────────────────────────────────────────────

describe('listNotes', () => {
  it('calls list_notes with no args when omitted', async () => {
    mockInvoke.mockResolvedValueOnce([]);
    await listNotes();
    expect(mockInvoke).toHaveBeenCalledWith('list_notes', {
      include_deleted: undefined,
      tag: undefined,
    });
  });

  it('forwards tag filter', async () => {
    mockInvoke.mockResolvedValueOnce([]);
    await listNotes({ tag: 'work' });
    expect(mockInvoke).toHaveBeenCalledWith('list_notes', {
      include_deleted: undefined,
      tag: 'work',
    });
  });
});

describe('createNote', () => {
  it('calls create_note with the input object', async () => {
    const note = { id: 'n1', title: 'Hello' };
    mockInvoke.mockResolvedValueOnce(note);
    const result = await createNote({ title: 'Hello', body: 'World' });
    expect(mockInvoke).toHaveBeenCalledWith('create_note', {
      input: { title: 'Hello', body: 'World' },
    });
    expect(result).toMatchObject({ id: 'n1', title: 'Hello' });
  });
});

describe('editNote', () => {
  it('calls edit_note with id and input', async () => {
    mockInvoke.mockResolvedValueOnce({});
    await editNote('n1', { title: 'Updated' });
    expect(mockInvoke).toHaveBeenCalledWith('edit_note', {
      id: 'n1',
      input: { title: 'Updated' },
    });
  });
});

describe('deleteNote', () => {
  it('calls delete_note with the id', async () => {
    mockInvoke.mockResolvedValueOnce({});
    await deleteNote('n1');
    expect(mockInvoke).toHaveBeenCalledWith('delete_note', { id: 'n1' });
  });
});

describe('getNoteById', () => {
  it('calls get_note with the id', async () => {
    mockInvoke.mockResolvedValueOnce({});
    await getNoteById('n1');
    expect(mockInvoke).toHaveBeenCalledWith('get_note', { id: 'n1' });
  });
});

describe('Notes search, recovery, attachments, and declarative collections', () => {
  const query = {
    version: 1 as const,
    filter: { op: 'tag' as const, value: 'work' },
    sort: [{ field: 'updated' as const, direction: 'desc' as const }],
    limit: null,
  };

  it('uses the literal search command without adding query syntax', async () => {
    mockInvoke.mockResolvedValueOnce([]);
    await searchNotes('plain words');
    expect(mockInvoke).toHaveBeenCalledWith('search_notes', { text: 'plain words' });
  });

  it('uses path-free recovery preview and revision-aware restore commands', async () => {
    mockInvoke.mockResolvedValueOnce([1, 2]);
    await listNoteRevisions('n1');
    expect(mockInvoke).toHaveBeenCalledWith('list_note_revisions', { id: 'n1' });

    mockInvoke.mockResolvedValueOnce({ revision: 1, title: 'Old', body_markdown: 'body', updated: 'now' });
    await previewNoteRevision('n1', 1);
    expect(mockInvoke).toHaveBeenCalledWith('preview_note_revision', { id: 'n1', revision: 1 });

    mockInvoke.mockResolvedValueOnce({});
    await restoreNoteRevision('n1', 1, 4);
    expect(mockInvoke).toHaveBeenCalledWith('restore_note_revision', {
      id: 'n1',
      revision: 1,
      expected_revision: 4,
    });
  });

  it('imports a managed attachment using only its selected source path', async () => {
    mockInvoke.mockResolvedValueOnce({ sha256: 'abc', original_names: ['file.pdf'] });
    await importAttachment('/picked/file.pdf');
    expect(mockInvoke).toHaveBeenCalledWith('import_attachment', { source: '/picked/file.pdf' });
  });

  it('forwards only typed declarative collection inputs and lifecycle identifiers', async () => {
    mockInvoke.mockResolvedValueOnce([]);
    await listCollections();
    expect(mockInvoke).toHaveBeenCalledWith('list_collections', {});

    mockInvoke.mockResolvedValueOnce({ id: 'c1', name: 'Work', query });
    await createCollection({ name: 'Work', query });
    expect(mockInvoke).toHaveBeenCalledWith('create_collection', { input: { name: 'Work', query } });

    mockInvoke.mockResolvedValueOnce({});
    await renameCollection('c1', 'Renamed');
    expect(mockInvoke).toHaveBeenCalledWith('rename_collection', { id: 'c1', name: 'Renamed' });

    mockInvoke.mockResolvedValueOnce({});
    await updateCollectionQuery('c1', query);
    expect(mockInvoke).toHaveBeenCalledWith('update_collection_query', {
      id: 'c1',
      input: { query },
    });

    mockInvoke.mockResolvedValueOnce([]);
    await evaluateCollection('c1');
    expect(mockInvoke).toHaveBeenCalledWith('evaluate_collection', { id: 'c1' });

    mockInvoke.mockResolvedValueOnce(undefined);
    await deleteCollection('c1');
    expect(mockInvoke).toHaveBeenCalledWith('delete_collection', { id: 'c1' });
  });
});

// ── Tasks ────────────────────────────────────────────────────────────────────

describe('listTasks', () => {
  it('calls list_tasks with no args when omitted', async () => {
    mockInvoke.mockResolvedValueOnce([]);
    await listTasks();
    expect(mockInvoke).toHaveBeenCalledWith('list_tasks', {
      list: undefined,
      status: undefined,
      priority: undefined,
      tag: undefined,
      include_deleted: undefined,
    });
  });

  it('forwards tag filter (P4)', async () => {
    mockInvoke.mockResolvedValueOnce([]);
    await listTasks({ tag: 'email' });
    expect(mockInvoke).toHaveBeenCalledWith('list_tasks', {
      list: undefined,
      status: undefined,
      priority: undefined,
      tag: 'email',
      include_deleted: undefined,
    });
  });
});

describe('createTask', () => {
  it('calls create_task with the input', async () => {
    mockInvoke.mockResolvedValueOnce({ id: 't1' });
    await createTask({ title: 'Buy milk', priority: 'high' });
    expect(mockInvoke).toHaveBeenCalledWith('create_task', {
      input: { title: 'Buy milk', priority: 'high' },
    });
  });
});

describe('setTaskStatus', () => {
  it('calls set_task_status with id and status', async () => {
    mockInvoke.mockResolvedValueOnce({});
    await setTaskStatus('t1', 'done');
    expect(mockInvoke).toHaveBeenCalledWith('set_task_status', { id: 't1', status: 'done' });
  });
});

describe('deleteTask', () => {
  it('calls delete_task with the id', async () => {
    mockInvoke.mockResolvedValueOnce({});
    await deleteTask('t1');
    expect(mockInvoke).toHaveBeenCalledWith('delete_task', { id: 't1' });
  });
});

// ── Events ───────────────────────────────────────────────────────────────────

describe('listEvents', () => {
  it('calls list_events with no args when omitted', async () => {
    mockInvoke.mockResolvedValueOnce([]);
    await listEvents();
    expect(mockInvoke).toHaveBeenCalledWith('list_events', { include_deleted: undefined });
  });
});

describe('createEvent', () => {
  it('calls create_event with the input', async () => {
    mockInvoke.mockResolvedValueOnce({ id: 'e1' });
    await createEvent({
      title: 'Standup',
      start: '2026-06-27T09:00:00',
      end: '2026-06-27T09:30:00',
    });
    expect(mockInvoke).toHaveBeenCalledWith('create_event', {
      input: { title: 'Standup', start: '2026-06-27T09:00:00', end: '2026-06-27T09:30:00' },
    });
  });
});

// ── Promote / attach / link ───────────────────────────────────────────────────

describe('promoteTask', () => {
  it('calls promote_task with task_id and slot', async () => {
    mockInvoke.mockResolvedValueOnce({ id: 'e1' });
    await promoteTask('t1', { when: '2026-06-27T10:00:00', tzid: 'UTC' }, 'promote-op-1');
    expect(mockInvoke).toHaveBeenCalledWith('promote_task', {
      task_id: 't1',
      slot: { when: '2026-06-27T10:00:00', tzid: 'UTC' },
      operation_id: 'promote-op-1',
    });
  });
});

describe('event detail and compound Time block removal', () => {
  it('loads detail capabilities without changing list EventDto', async () => {
    mockInvoke.mockResolvedValueOnce({ event: { id: 'e1' }, capabilities: { display_kind: 'event' } });
    await getEventDetailById('e1');
    expect(mockInvoke).toHaveBeenCalledWith('get_event_detail', { id: 'e1' });
  });

  it('passes the required operation id to one compound remove command', async () => {
    mockInvoke.mockResolvedValueOnce({ event: { id: 'e1' }, originating_task: null });
    await removeTimeBlock({
      event_id: 'e1',
      return_to_flexible: true,
      operation_id: 'remove-op-1',
    });
    expect(mockInvoke).toHaveBeenCalledWith('remove_time_block', {
      input: {
        event_id: 'e1',
        return_to_flexible: true,
        operation_id: 'remove-op-1',
      },
    });
  });
});

describe('attachNote', () => {
  it('calls attach_note with note_id, target_id and optional kind', async () => {
    mockInvoke.mockResolvedValueOnce({ edge_type: 'prep_for', source_id: 'n1', target_id: 'e1' });
    await attachNote('n1', 'e1', 'prep_for');
    expect(mockInvoke).toHaveBeenCalledWith('attach_note', {
      note_id: 'n1',
      target_id: 'e1',
      kind: 'prep_for',
    });
  });
});

describe('linkObjects', () => {
  it('calls link with source_id, target_id and edge_type', async () => {
    mockInvoke.mockResolvedValueOnce({});
    await linkObjects('n1', 't1', 'references');
    expect(mockInvoke).toHaveBeenCalledWith('link', {
      source_id: 'n1',
      target_id: 't1',
      edge_type: 'references',
    });
  });
});

// ── Capture ──────────────────────────────────────────────────────────────────

describe('capture', () => {
  it('calls capture with text as note by default', async () => {
    mockInvoke.mockResolvedValueOnce({ kind: 'note', id: 'n1', data: {} });
    await capture('Quick note');
    expect(mockInvoke).toHaveBeenCalledWith('capture', {
      text: 'Quick note',
      as_task: undefined,
      list: undefined,
    });
  });

  it('forwards as_task flag for task capture', async () => {
    mockInvoke.mockResolvedValueOnce({ kind: 'task', id: 't1', data: {} });
    await capture('Buy groceries', { as_task: true, list: 'inbox' });
    expect(mockInvoke).toHaveBeenCalledWith('capture', {
      text: 'Buy groceries',
      as_task: true,
      list: 'inbox',
    });
  });
});

// ── Sync / auth / export ─────────────────────────────────────────────────────

describe('runSync', () => {
  it('calls run_sync with empty args', async () => {
    mockInvoke.mockResolvedValueOnce({ status: 'ok', pulled: 0, pushed: 0 });
    await runSync();
    expect(mockInvoke).toHaveBeenCalledWith('run_sync', {});
  });
});

describe('authStatus', () => {
  it('calls auth_status with empty args', async () => {
    mockInvoke.mockResolvedValueOnce({ state: 'disconnected', account: null });
    await authStatus();
    expect(mockInvoke).toHaveBeenCalledWith('auth_status', {});
  });
});

describe('exportFiles', () => {
  it('calls export_files with dest and optional force', async () => {
    mockInvoke.mockResolvedValueOnce({ dest: '/tmp/out', file_count: 3 });
    await exportFiles('/tmp/out', true);
    expect(mockInvoke).toHaveBeenCalledWith('export_files', { dest: '/tmp/out', force: true });
  });
});

describe('appConfig', () => {
  it('calls app_config with empty args', async () => {
    mockInvoke.mockResolvedValueOnce({ root_path: '/home/user/.jin', display_tz: 'UTC' });
    await appConfig();
    expect(mockInvoke).toHaveBeenCalledWith('app_config', {});
  });
});

// ── Store root ────────────────────────────────────────────────────────────────

describe('setStoreRoot', () => {
  it('calls set_store_root with the given path', async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    await setStoreRoot('/home/user/Documents/MyJin');
    expect(mockInvoke).toHaveBeenCalledWith('set_store_root', {
      path: '/home/user/Documents/MyJin',
    });
  });

  it('propagates errors from the bridge', async () => {
    const err = { code: 1, kind: 'other', message: 'cannot save store path', retriable: false };
    mockInvoke.mockRejectedValueOnce(err);
    await expect(setStoreRoot('/bad/path')).rejects.toMatchObject({ code: 1 });
  });
});

describe('vault lifecycle bridge', () => {
  it('switches or closes through the native restart commands', async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    await switchStoreRoot('/home/user/Documents/Shared Jin');
    expect(mockInvoke).toHaveBeenLastCalledWith('switch_store_root', { path: '/home/user/Documents/Shared Jin' });

    mockInvoke.mockResolvedValueOnce(undefined);
    await closeStoreRoot();
    expect(mockInvoke).toHaveBeenLastCalledWith('close_store_root', {});
  });
});

describe('getStoreRoot', () => {
  it('calls get_store_root with empty args', async () => {
    mockInvoke.mockResolvedValueOnce('/home/user/Jin');
    const result = await getStoreRoot();
    expect(mockInvoke).toHaveBeenCalledWith('get_store_root', {});
    expect(result).toBe('/home/user/Jin');
  });
});

// ── Lists (P3) ────────────────────────────────────────────────────────────────

describe('listLists', () => {
  it('calls list_lists with empty args', async () => {
    mockInvoke.mockResolvedValueOnce([]);
    await listLists();
    expect(mockInvoke).toHaveBeenCalledWith('list_lists', {});
  });
});

describe('createList', () => {
  // Rust `CreateListInput` (src-tauri/src/commands/lists.rs) declares `color`
  // and `icon` as required `String` fields — no `#[serde(default)]`. There is
  // no way to call `createList()` here without supplying all three fields
  // (the TS param type is non-optional on `color`/`icon` to match), so this
  // test can no longer pass while silently omitting a field the bridge
  // requires — the old version asserted the payload against itself
  // (`createList({ name, color })` vs. `toHaveBeenCalledWith({ name, color })`)
  // and could never have caught the missing-`icon` regression that shipped.
  it('forwards name, color, AND icon — every field the bridge requires', async () => {
    mockInvoke.mockResolvedValueOnce({ id: 'work', name: 'Work' });
    await createList({ name: 'Work', color: 'sky', icon: 'briefcase' });
    expect(mockInvoke).toHaveBeenCalledWith('create_list', {
      input: { name: 'Work', color: 'sky', icon: 'briefcase' },
    });
  });
});

describe('editList', () => {
  it('calls edit_list with id and input', async () => {
    mockInvoke.mockResolvedValueOnce({ id: 'work', name: 'Work Updated' });
    await editList('work', { name: 'Work Updated', color: 'accent' });
    expect(mockInvoke).toHaveBeenCalledWith('edit_list', {
      id: 'work',
      input: { name: 'Work Updated', color: 'accent' },
    });
  });
});

describe('reorderList', () => {
  it('calls reorder_list with id and position', async () => {
    mockInvoke.mockResolvedValueOnce({ id: 'work' });
    await reorderList('work', 'M');
    expect(mockInvoke).toHaveBeenCalledWith('reorder_list', { id: 'work', position: 'M' });
  });
});

describe('deleteList', () => {
  it('calls delete_list with the id', async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    await deleteList('work');
    expect(mockInvoke).toHaveBeenCalledWith('delete_list', { id: 'work', confirm_doing: false });
  });
});

// ── Tags (P4) ─────────────────────────────────────────────────────────────────

describe('listTags', () => {
  it('calls list_tags with empty args', async () => {
    mockInvoke.mockResolvedValueOnce([]);
    await listTags();
    expect(mockInvoke).toHaveBeenCalledWith('list_tags', {});
  });
});

describe('setTagColor', () => {
  it('calls set_tag_color with slug and color', async () => {
    mockInvoke.mockResolvedValueOnce({ slug: 'email', color: 'sky' });
    await setTagColor('email', 'sky');
    expect(mockInvoke).toHaveBeenCalledWith('set_tag_color', { slug: 'email', color: 'sky' });
  });
});


describe('task recurrence scope wire contract', () => {
  it('forwards both occurrence scopes and deliberate Stop without event scope aliases', async () => {
    mockInvoke.mockResolvedValue({ id: 'original', status: 'done', due: '2026-08-20' });
    await editTask('original', { due: '2026-08-22', recurrence_scope: 'this_occurrence' });
    expect(mockInvoke).toHaveBeenLastCalledWith('edit_task', { id: 'original', input: { due: '2026-08-22', recurrence_scope: 'this_occurrence' } });
    await editTask('original', { clear_recurrence: true, recurrence_scope: 'this_and_following' });
    expect(mockInvoke).toHaveBeenLastCalledWith('edit_task', { id: 'original', input: { clear_recurrence: true, recurrence_scope: 'this_and_following' } });
    await editTask('original', { title: 'Only this task' });
    expect(mockInvoke).toHaveBeenLastCalledWith('edit_task', { id: 'original', input: { title: 'Only this task' } });
  });
});

it('forwards upcoming entry targets and optimistic series guards with exact snake_case keys', async () => {
  vi.mocked(invoke).mockResolvedValue({ id: 'routine' });
  const input = { recurrence_upcoming_count: 4, recurrence_scope: 'this_and_following' as const,
    recurrence_expected: { series_id: 'series', revision: 2, enabled: true } };
  await editTask('routine', input);
  expect(invoke).toHaveBeenCalledWith('edit_task', { id: 'routine', input });
});

describe('routed event mutation delivery', () => {
  const canonicalEvent = { id: 'master-event' };

  it('attempts event-scoped delivery after a routed edit without delaying its result', async () => {
    mockInvoke.mockResolvedValueOnce(canonicalEvent).mockResolvedValueOnce(1);
    await expect(editRoutedEventDelta({
      event_id: 'occurrence-event', edit_token: 'token', operation_id: 'edit-op',
      delta: { title: 'Changed' }, account_id: 'account', calendar_id: 'calendar',
    })).resolves.toEqual(canonicalEvent);
    await Promise.resolve();
    expect(mockInvoke).toHaveBeenNthCalledWith(1, 'edit_routed_event_delta', expect.any(Object));
    expect(mockInvoke).toHaveBeenNthCalledWith(2, 'sync_calendar_event', { event_id: 'master-event' });
  });

  it('keeps a successful routed cancellation successful when delivery is offline', async () => {
    mockInvoke.mockResolvedValueOnce(canonicalEvent).mockRejectedValueOnce(new Error('offline'));
    await expect(deleteRoutedEvent({
      event_id: 'event', account_id: 'account', calendar_id: 'calendar', operation_id: 'delete-op',
    })).resolves.toEqual(canonicalEvent);
    await Promise.resolve();
    expect(mockInvoke).toHaveBeenNthCalledWith(1, 'delete_routed_event', expect.any(Object));
    expect(mockInvoke).toHaveBeenNthCalledWith(2, 'sync_calendar_event', { event_id: 'master-event' });
  });
});
