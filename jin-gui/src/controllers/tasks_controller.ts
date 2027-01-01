/**
 * TasksController — Stimulus controller for the Tasks browse + detail pane (GUI-S4, S3, S5).
 *
 * Data flow (list, S5 — Approach §4):
 *   currentScope (TaskScope) + filter → listTasks(list?, status?, priority?, tag?)
 *     → applyScope() (smart-view scopes only) → filterTasksList() → sortTasksList()
 *     → renderTasksList()
 *   Scope (which list, or which smart view) is owned by the sidebar rail —
 *   `ListsController` dispatches `jin:scope-changed`; `setScope()` below
 *   consumes it and reloads. The retired `#tasks-list-filter` select
 *   (AC-S5-07) no longer exists; this is the one control for scope now.
 *
 * Data flow (detail pane, S3 — Approach §2):
 *   selection (item click / jin:open-detail) → getTaskById(id) → TaskDto → renderTaskPane()
 *   The pane renders BESIDE the list (a CSS grid column collapsed to 0 width
 *   until a task is selected) — the list is NEVER hidden, and there is only
 *   ONE editor: the page-swap detail and the row pencil→modal editor are both
 *   retired (AC-S3-01, AC-S3-04). The pane ALWAYS hydrates via getTaskById —
 *   never from the list_tasks projection, whose body is always "" — this is
 *   the structural cure for D1 and the reason it cannot come back (AC-S3-05).
 *
 * P1 interactive mutations (all zero-schema — reuse existing bridge commands):
 *   S1.1 Complete/reopen: status-btn click → set_task_status → optimistic update
 *   S1.3 Delete: delete-btn (row, or the pane's own Delete) → confirm → delete_task
 *   S1.4 Create-in-place: add-task input Enter → create_task → list refresh
 *   S1.5 Hover cluster: delete button revealed via CSS :hover
 *
 * Connect pattern: data-controller="tasks" on the tasks <section> element.
 * Required <template> elements in the document:
 *   #tmpl-task-item      — the ONE task-item shell, row AND card (S2: item.ts buildTaskItem)
 *   #tmpl-backlink-row   — link/backlink item shell (shared)
 *
 * Targets:
 *   main                — the .tasks-main grid container (list | pane), S3
 *   listPanel           — wraps the list + empty/loading states
 *   list                — <ul> for task rows
 *   emptyState          — shown when list is empty
 *   loadingState        — shown while list invoke is in-flight
 *   statusFilter        — <select> for status filter
 *   priorityFilter      — <select> for priority filter
 *   detailPanel         — the .tasks-detail-pane element (S3: never `.hidden`ed)
 *   detailLoadingState  — shown while detail invoke is in-flight
 *   detailNotFoundState — shown when get_task returns not-found
 *   detailContent       — populated by renderTaskPane()
 *
 * Actions:
 *   tasks#applyFilter      — filter controls change event
 *   tasks#setScope         — jin:scope-changed event handler (from ListsController, S5)
 *   tasks#openDetail       — jin:open-detail event handler (from RouterController)
 *   tasks#closeDeleteTask  — cancel/close delete dialog (P1 S1.3)
 *   tasks#confirmDeleteTask — confirm button in delete dialog (P1 S1.3)
 */

import { repeatAuthority, savedRepeatDraft, type TaskRepeatDraft } from '../lib/tasks/repeat';
import { Controller } from '@hotwired/stimulus';
import {
  listTasks,
  getTaskById,
  setTaskStatus,
  editTask,
  deleteTask,
  createTask,
  listLists,
  listTags,
  editList,
  createSection,
  renameSection,
  deleteSection,
  reorderSection,
  setTagColor,
  moveTask,
  reseedPositions,
} from '../invoke';
import { ConfirmDialog } from '../lib/ui/confirm_dialog';
import { JinModal } from '../lib/ui/modal';
import { TagColorDialog } from '../lib/ui/tag_color_dialog';
import { openTagManager } from '../lib/ui/tag_manager';
import { JinSelect, JinSelectField } from '../lib/ui/select';
import { applyJinColor } from '../lib/ui/color_picker';
import { listGlyph } from '../lib/lists/identity';
import { installNavigationGuard } from '../lib/ui/navigation_guard';
import { between, compareRank } from '../lib/tasks/rank';
import { createBoardColumnsManager } from '../lib/tasks/columns_manager';
import { isJinErrorDto, toSyntheticErrorDto } from '../types/error';
import {
  filterTasksList,
  sortTasksList,
  sortTasksForMode,
  computeSubtaskDisplayInfo,
  partitionParentsAndChildren,
  type TasksFilter,
  type SubtaskDisplayInfo,
} from '../lib/tasks/transform';
import { applyScope, groupFlexibleTasks, type TaskScope } from '../lib/tasks/scopes';
import {
  intersectLegalNextStatuses,
  partitionCascadingChildren,
  computeSelectionRange,
  runBulkOperation,
} from '../lib/tasks/bulk';
import type { TaskDto, SectionDto, ListDto } from '../types/dto';
import {
  type TasksViewElements,
  type TasksTemplates,
  type TaskRowCallbacks,
  type SectionCallbacks,
  type TaskDetailCallbacks,
  type TaskAddDraft,
  type BulkPanelCallbacks,
  showTasksListLoading,
  hideTasksListLoading,
  renderTasksList,
  renderFlexibleTaskGroups,
  renderTaskPane,
  renderListViewWithSections,
  renderBoardView,
  appendTaskDisclosure,
  renderBulkPanel,
} from '../lib/tasks/render';
import { initIcons } from '../lib/icons';
import type TemporalEditorController from './temporal_editor_controller';
import type { TemporalEditorCommit, TemporalEditorSession } from './temporal_editor_controller';

// ── Module-level helpers ──────────────────────────────────────────────────────

/**
 * S1: view (list/board) is now a GLOBAL user preference, not a per-list
 * persisted field (Approach §5 — `ListDto.view` stays on the core model but
 * loses its GUI consumer). Persisted the same way lib/appearance/state.ts
 * persists appearance prefs: a plain localStorage read/write, silent on error.
 */
const TASKS_VIEW_STORAGE_KEY = 'jin.tasks.view';

/** loadPersistedView — reads the global view preference; 'list' on miss/error. */
function loadPersistedView(): 'list' | 'board' {
  try {
    return localStorage.getItem(TASKS_VIEW_STORAGE_KEY) === 'board' ? 'board' : 'list';
  } catch {
    return 'list';
  }
}

/** savePersistedView — writes the global view preference; silent no-op on error. */
function savePersistedView(view: 'list' | 'board'): void {
  try {
    localStorage.setItem(TASKS_VIEW_STORAGE_KEY, view);
  } catch {
    // Silent: localStorage unavailable (e.g. private browsing) is not fatal.
  }
}

export default class TasksController extends Controller {
  manageTags(): void {
    void openTagManager(() => {
      void this.loadList(this.currentFilter);
      if (this.selectedTaskId) void this.selectTask(this.selectedTaskId);
    });
  }
  // ── Targets ───────────────────────────────────────────────────────────────
  static targets = [
    // S3: the .tasks-main grid container — its class drives the pane's
    // collapsed (0-width) vs. open (detail-open) state.
    'main',
    'listPanel',
    'workspaceTitle',
    'workspaceIcon',
    'workspaceCount',
    'list',
    'emptyState',
    'loadingState',
    'statusFilter',
    'priorityFilter',
    'tagFilter',
    'filtersToggleBtn',
    'filtersPanel',
    'filterCount',
    'detailPanel',
    'detailLoadingState',
    'detailNotFoundState',
    'detailContent',
    // P6: view toggle + sort mode
    'viewToggleBtn',
    'sortModeSelect',
    // P5: section management form fields — the dialogs themselves are S8-
    // ported to JinModal (accessed by element id in connect(), below); these
    // inner-form targets stay Stimulus targets because host:'in-place' keeps
    // the dialog a descendant of this controller's element.
    'addSectionNameInput',
    'addSectionError',
    'deleteSectionMessage',
    // NOTE: deleteTaskDialog, editTaskDialog (S3: retired), dueDateDialog,
    // addSectionDialog, deleteSectionDialog (S8: retired, AC-S8-03) —
    // intentionally removed from targets — managed via direct JinModal/
    // ConfirmDialog references so Stimulus subtree-scoping no longer blocks
    // them (fixes DT-2).
  ];

  declare hasMainTarget: boolean;
  declare mainTarget: HTMLElement;
  declare listPanelTarget: HTMLElement;
  declare hasListPanelTarget: boolean;
  declare workspaceTitleTarget: HTMLElement;
  declare hasWorkspaceTitleTarget: boolean;
  declare workspaceIconTarget: HTMLElement;
  declare hasWorkspaceIconTarget: boolean;
  declare workspaceCountTarget: HTMLElement;
  declare hasWorkspaceCountTarget: boolean;
  declare listTarget: HTMLElement;
  declare emptyStateTarget: HTMLElement;
  declare loadingStateTarget: HTMLElement;
  declare statusFilterTarget: HTMLSelectElement;
  declare priorityFilterTarget: HTMLSelectElement;
  declare tagFilterTarget: HTMLSelectElement;
  declare hasTagFilterTarget: boolean;
  declare filtersToggleBtnTarget: HTMLButtonElement;
  declare hasFiltersToggleBtnTarget: boolean;
  declare filtersPanelTarget: HTMLElement;
  declare hasFiltersPanelTarget: boolean;
  declare filterCountTarget: HTMLElement;
  declare hasFilterCountTarget: boolean;
  declare detailPanelTarget: HTMLElement;
  declare detailLoadingStateTarget: HTMLElement;
  declare detailNotFoundStateTarget: HTMLElement;
  declare detailContentTarget: HTMLElement;
  // P6
  declare viewToggleBtnTarget: HTMLButtonElement;
  declare viewToggleBtnTargets: HTMLButtonElement[];
  declare hasViewToggleBtnTarget: boolean;
  declare sortModeSelectTarget: HTMLSelectElement;
  declare hasSortModeSelectTarget: boolean;
  // P5 section dialog form fields (dialogs themselves: S8, JinModal by id)
  declare addSectionNameInputTarget: HTMLInputElement;
  declare addSectionErrorTarget: HTMLElement;
  declare deleteSectionMessageTarget: HTMLElement;

  // ── P1 state ──────────────────────────────────────────────────────────────
  private pendingDeleteId: string | null = null;

  // ── S2: ConfirmDialog for delete ──────────────────────────────────────────
  /** Lazily-initialized delete confirm modal (ConfirmDialog extends JinModal). */
  private _deleteConfirmModal: ConfirmDialog | null = null;

  // ── S8: JinModal-hosted section dialogs (AC-S8-03, retiring the raw
  // <dialog> + Stimulus-target pair — DT-2) ─────────────────────────────────
  private _addSectionModal: JinModal | null = null;
  private _deleteSectionModal: JinModal | null = null;

  // ── S8: tag color picker (AC-S8-02) ───────────────────────────────────────
  /** Lazily-initialized tag color picker modal, reused across every chip. */
  private _tagColorModal: TagColorDialog | null = null;
  private _columnsModal: JinModal | null = null;
  private _columnsManagerDestroy: (() => void) | null = null;
  private _moveConfirmModal: ConfirmDialog | null = null;
  /** The tag slug the currently-open color picker is choosing a color for. */
  private _pendingTagColorSlug: string | null = null;

  // ── S3: selection drives the ONE detail pane (Approach §2) ────────────────
  /**
   * The task currently selected in the list (item click, or a jin:open-detail
   * deep link). null = no selection, pane collapsed. Exactly one rendered
   * item carries `aria-selected="true"` at a time (AC-S3-03).
   */
  private selectedTaskId: string | null = null;

  // ── S7: bulk multi-select (Approach: "click, shift-click range, cmd/ctrl-
  // click toggle") ───────────────────────────────────────────────────────────
  /**
   * The bulk multi-selection set. Empty = single-select mode is active
   * (`selectedTaskId` above governs, exactly as before S7). 2+ members =
   * bulk mode: `selectedTaskId` is forced `null`, `renderList()` renders the
   * bulk panel instead of the single-task pane, and aria-selected on each
   * rendered item reflects membership in THIS set instead of `selectedTaskId`
   * (`resolveItemSelected`, render.ts). Exactly one of {`selectedTaskId` set,
   * `selectedTaskIds.size >= 2`} is ever "active" — every method that
   * populates one clears the other.
   */
  private selectedTaskIds: Set<string> = new Set();
  /** Shift-click range anchor — the last plain-clicked or ctrl/cmd-toggled item. */
  private selectionAnchorId: string | null = null;
  /** Pending bulk delete confirmation (mirrors `pendingDeleteId` for the single-task path). */
  private pendingBulkDeleteIds: string[] | null = null;

  // ── P9 state ──────────────────────────────────────────────────────────────
  /**
   * Flat list of currently rendered tasks (after filter). Used by the DnD
   * handler to look up fractional position keys by task id.
   */
  private currentTasks: TaskDto[] = [];
  /** Latest optimistic status mutation per task. A stale response may never
   * overwrite a newer user decision or a newer scope refresh. */
  private readonly pendingStatusVersions = new Map<string, number>();
  private statusMutationVersion = 0;
  private loadGeneration = 0;
  private taskWriteEpoch = 0;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private needsSharedRefresh = false;
  private readonly dueVersions = new Map<string, { version: number; due: string | null; confirmed: string | null }>();
  private nextPendingTask = 0;
  private readonly pendingCreates = new Map<string, TaskDto>();
  private readonly inspectorChildren = new Map<string, { task: TaskDto; state: 'pending' | 'saved' | 'failed' }>();
  /** Keep pending edits visible across projection refreshes and order writes per task. */
  private readonly taskWrites = new Map<string, {
    confirmed: TaskDto;
    patches: Array<Partial<TaskDto>>;
    tail: Promise<unknown> | null;
  }>();
  private lastListRender = '';
  private lastRenderedScope = '';
  /**
   * S7: all known lists, refreshed on every `loadList()` (same fetch that
   * already resolves `activeList`'s sections/sort_mode) — used by the bulk
   * panel's "Move to list" control so it doesn't need its own bridge call.
   */
  private currentLists: ListDto[] = [];

  /**
   * S5 (AC-S6-10): subtask breadcrumb/progress info resolved against the
   * FULL fetched task set — set only for a smart-view scope, where
   * `applyScope` may narrow `currentTasks` down to exclude a parent that
   * doesn't itself match the view (e.g. no due date), which would otherwise
   * silently blank its child's breadcrumb chip. `undefined` for a list
   * scope, where `renderTasksList`/`renderBoardView` fall back to deriving
   * it from the (already-list-scoped, parent-and-child-share-a-list)
   * rendered set — unaffected, same as before S5.
   */
  private currentSubtaskDisplayInfo: Map<string, SubtaskDisplayInfo> | undefined = undefined;
  /**
   * Complete active-board membership before a filter narrows the visible
   * cards. The board uses this to keep a parent's inline checklist truthful
   * without duplicating a child as another card.
   */
  private boardFamilyTasks: TaskDto[] | undefined = undefined;
  /** Raw filtered board members used for family projection; `currentTasks` contains only visible cards. */
  private boardRenderedTasks: TaskDto[] | undefined = undefined;
  /** Explicit parent checklist choices for the active board. Undefined lets the renderer choose its useful default. */
  private readonly boardSubtaskExpansion = new Map<string, boolean>();
  /** In-progress inline child titles survive unrelated board redraws. */
  private readonly boardSubtaskDrafts = new Map<string, string>();
  /** Composer visibility is independent from its possibly-empty draft. */
  private readonly openBoardSubtaskComposers = new Set<string>();
  /** Restore the initiating inline control after a board checklist redraw. */
  private boardSubtaskFocus: { childId: string; kind: 'toggle' | 'move' } | null = null;

  // ── P5/P6 state ───────────────────────────────────────────────────────────
  /** Sections of the currently active list (empty if no specific list selected). */
  private currentSections: SectionDto[] = [];
  /** Ephemeral section-local composer drafts, keyed independently per list. */
  private readonly sectionTaskDrafts = new Map<string, TaskAddDraft>();
  private readonly sectionCreatesInFlight = new Set<string>();
  private readonly sectionCreateTails = new Map<string, Promise<unknown>>();
  /** Disclosure choices survive task/filter redraws for the active list. */
  private readonly sectionExpansion = new Map<string, boolean>();
  /** Section-local writes currently persisted; keyed by the originating list. */
  /** A focus request is evaluated at the DOM replacement boundary, never after it. */
  /**
   * S1: view mode is a GLOBAL user preference (Approach §5), not per-list.
   * Loaded once in connect() from localStorage['jin.tasks.view']; never reset
   * or re-derived from a list's `ListDto.view` field when switching lists.
   */
  private currentView: 'list' | 'board' = 'list';
  /** Sort mode for the currently active list. */
  private currentSortMode: string = 'manual';
  /** Destination column to acknowledge after a successful card move. */
  private boardMoveCueTaskId: string | null = null;
  private boardMoveCueTimer: number | null = null;
  // Filters begin as a single compact disclosure. The active-count remains
  // visible beside List/Board and the controls expand in place on request.
  private filtersExpanded = false;
  private _filterMedia: MediaQueryList | null = null;
  private _boundFilterMediaChange: (() => void) | null = null;
  /** ID of the currently active list (null = a smart-view scope, no single list). */
  private currentListId: string | null = null;
  private detailHydrationVersion = 0;
  private detailTransitionVersion = 0;
  private detailDraftTaskId: string | null = null;
  private repeatDrafts = new Map<string, { value: TaskRepeatDraft; version: number; authority: string }>();
  private repeatDraftVersion = 0;
  private repeatPending = new Set<string>();
  private repeatSelectFields: JinSelectField[] = [];
  private detailSavedTitle = '';
  private detailSavedBody = '';
  private pendingDetailSave: Promise<boolean> | null = null;
  private scopeSelectionVersion = 0;
  private taskNavigationGuardInstalled = false;
  private detailMedia: MediaQueryList | null = null;
  private detailMediaListener: (() => void) | null = null;
  private get activeWorkflow(): ListDto | undefined {
    return this.currentListId ? this.currentLists.find((list) => list.id === this.currentListId) : undefined;
  }
  /**
   * S5 (Approach §4) — the rail's scope model; the single source of truth
   * for "where the user is". Defaults to the Inbox smart view; `connect()`
   * promotes it to the literal default-list scope once `listLists()`
   * resolves (preserving the pre-S5 "DnD works immediately, no need to
   * click a list first" guarantee) — see `connectAutoSelect()`.
   * `currentListId` above is DERIVED from this whenever it changes (kept as
   * its own field, not a getter, so existing section/sort-mode/DnD logic —
   * and this file's own tests — can keep reading/writing it directly).
   */
  private currentScope: TaskScope = { kind: 'smart', id: 'inbox' };
  /** Pending section delete (for the confirm dialog). */
  private pendingDeleteSectionId: string | null = null;

  /** Keep the workspace identity a direct projection of the already-active scope. */
  private updateWorkspaceTitle(): void {
    if (!this.hasWorkspaceTitleTarget) return;
    if (this.currentScope.kind === 'list') {
      const list = this.currentLists.find((item) => item.id === this.currentScope.id);
      this.workspaceTitleTarget.textContent = list?.name ?? this.currentScope.id;
      this.updateWorkspaceIdentity(list?.icon ?? 'list', list?.color ?? 'accent');
      return;
    }
    const names: Record<Extract<TaskScope, { kind: 'smart' }>['id'], string> = {
      inbox: 'Inbox',
      today: 'Today',
      upcoming: 'Upcoming',
      flexible: 'Flexible',
      completed: 'Completed',
    };
    this.workspaceTitleTarget.textContent = names[this.currentScope.id];
    const identities: Record<Extract<TaskScope, { kind: 'smart' }>['id'], [string, string]> = {
      inbox: ['inbox', 'accent'], today: ['sun', 'warning'], upcoming: ['calendar-days', 'accent'],
      flexible: ['list-todo', 'sky'], completed: ['check-circle', 'success'],
    };
    this.updateWorkspaceIdentity(...identities[this.currentScope.id]);
  }

  private updateWorkspaceIdentity(icon: string, color: string): void {
    if (!this.hasWorkspaceIconTarget) return;
    const glyph = this.currentScope.kind === 'list'
      ? listGlyph(icon, this.activeWorkflow?.workflow_kind ?? null)
      : icon;
    applyJinColor(this.workspaceIconTarget, color);
    this.workspaceIconTarget.replaceChildren();
    const element = document.createElement('i');
    element.setAttribute('data-lucide', glyph);
    element.setAttribute('aria-hidden', 'true');
    this.workspaceIconTarget.appendChild(element);
    initIcons(this.workspaceIconTarget);
  }

  // ── S1: Approach §8 — the mutation chokepoint ─────────────────────────────
  //
  // guarded() wraps every READ bridge call (and every non-task-mutating write,
  // e.g. section/list-level calls): it catches a rejection, wraps a
  // non-JinErrorDto into a synthetic one (so the toast still fires), dispatches
  // `app:error` on the bubbling channel error_controller.ts listens on, and
  // resolves to `undefined` instead of throwing or swallowing. Callers must
  // treat `undefined` as "the call failed and has already been surfaced" and
  // bail out gracefully (AC-X-05).
  //
  // mutate() wraps every task-MUTATING bridge call — createTask, editTask,
  // setTaskStatus, moveTask, deleteTask, reseedPositions (AC-X-08). It is
  // guarded() plus exactly one `jin:tasks-changed` dispatch on success.
  // Success is tracked independently of the resolved value so a legitimately
  // void bridge call (reseedPositions) still counts as a success and still
  // dispatches — `result === undefined` alone cannot distinguish "failed" from
  // "succeeded with no payload".
  //
  // Every later story inherits this dispatch for free; no story re-implements it.

  // toSyntheticErrorDto now lives in ../types/error (shared with
  // ListsController) — see that module for why the `typeof err === 'string'`
  // branch matters (Tauri InvokeErrors are strings, not Error instances).

  private async guarded<T>(op: () => Promise<T>, ctx: string): Promise<T | undefined> {
    try {
      return await op();
    } catch (err: unknown) {
      const dto = isJinErrorDto(err) ? err : toSyntheticErrorDto(err, ctx);
      this.dispatch('error', { detail: dto, prefix: 'app', bubbles: true });
      return undefined;
    }
  }

  private async mutate<T>(op: () => Promise<T>, ctx: string): Promise<T | undefined> {
    let succeeded = false;
    const result = await this.guarded(async () => {
      const value = await op();
      succeeded = true;
      return value;
    }, ctx);
    if (succeeded) {
      this.notifyTasksChanged();
    }
    return result;
  }

  private notifyTasksChanged(): void {
    if (!this.element.isConnected) {
      window.dispatchEvent(new CustomEvent('jin:tasks-changed'));
      return;
    }
    this.needsSharedRefresh = true;
    this.dispatch('tasks-changed', { detail: { refreshOwner: 'tasks' }, prefix: 'jin', bubbles: true });
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      if (this.element.isConnected && this.needsSharedRefresh) void this.loadList(this.currentFilter, true);
    }, 0);
  }

  private patchVisibleTask(id: string, patch: Partial<TaskDto>): void {
    const tasks = new Set([
      ...this.currentTasks,
      ...(this.boardRenderedTasks ?? []),
      ...(this.boardFamilyTasks ?? []),
    ]);
    for (const task of tasks) if (task.id === id) Object.assign(task, patch);
  }

  private boardPlacementPatch(task: TaskDto, columnId: string, list: ListDto): Partial<TaskDto> {
    const type = list.columns.find((column) => column.id === columnId)?.type;
    const status = type === 'queue' ? 'todo' : type === 'in_progress' ? 'doing'
      : type === 'done' ? 'done' : type === 'none' && task.status === 'done' ? 'todo' : task.status;
    return { board_column_id: columnId, status, completed_at: status === 'done'
      ? task.completed_at ?? new Date().toISOString() : null };
  }

  private async createVisibleTask(
    input: { title: string; due?: string; list?: string; section_id?: string; board_column_id?: string },
    ctx: string,
    previousWrite?: Promise<unknown>,
  ): Promise<TaskDto | undefined> {
    const list = input.list ?? this.currentListId ?? this.currentLists.find((item) => item.is_default)?.id;
    const visible = Boolean(list && this.currentListId === list);
    // Let the submitting composer finish clearing its own input before the
    // optimistic render replaces the row.
    await Promise.resolve();
    const id = `pending-task-${++this.nextPendingTask}`;
    if (visible && list && this.currentListId === list) {
      const now = new Date().toISOString();
      const column = this.activeWorkflow?.columns?.find((item) => item.id === input.board_column_id);
      const task: TaskDto = {
        id, title: input.title, due: input.due ?? null, list, status: column?.type === 'in_progress' ? 'doing' : 'todo', priority: 'none',
        completed_at: null, deleted_at: null, created: now, updated: now, backlinks: [],
        section_id: input.section_id ?? null, board_column_id: input.board_column_id ?? null,
        position: '',
      };
      this.pendingCreates.set(id, task);
      if (filterTasksList([task], this.currentFilter).length) {
        this.currentTasks.push(task);
        this.boardRenderedTasks?.push(task);
      }
      this.boardFamilyTasks?.push(task);
      ++this.taskWriteEpoch;
      this.renderList();
    }
    if (previousWrite) await previousWrite;
    const result = await this.mutate(() => createTask(input), ctx);
    if (this.pendingCreates.delete(id)) {
      const replace = (tasks: TaskDto[] | undefined) => {
        if (!tasks) return;
        const index = tasks.findIndex((task) => task.id === id);
        if (index >= 0) tasks.splice(index, 1, ...(result && this.currentListId === list ? [result] : []));
      };
      replace(this.currentTasks);
      replace(this.boardRenderedTasks);
      replace(this.boardFamilyTasks);
      ++this.taskWriteEpoch;
      if (this.element.isConnected) this.renderList();
    }
    return result;
  }

  /**
   * Show a field or placement change immediately. Writes for the same task
   * are ordered, and the remaining patches are reapplied after each response.
   * A failed write restores the last confirmed value without losing later edits.
   */
  private saveTaskChange(
    id: string, patch: Partial<TaskDto>, op: () => Promise<TaskDto>, ctx: string,
  ): Promise<TaskDto | undefined> {
    let state = this.taskWrites.get(id);
    if (!state) {
      const task = this.currentTasks.find((item) => item.id === id)
        ?? this.boardFamilyTasks?.find((item) => item.id === id);
      if (!task) return this.mutate(op, ctx);
      state = { confirmed: { ...task }, patches: [], tail: null };
      this.taskWrites.set(id, state);
    }
    const writes = state;
    writes.patches.push(patch);
    ++this.taskWriteEpoch;
    this.patchVisibleTask(id, patch);
    if (this.listRenderSignature() !== this.lastListRender) this.renderList();
    const run = async () => {
      const result = await this.mutate(op, ctx);
      // Only reconcile fields owned by this write. A list projection may
      // omit detail fields and other pending edits may already be visible.
      if (result !== undefined) {
        for (const key of Object.keys(patch) as Array<keyof TaskDto>) {
          Object.assign(writes.confirmed, { [key]: result[key] });
        }
      }
      writes.patches.shift();
      const visible = Object.assign({}, writes.confirmed, ...writes.patches);
      const keys = new Set<keyof TaskDto>([
        ...Object.keys(patch) as Array<keyof TaskDto>,
        ...writes.patches.flatMap((entry) => Object.keys(entry) as Array<keyof TaskDto>),
      ]);
      const changes = Object.fromEntries([...keys].map((key) => [key, visible[key]]));
      this.patchVisibleTask(id, changes);
      ++this.taskWriteEpoch;
      if (!writes.patches.length) this.taskWrites.delete(id);
      if (this.element.isConnected && this.listRenderSignature() !== this.lastListRender) this.renderList();
      if (result === undefined && this.selectedTaskId === id && !Object.keys(patch).every((key) => key === 'due')) {
        // Field controls can have changed their own value before the request
        // failed. Restore the inspector after any newer queued writes settle.
        void (async () => {
          await Promise.resolve();
          await this.taskWrites.get(id)?.tail;
          const title = this.detailContentTarget.querySelector<HTMLElement>('.task-detail__title-editable')?.textContent?.trim();
          const body = this.detailContentTarget.querySelector<HTMLTextAreaElement>('.task-detail__body')?.value;
          const hasDraft = (title !== undefined && title !== this.detailSavedTitle)
            || (body !== undefined && body !== this.detailSavedBody);
          if (this.selectedTaskId === id && this.element.isConnected && !hasDraft) await this.refreshPane(id);
        })();
      }
      return result;
    };
    const request = writes.tail ? writes.tail.then(run) : run();
    writes.tail = request;
    return request;
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  connect(): void {
    // S1: view is a global preference (Approach §5) — load it once here, never
    // per-list. loadList() must not overwrite this when switching lists.
    this.currentView = loadPersistedView();

    // P6: keyboard shortcut Shift+V to toggle list/board view
    this._boundKeyHandler = (e: KeyboardEvent) => this.handleGlobalKeydown(e);
    document.addEventListener('keydown', this._boundKeyHandler);

    // S2: Initialise the ConfirmDialog for task delete (modal-root, no DOM dialog needed).
    this._deleteConfirmModal = new ConfirmDialog({
      title: 'Delete Task',
      ariaLabel: 'Confirm task deletion',
      confirmLabel: 'Delete',
      variant: 'danger',
      icon: 'trash-2',
      onConfirm: () => void this.confirmDeleteTask(),
    });

    // S3: the row pencil / title+body+due edit modal is RETIRED — selection
    // opens the ONE detail pane instead (Approach §2). There is no dialog to
    // adopt here anymore (AC-S3-04).

    // S8 (AC-S8-03): port the add/delete section dialogs to JinModal —
    // accessed by element id (not a Stimulus target), the same "approach (b)"
    // used for the shared temporal editor.
    // host:'in-place' keeps each dialog nested inside this controller's
    // element, so addSectionNameInputTarget / addSectionErrorTarget /
    // deleteSectionMessageTarget stay resolvable.
    const sectionCreateDialogEl = document.getElementById(
      'tasks-add-section-dialog',
    ) as HTMLDialogElement | null;
    if (sectionCreateDialogEl) {
      this._addSectionModal = JinModal.fromElement(sectionCreateDialogEl, {
        host: 'in-place',
        onPrimary: () => void this.saveAddSection(),
        onSecondary: () => this.closeAddSection(),
      });
    }

    const sectionRemoveDialogEl = document.getElementById(
      'tasks-delete-section-dialog',
    ) as HTMLDialogElement | null;
    if (sectionRemoveDialogEl) {
      // The confirm button uses .btn-danger (not .btn-primary), so it is
      // wired manually before fromElement strips its data-action — mirrors
      // ListsController's deleteDialog wiring exactly.
      const confirmBtn = sectionRemoveDialogEl.querySelector<HTMLButtonElement>('.btn-danger');
      if (confirmBtn) {
        confirmBtn.addEventListener('click', () => void this.confirmDeleteSection());
      }
      this._deleteSectionModal = JinModal.fromElement(sectionRemoveDialogEl, {
        host: 'in-place',
        onSecondary: () => this.closeDeleteSection(),
      });
    }

    // S8 (AC-S8-02): the tag color picker — one instance, reused for every
    // chip (mirrors the single reused `_deleteConfirmModal`). Which tag it is
    // currently choosing a color for lives in `_pendingTagColorSlug`.
    this._tagColorModal = new TagColorDialog({
      title: 'Tag Color',
      onPick: (color) => {
        const slug = this._pendingTagColorSlug;
        if (!slug) return;
        void this.handleSetTagColor(slug, color);
      },
    });

    // S5: Enhance filter-bar selects with the JinSelect ink-and-seal wrapper.
    // The native <select> is the source of truth — values, change events, and
    // data-action="change->tasks#applyFilter" wiring are fully preserved.
    // Stimulus resolves data-tasks-target="*Filter" on the inner <select> as
    // before (it is still a descendant of the controller's element).
    // S5: the list filter select is RETIRED (AC-S5-07) — the rail is the
    // only scope control now (Approach §4); status/priority stay here.
    JinSelect.enhanceAll(this.element);
    this.updateFilterCount();
    if (typeof window.matchMedia === 'function') {
      this._filterMedia = window.matchMedia('(max-width: 900px)');
      this._boundFilterMediaChange = () => {
        if (this.isFiltersConstrained()) this.filtersExpanded = false;
        this.updateFilterDisclosure();
      };
      this._filterMedia.addEventListener('change', this._boundFilterMediaChange);

      this.detailMedia = window.matchMedia('(max-width: 1100px)');
      this.detailMediaListener = () => this.updateDetailOverlayAccessibility();
      this.detailMedia.addEventListener('change', this.detailMediaListener);

    }
    this.updateFilterDisclosure();
    this.updateDetailOverlayAccessibility();

    // P3/P4: populate the tag filter, then auto-select the default list so
    // drag-and-drop works immediately (S5: via currentScope, not a select).
    void this.populateTags();
    void this.connectAutoSelect();
  }

  /**
   * connectAutoSelect — resolve the default list (Inbox) and promote
   * `currentScope` to that literal list scope so `currentListId` is always
   * set on first render — this preserves the pre-S5 guarantee that
   * drag-and-drop works out of the box without the user first clicking a
   * list in the rail. On failure (or no default list found), `currentScope`
   * stays at its initial value — the Inbox SMART VIEW (Approach §4) — which
   * fetches with no `list` filter, same as the retired "All Lists" fallback.
   */
  private async connectAutoSelect(): Promise<void> {
    const defaultListId = await this.resolveDefaultListId();
    if (!this.element.isConnected) return;
    if (defaultListId) {
      this.currentScope = { kind: 'list', id: defaultListId };
    }
    this.updateWorkspaceTitle();
    void this.loadList(this.currentFilter);
  }

  disconnect(): void {
    if (this.needsSharedRefresh) {
      window.dispatchEvent(new CustomEvent('jin:tasks-snapshot', { detail: null }));
      this.needsSharedRefresh = false;
    }
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.destroyRepeatSelectFields();
    ++this.loadGeneration;
    ++this.detailTransitionVersion;
    ++this.detailHydrationVersion;
    if (this.taskNavigationGuardInstalled) installNavigationGuard(null);
    this.taskNavigationGuardInstalled = false;
    if (this._boundKeyHandler) {
      document.removeEventListener('keydown', this._boundKeyHandler);
    }
    if (this._filterMedia && this._boundFilterMediaChange) {
      this._filterMedia.removeEventListener('change', this._boundFilterMediaChange);
    }
    if (this.detailMedia && this.detailMediaListener) this.detailMedia.removeEventListener('change', this.detailMediaListener);
    if (this.hasListPanelTarget) {
      this.listPanelTarget.removeAttribute('inert');
      this.listPanelTarget.removeAttribute('aria-hidden');
    }
    // S2: clean up the programmatic delete-confirm modal.
    this._deleteConfirmModal?.destroy();
    this._deleteConfirmModal = null;
    // S8: clean up the section dialogs + tag color picker modals.
    this._addSectionModal?.destroy();
    this._addSectionModal = null;
    this._deleteSectionModal?.destroy();
    this._deleteSectionModal = null;
    this._tagColorModal?.destroy();
    this._tagColorModal = null;
    this._columnsManagerDestroy?.();
    this._columnsManagerDestroy = null;
    this._columnsModal?.destroy();
    this._columnsModal = null;
    this._moveConfirmModal?.destroy();
    this._moveConfirmModal = null;
  }

  private _boundKeyHandler: ((e: KeyboardEvent) => void) | null = null;

  private handleGlobalKeydown(e: KeyboardEvent): void {
    const eventElement = e.target instanceof Element ? e.target : null;
    if (eventElement?.closest('dialog') || document.querySelector('dialog[open]')) return;
    const sheetOpen = this.hasMainTarget && this.mainTarget.classList.contains('tasks-main--detail-open')
      && (this.detailMedia?.matches ?? false);
    if (sheetOpen && !document.querySelector('dialog[open]')) {
      if (e.key === 'Escape') { e.preventDefault(); this.closePane(); return; }
      if (e.key === 'Tab') {
        const focusable = Array.from(this.detailPanelTarget.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], a[href], [tabindex]:not([tabindex="-1"])',
        )).filter((node) => !node.hidden && node.getClientRects().length > 0);
        const first = focusable[0]; const last = focusable.at(-1);
        if (first && last && (!this.detailPanelTarget.contains(document.activeElement) || e.shiftKey && document.activeElement === first || !e.shiftKey && document.activeElement === last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
      }
    }
    if (e.key === 'Escape' && this.hasFiltersToggleBtnTarget && this.isFiltersConstrained() && this.filtersExpanded) {
      this.filtersExpanded = false;
      this.updateFilterDisclosure();
      this.filtersToggleBtnTarget.focus();
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && this.isTypingTarget(e.target)) return;
    // Parent board cards are selection surfaces, but their compact child
    // controls are ordinary native controls. Do not steal the keydown which
    // causes Enter/Space to activate a nested button when another card owns
    // the board cursor.
    if ((e.key === 'Enter' || e.key === ' ') && eventElement?.closest(
      '[data-board-subtask-disclosure], .task-board-family button, .task-board-family [role="checkbox"]',
    )) return;
    // Shift+V toggles view (P6) — native form controls keep their own keys.
    if (e.key === 'V' && e.shiftKey && !e.ctrlKey && !e.metaKey) {
      if (this.isTypingTarget(e.target)) return;
      // Only toggle when in the tasks section.
      if (this.element.classList.contains('hidden')) return;
      void this.toggleView();
      return;
    }

    // S3 (AC-S3-09) / S7: Escape clears the selection (single OR bulk) and
    // collapses the pane. `clearSelection()` handles both — it is a no-op
    // superset of the pre-S7 `closePane()` call for the single-select case.
    if (e.key === 'Escape' && (this.selectedTaskId || this.selectedTaskIds.size > 0)) {
      if (this.element.classList.contains('hidden')) return;
      this.clearSelection();
      return;
    }

    // ── S7: keyboard flow (inert while a text-editing control has focus) ────
    if (this.element.classList.contains('hidden')) return;

    // `n` — focus the quick-add input (AC-S7-07: inert inside text inputs).
    if (e.key === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (this.isTypingTarget(e.target)) return;
      e.preventDefault();
      this.focusQuickAdd();
      return;
    }

    // ArrowUp/ArrowDown — move the single-select cursor (AC-S7-04).
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (this.isTypingTarget(e.target)) return;
      e.preventDefault();
      void this.moveSelectionGuarded(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }

    // Enter — open the pane for the keyboard-selected item, focus its title
    // (AC-S7-05).
    if (e.key === 'Enter') {
      if (this.isTypingTarget(e.target)) return;
      if (!this.selectedTaskId) return;
      e.preventDefault();
      void this.selectTaskAndFocusTitle(this.selectedTaskId);
      return;
    }

    // Delete/Backspace — open the delete confirmation for the
    // keyboard-selected item, or the bulk selection if 2+ are active
    // (AC-S7-06).
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.isTypingTarget(e.target)) return;
      if (this.selectedTaskIds.size >= 2) {
        e.preventDefault();
        this.openBulkDeleteDialog();
        return;
      }
      if (this.selectedTaskId) {
        const task = this.currentTasks.find((t) => t.id === this.selectedTaskId);
        if (task) {
          e.preventDefault();
          this.openDeleteDialog(task.id, task.title);
        }
      }
    }
  }

  // ── S5: resolve the default list id (Approach §4) ─────────────────────────

  /**
   * resolveDefaultListId — used only by `connectAutoSelect()` to promote the
   * initial scope to the literal default list. Non-fatal on failure (the
   * Inbox smart view stays the scope, exactly the retired "All Lists"
   * fallback's fetch shape — no `list` filter passed to `listTasks()`).
   */
  private async resolveDefaultListId(): Promise<string | null> {
    const lists = await this.guarded(() => listLists(), 'resolveDefaultListId');
    if (lists === undefined) return null;
    return lists.find((l) => l.is_default)?.id ?? null;
  }

  /**
   * setScope — S5: consumes `jin:scope-changed`, dispatched by
   * `ListsController` on a rail click (Approach §4). One control, one
   * concept — replaces the retired `#tasks-list-filter` select entirely
   * (AC-S5-07/09).
   */
  setScope(event: Event): void {
    const ce = event as CustomEvent<{ scope: TaskScope }>;
    if (!ce.detail?.scope) return;
    const version = ++this.scopeSelectionVersion;
    ++this.detailTransitionVersion;
    void (async () => {
      if (!await this.flushDetailDraft()) {
        this.dispatch('scope-set', { detail: { scope: this.currentScope }, prefix: 'jin', bubbles: true });
        return;
      }
      if (version !== this.scopeSelectionVersion) return;
      this.selectedTaskId = null;
      this.selectedTaskIds.clear();
      this.selectionAnchorId = null;
      this.setDetailOpen(false);
      this.destroyRepeatSelectFields();
      this.detailContentTarget.replaceChildren();
      this.detailDraftTaskId = null;
      this.currentScope = ce.detail.scope;
      this.setRailOpen(false);
      this.updateWorkspaceTitle();
      void this.loadList(this.currentFilter);
    })();
  }

  /** Apply a saved list identity without reloading tasks or changing scope. */
  handleListUpdated(event: Event): void {
    const updated = (event as CustomEvent<{ list?: ListDto }>).detail?.list;
    if (!updated) return;
    this.currentLists = this.currentLists.map(list => list.id === updated.id ? updated : list);
    if (this.currentScope.kind === 'list' && this.currentScope.id === updated.id) this.updateWorkspaceTitle();
  }

  /** Refresh the authoritative task projection whenever the router returns to Tasks. */
  activateSection(): void {
    void this.loadList(this.currentFilter, true);
    if (this.selectedTaskId) void this.refreshPane(this.selectedTaskId);
  }

  private setRailOpen(open: boolean): void {
    if (!open) window.dispatchEvent(new CustomEvent('jin:sidebar-selection'));
  }

  // ── S1: view toggle (Approach §5 — GLOBAL preference, not per-list) ──────

  /**
   * Toggle List ↔ Board view. S1: no bridge call at all — the view lives in
   * `localStorage['jin.tasks.view']`, never in `ListDto.view` (AC-S1-07).
   * S4 (AC-S4-07, retiring AC-S1-08): the board now renders in every scope —
   * a specific list, "All Lists", or (once S5 ships) any smart view — so
   * this is never a no-op and the toggle is never disabled.
   */
  toggleView(): void {
    if (this.activeWorkflow?.workflow_kind) return;
    const newView: 'list' | 'board' = this.currentView === 'list' ? 'board' : 'list';
    this.currentView = newView;
    savePersistedView(newView);
    this.updateViewToggleButton();
    void this.loadList(this.currentFilter);
  }

  /** viewToggle action — called by the view toggle button (data-action="click->tasks#viewToggle"). */
  viewToggle(): void {
    this.toggleView();
  }

  /** Set an explicit List or Board choice from the native segmented control. */
  setView(event: Event): void {
    if (this.activeWorkflow?.workflow_kind) return;
    const requested = (event.currentTarget as HTMLButtonElement).dataset.view;
    if (requested !== 'list' && requested !== 'board') return;
    if (requested === this.currentView) return;
    this.currentView = requested;
    savePersistedView(requested);
    this.updateViewToggleButton();
    void this.loadList(this.currentFilter);
  }

  /** sortModeChange action — called when the sort mode select changes. sort_mode stays per-list (Approach §5). */
  sortModeChange(): void {
    if (!this.currentListId || !this.hasSortModeSelectTarget) return;
    const newSortMode = this.sortModeSelectTarget.value;
    void (async () => {
      const result = await this.guarded(
        () => editList(this.currentListId!, { sort_mode: newSortMode }),
        'sortModeChange',
      );
      if (result === undefined) return;
      this.currentSortMode = newSortMode;
      void this.loadList(this.currentFilter);
    })();
  }

  private updateViewToggleButton(): void {
    if (!this.hasViewToggleBtnTarget) return;
    const segment = this.viewToggleBtnTargets[0]?.closest<HTMLElement>('.tasks-view-segment');
    if (segment) segment.hidden = Boolean(this.activeWorkflow?.workflow_kind) || this.currentScope.kind !== 'list';
    for (const button of this.viewToggleBtnTargets) {
      const view = button.dataset.view;
      if (view === 'list' || view === 'board') {
        button.setAttribute('aria-pressed', String(view === this.currentView));
      } else {
        // Compatibility for older embedded/test markup while consumers move
        // to the explicit two-button segment.
        button.setAttribute(
          'aria-label',
          this.currentView === 'list' ? 'Switch to board view' : 'Switch to list view',
        );
      }
      button.disabled = false;
      button.removeAttribute('aria-disabled');
      button.removeAttribute('title');
    }
  }

  toggleFilters(): void {
    this.filtersExpanded = !this.filtersExpanded;
    this.updateFilterDisclosure();
    if (this.filtersExpanded) {
      this.filtersPanelTarget.querySelector<HTMLElement>('select:not(:disabled)')?.focus();
    }
  }

  private isFiltersConstrained(): boolean {
    return Boolean(
      this._filterMedia?.matches
      || (this.hasMainTarget && this.mainTarget.classList.contains('tasks-main--detail-open')),
    );
  }

  private updateFilterDisclosure(): void {
    if (!this.hasFiltersToggleBtnTarget || !this.hasFiltersPanelTarget) return;
    this.filtersPanelTarget.hidden = !this.filtersExpanded;
    this.filtersToggleBtnTarget.setAttribute('aria-expanded', String(!this.filtersPanelTarget.hidden));
  }

  private updateFilterCount(): void {
    if (!this.hasFilterCountTarget) return;
    const count = [
      this.statusFilterTarget.value,
      this.priorityFilterTarget.value,
      this.hasTagFilterTarget ? this.tagFilterTarget.value : '',
    ].filter(Boolean).length;
    this.filterCountTarget.textContent = count > 0 ? String(count) : '';
    this.filterCountTarget.setAttribute('aria-label', `${count} active ${count === 1 ? 'filter' : 'filters'}`);
  }

  private updateStatusChoices(): void {
    const kind = this.activeWorkflow?.workflow_kind;
    const choices: Array<[string, string]> = kind === 'checklist'
      ? [['', 'Open with closed groups'], ['done', 'Completed only'], ['cancelled', 'Cancelled only']]
      : kind === 'board'
        ? [['', 'All columns'], ['cancelled', 'Cancelled only']]
        : [['', 'All Statuses'], ['todo', 'To Do'], ['doing', 'In Progress'], ['done', 'Done'], ['cancelled', 'Cancelled']];
    const signature = choices.map(([value]) => value).join('|');
    if (this.statusFilterTarget.dataset.workflowChoices === signature) return;
    const previous = this.statusFilterTarget.value;
    this.statusFilterTarget.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
    this.statusFilterTarget.value = choices.some(([value]) => value === previous) ? previous : '';
    this.statusFilterTarget.dataset.workflowChoices = signature;
    this.updateFilterCount();
  }

  // ── P5: Section management ────────────────────────────────────────────────

  openAddSection(): void {
    if (!this._addSectionModal || !this.currentListId) return;
    this.addSectionNameInputTarget.value = '';
    this.addSectionErrorTarget.textContent = '';
    this.addSectionErrorTarget.classList.add('hidden');
    this._addSectionModal.open();
  }

  closeAddSection(): void {
    this._addSectionModal?.close();
  }

  async saveAddSection(event?: Event): Promise<void> {
    event?.preventDefault();
    if (!this.currentListId || !this._addSectionModal) return;
    const name = this.addSectionNameInputTarget.value.trim();
    if (!name) {
      this.addSectionErrorTarget.textContent = 'Section name cannot be empty.';
      this.addSectionErrorTarget.classList.remove('hidden');
      return;
    }
    try {
      await createSection(this.currentListId, name);
      this.closeAddSection();
      void this.loadList(this.currentFilter);
    } catch (err: unknown) {
      // Keep both core and bridge failures next to the unfinished form. Tauri
      // rejects argument mismatches as raw strings rather than Error objects.
      this.addSectionErrorTarget.textContent = isJinErrorDto(err)
        ? err.message : toSyntheticErrorDto(err, 'Could not add this section.').message;
      this.addSectionErrorTarget.classList.remove('hidden');
    }
  }

  private async handleRenameSection(sectionId: string, newName: string): Promise<void> {
    if (!this.currentListId) return;
    const result = await this.guarded(
      () => renameSection(this.currentListId!, sectionId, newName),
      'handleRenameSection',
    );
    if (result === undefined) return;
    void this.loadList(this.currentFilter);
  }

  /**
   * handleReorderSection — S8 (AC-S8-01): wire the previously-dead
   * `reorderSection(listId, sectionId, position)` bridge call. `position` is
   * already a fresh rank key computed by the render layer's `between()` call
   * (lib/tasks/render.ts). Section CRUD is not one of the six task-mutating
   * calls in AC-X-08 (mirrors handleRenameSection/confirmDeleteSection above)
   * — guarded(), not mutate().
   */
  private async handleReorderSection(sectionId: string, position: string): Promise<void> {
    if (!this.currentListId) return;
    const result = await this.guarded(
      () => reorderSection(this.currentListId!, sectionId, position),
      'handleReorderSection',
    );
    if (result === undefined) return;
    void this.loadList(this.currentFilter);
  }

  private openDeleteSectionDialog(sectionId: string, sectionName: string): void {
    if (!this._deleteSectionModal) return;
    this.pendingDeleteSectionId = sectionId;
    this.deleteSectionMessageTarget.textContent =
      `Delete section "${sectionName}"? Tasks in this section will move to "No Section".`;
    this._deleteSectionModal.open();
  }

  closeDeleteSection(): void {
    this.pendingDeleteSectionId = null;
    this._deleteSectionModal?.close();
  }

  async confirmDeleteSection(): Promise<void> {
    if (!this.pendingDeleteSectionId || !this.currentListId) return;
    const sectionId = this.pendingDeleteSectionId;
    this.closeDeleteSection();
    const result = await this.guarded(
      () => deleteSection(this.currentListId!, sectionId),
      'confirmDeleteSection',
    );
    if (result === undefined) return;
    void this.loadList(this.currentFilter);
  }

  // ── S8: tag color picker (AC-S8-02) ───────────────────────────────────────

  /** Opens the shared tag color picker for `slug`, preselecting `currentColor`. */
  private openTagColorPicker(slug: string, currentColor: string): void {
    if (!this._tagColorModal) return;
    this._pendingTagColorSlug = slug;
    this._tagColorModal.updateLabel(`Choose a color for #${slug}`);
    this._tagColorModal.updateColor(currentColor);
    this._tagColorModal.open();
  }

  /** Wires the previously-dead `setTagColor(slug, color)` bridge call. */
  private async handleSetTagColor(slug: string, color: string): Promise<void> {
    const result = await this.guarded(() => setTagColor(slug, color), 'handleSetTagColor');
    if (result === undefined) return;
    // Re-hydrate the pane so its tag chips reflect the new color immediately.
    if (this.selectedTaskId) void this.refreshPane(this.selectedTaskId);
  }

  // ── P8: Due date picker ───────────────────────────────────────────────────
  //
  // S3: `openDuePicker` (the retired edit modal's due-date trigger) is gone
  // along with that modal — the pane's own due button goes through
  // `openCalendarForDetail` ('detail_due' context) instead.

  /** Open the calendar for a reschedule (overdue chip "Pick date…"). */
  private async openDueDatePickerForReschedule(taskId: string, currentDue: string | null): Promise<void> {
    this.openTemporalEditor(currentDue, (result) => {
      void this.handleReschedule(taskId, result.kind === 'set' ? result.due : '');
    });
  }

  private openTemporalEditor(
    currentDue: string | null,
    onCommit: (result: TemporalEditorCommit) => void,
    options: Pick<TemporalEditorSession, 'presentation' | 'requireDate' | 'onCancel'> = {},
  ): void {
    const dialog = document.getElementById('jin-due-date-dialog') as HTMLDialogElement | null;
    if (!dialog) { options.onCancel?.(); return; }
    const editor = this.application.getControllerForElementAndIdentifier(
      dialog,
      'temporal-editor',
    ) as TemporalEditorController | null;
    if (editor) editor.open({ initialDue: currentDue, onCommit, ...options });
    else options.onCancel?.();
  }

  /**
   * ITEM 4: Open the shared calendar for the create-task row.
   * Controller routes the calendar:selected result back to `onSelected`.
   */
  private openCalendarForCreate(currentDue: string | null, onSelected: (dueString: string) => void): void {
    this.openTemporalEditor(currentDue, (result) => {
      onSelected(result.kind === 'set' ? result.due : '');
    });
  }

  /**
   * ITEM 5: Open the shared calendar for detail-field due editing.
   */
  private openCalendarForDetail(currentDue: string | null, onSelected: (dueString: string) => void, onCancel?: () => void): void {
    this.openTemporalEditor(currentDue, (result) => {
      onSelected(result.kind === 'set' ? result.due : '');
    }, { onCancel });
  }

  /** Opens the shared calendar as a date-only recurrence cutoff editor. */
  private openCalendarForRecurrenceUntil(currentUntil: string | null, onSelected: (until: string | null) => void): void {
    this.openTemporalEditor(currentUntil, (result) => {
      onSelected(result.kind === 'set' ? result.date : null);
    }, { presentation: 'recurrence' });
  }

  private async handleReschedule(taskId: string, newDue: string): Promise<void> {
    const result = await this.saveDue(taskId, newDue || null);
    if (result === undefined) return;
    void this.loadList(this.currentFilter);
  }

  private async saveDue(taskId: string, due: string | null): Promise<TaskDto | undefined> {
    const previous = this.dueVersions.get(taskId);
    const confirmed = previous ? previous.confirmed : this.currentTasks.find((task) => task.id === taskId)?.due ?? null;
    const version = (previous?.version ?? 0) + 1;
    this.dueVersions.set(taskId, { version, due, confirmed });
    const update = (value: string | null) => {
      if (this.selectedTaskId === taskId) this.detailContentTarget.querySelector('.task-detail__due-section')
        ?.dispatchEvent(new CustomEvent('jin:task-due', { detail: value }));
    };
    update(due);
    const result = await this.saveTaskChange(taskId, { due }, () => editTask(taskId,
      due ? { due } : { clear_due: true }), 'saveDue');
    const state = this.dueVersions.get(taskId);
    if (state && result !== undefined) state.confirmed = result.due;
    if (state?.version === version) {
      if (result === undefined) update(state.confirmed);
      else update(result.due);
      this.dueVersions.delete(taskId);
    }
    return result;
  }

  // ── P9: DnD drop handler ─────────────────────────────────────────────────

  /**
   * handleDrop — called by the render layer when a task row is dropped.
   *
   * Flow:
   * 1. If the current sort mode is not "manual", flip to manual and reseed
   *    all tasks in the current section so they have valid position keys.
   * 2. Look up the position keys of aboveId / belowId from currentTasks.
   * 3. Compute `newPos = between(abovePos, belowPos)`.
   * 4. Top-insert guard: if `newPos` is empty (degenerate all-'0' key), call
   *    reseedPositions again and recompute between(null, firstPos).
   * 5. Call moveTask(draggedId, { listId, sectionId, position: newPos }).
   * 6. Reload the list.
   */
  private async handleDrop(
    draggedId: string,
    sectionId: string | null,
    aboveId: string | null,
    belowId: string | null,
  ): Promise<void> {
    const listId = this.currentListId;
    if (!listId) return; // A reorder always belongs to the list where it started.
    let dropTasks = this.currentTasks.map((task) => ({ ...task }));

    // Step 1: if not in manual mode, flip to manual and reseed positions.
    // The sort_mode flip is a list-level call (not one of the six task-mutating
    // calls in AC-X-08) — guarded() only. reseedPositions IS on that list —
    // mutate() (dispatches jin:tasks-changed on success).
    if (this.currentSortMode !== 'manual') {
      const flipped = await this.guarded(
        () => editList(listId, { sort_mode: 'manual' }),
        'handleDrop:setManualSortMode',
      );
      if (flipped === undefined) return;
      if (this.currentListId === listId) this.currentSortMode = 'manual';

      // Build ordered id list from currentTasks (in the section being dropped into).
      const tasksInSection = dropTasks.filter(
        (t) => (t.section_id ?? null) === sectionId,
      );
      const orderedIds = tasksInSection.map((t) => t.id);
      const reseeded = await this.mutate(
        () => reseedPositions(listId, sectionId, orderedIds),
        'handleDrop:reseedPositions',
      );
      if (reseeded === undefined) return;

      // Reload to get fresh position keys before computing between().
      const freshLists = await this.guarded(() => listLists(), 'handleDrop:listLists');
      const freshList = freshLists?.find((l) => l.id === listId);
      if (freshList && this.currentListId === listId) this.currentSortMode = freshList.sort_mode;
      const freshTasks = await this.guarded(
        () => listTasks({ list: listId }),
        'handleDrop:listTasks',
      );
      if (freshTasks === undefined) return;
      dropTasks = freshTasks;
    }

    // Step 2: look up positions.
    const posOf = (id: string | null): string | null => {
      if (id == null) return null;
      const t = dropTasks.find((t) => t.id === id);
      return t?.position ?? null;
    };

    const abovePos = posOf(aboveId);
    const belowPos = posOf(belowId);

    // Step 3: compute new position.
    let newPos = between(abovePos, belowPos);

    // Step 4: top-insert guard — between(null, "0...") can return "".
    if (newPos === '') {
      const tasksInSection = dropTasks.filter(
        (t) => (t.section_id ?? null) === sectionId,
      );
      const orderedIds = tasksInSection.map((t) => t.id);
      const reseeded = await this.mutate(
        () => reseedPositions(listId, sectionId, orderedIds),
        'handleDrop:reseedTopInsert',
      );
      if (reseeded === undefined) return;

      // Reload to get fresh positions.
      const freshTasks = await this.guarded(
        () => listTasks({ list: listId }),
        'handleDrop:listTasksAfterReseed',
      );
      if (freshTasks === undefined) return;
      dropTasks = freshTasks;

      // Recompute between with fresh positions.
      const abovePos2 = posOf(aboveId);
      const belowPos2 = posOf(belowId);
      newPos = between(abovePos2, belowPos2);
    }

    if (!newPos) {
      // Still empty after guard — this should not happen with a valid reseed.
      console.warn('[TasksController] DnD: computed empty position even after reseed; aborting drop.');
      return;
    }

    // Step 5: persist the move.
    const moved = await this.saveTaskChange(draggedId, { section_id: sectionId, position: newPos },
      () => moveTask(draggedId, { listId, sectionId, position: newPos }),
      'handleDrop:moveTask',
    );
    if (moved === undefined) return;

    // Step 6: reload.
    void this.loadList(this.currentFilter, true);
  }

  // ── P10: Save reminders from detail panel ─────────────────────────────────

  private async handleSaveReminders(
    taskId: string,
    reminders: Array<{ kind: string; value: string }>,
  ): Promise<void> {
    const result = await this.mutate(() => editTask(taskId, { reminders }), 'handleSaveReminders');
    if (result === undefined) return;
    // Re-hydrate the pane to reflect saved state.
    void this.refreshPane(taskId);
  }

  // ── P4: populate tag filter ───────────────────────────────────────────────

  private async populateTags(): Promise<void> {
    if (!this.hasTagFilterTarget) return;
    const tags = await this.guarded(() => listTags(), 'populateTags');
    if (tags === undefined) return; // non-fatal: tag filter shows "All Tags"
    // Keep the placeholder option, add one per tag
    const placeholder = this.tagFilterTarget.querySelector('option[value=""]');
    this.tagFilterTarget.innerHTML = '';
    if (placeholder) this.tagFilterTarget.appendChild(placeholder);
    for (const tag of tags) {
      const opt = document.createElement('option');
      opt.value = tag.slug;
      opt.textContent = `${tag.name} (${tag.task_count})`;
      this.tagFilterTarget.appendChild(opt);
    }
  }

  // ── Filter action ─────────────────────────────────────────────────────────

  /**
   * applyFilter — re-fetch the list with the current filter values.
   * data-action="change->tasks#applyFilter" on filter selects.
   */
  applyFilter(): void {
    this.updateFilterCount();
    void this.loadList(this.currentFilter);
  }

  // ── List ──────────────────────────────────────────────────────────────────

  /**
   * loadList — invoke list_tasks, apply the active scope + filter, and
   * render. When the scope is a specific list, load its sections + sort
   * mode and pass `list` through to the server-side filter (unchanged from
   * pre-S5 behavior). When the scope is a smart view (Approach §4), fetch
   * WITHOUT a `list` filter (spans every list) and narrow client-side via
   * `applyScope` — the pure function `lib/tasks/scopes.ts` exists for.
   */
  async loadList(filter: TasksFilter, preserveContent = false): Promise<void> {
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    const sharedRefresh = this.needsSharedRefresh;
    const el = this.viewElements;
    const generation = ++this.loadGeneration;
    const writeEpoch = this.taskWriteEpoch;
    const scopeKey = JSON.stringify(this.currentScope);
    if (!preserveContent && this.lastRenderedScope !== scopeKey) showTasksListLoading(el);

    // P6: when a specific list is selected, load sections + sort mode.
    // S1 (Approach §5): currentView is a GLOBAL preference — it is loaded once
    // in connect() from localStorage and never reset or re-derived here (that
    // per-list re-derivation from `activeList.view` was exactly the D5 bug:
    // switching lists silently reflowed the layout).
    const selectedListId = this.currentScope.kind === 'list' ? this.currentScope.id : null;
    if (selectedListId !== this.currentListId) {
      this.currentListId = selectedListId;
      this.currentSections = [];
      this.currentSortMode = 'manual';
      this.sectionTaskDrafts.clear();
      this.sectionExpansion.clear();
      this.boardSubtaskExpansion.clear();
      this.boardSubtaskDrafts.clear();
      this.openBoardSubtaskComposers.clear();
      this.boardSubtaskFocus = null;
    }

    // S5: `lists` is needed both for a specific list's sections/sort_mode
    // AND for `applyScope`'s smart-view resolution (the default list id +
    // the known-id set the 'inbox' scope uses for orphan detection — see
    // scopes.ts). Fetching it unconditionally is the one new bridge call a
    // smart-view scope didn't make pre-S5 ("All Lists" never looked it up);
    // cheap per Assumption A4 (personal-scale data).
    // Fetch the list metadata and task projection together. For a named list,
    // fetch its full membership so board families remain available even when
    // a filter is active. The same filter is applied below for every view.
    filter.status = this.statusFilterTarget.value || undefined;
    const [lists, fetchedTasks] = await Promise.all([
      this.guarded(() => listLists(), 'loadList:listLists'),
      this.guarded(() => listTasks({
        list: sharedRefresh ? undefined : selectedListId || undefined,
        status: sharedRefresh || selectedListId ? undefined : filter.status || undefined,
        priority: sharedRefresh || selectedListId ? undefined : filter.priority || undefined,
        tag: sharedRefresh || selectedListId ? undefined : filter.tag || undefined,
      }), 'loadList:listTasks'),
    ]);
    if (generation !== this.loadGeneration || !this.element.isConnected) return;
    if (writeEpoch !== this.taskWriteEpoch) {
      // The request began before a write settled. Retry this scope, including
      // when it is a navigation load, so it can never be stranded loading.
      return this.loadList(filter, preserveContent);
    }
    if (sharedRefresh && lists && fetchedTasks) {
      this.needsSharedRefresh = false;
      this.dispatch('tasks-snapshot', { detail: { lists, tasks: fetchedTasks }, prefix: 'jin', bubbles: true });
    } else if (sharedRefresh) {
      // The rail invalidated its previous request when the save completed.
      // Let it recover independently if the shared read failed.
      this.dispatch('tasks-snapshot', { detail: { failed: true }, prefix: 'jin', bubbles: true });
    }
    // S7: cache the full list set for the bulk panel's "Move to list" select.
    this.currentLists = lists ?? [];
    this.updateWorkspaceTitle();
    this.updateStatusChoices();
    if (selectedListId) {
      const activeList = lists?.find((l) => l.id === selectedListId);
      if (activeList) {
        this.currentSections = activeList.sections;
        this.currentSortMode = activeList.sort_mode;
      }
    }

    // Board family context must be derived before the active status/tag/etc.
    // filter removes a related card. Keep the normal server-narrowed query for
    // every other surface, while board scopes fetch their one list in full and
    // apply the same client filter only to visible cards below.
    const boardScope = Boolean(selectedListId) && (
      this.activeWorkflow?.workflow_kind === 'board'
      || (!this.activeWorkflow?.workflow_kind && this.currentView === 'board')
    );
    const tasks = fetchedTasks?.filter((task) => !sharedRefresh || !selectedListId || task.list === selectedListId).map((task) => {
      const writes = this.taskWrites.get(task.id);
      const statusPending = this.pendingStatusVersions.has(task.id);
      const current = statusPending
        ? this.currentTasks.find((item) => item.id === task.id)
          ?? this.boardFamilyTasks?.find((item) => item.id === task.id)
        : undefined;
      return writes || (statusPending && current)
        ? Object.assign({}, task, statusPending && current
          ? { status: current.status, completed_at: current.completed_at } : {}, ...(writes?.patches ?? []))
        : { ...task };
    });
    if (tasks && selectedListId) {
      tasks.push(...[...this.pendingCreates.values()].filter((task) => task.list === selectedListId));
    }
    if (generation !== this.loadGeneration || !this.element.isConnected) return;
    hideTasksListLoading(el);
    if (tasks === undefined) return; // guarded() already surfaced app:error

    // S5: narrow to the active smart view (a no-op for a list scope — the
    // server-side `list` filter above already did that id-based narrowing,
    // and filterTasksList below keeps that contract, AC-X-06).
    const scoped =
      this.currentScope.kind === 'smart' ? applyScope(tasks, this.currentScope, lists ?? []) : tasks;

    // AC-S6-10: resolve subtask breadcrumbs/progress against the full family
    // before filtering visible cards. A board filter can otherwise hide the
    // parent in one lane or a child in another and erase their relationship.
    const boardMembers = boardScope
      ? tasks.filter((task) => task.deleted_at === null && task.status !== 'cancelled')
      : undefined;
    this.currentSubtaskDisplayInfo = boardMembers
      ? computeSubtaskDisplayInfo(boardMembers)
      : this.currentScope.kind === 'smart' ? computeSubtaskDisplayInfo(tasks) : undefined;
    this.boardFamilyTasks = boardMembers;

    // Client-side filter to match the invoke filter (safety net + test surface)
    const filtered = filterTasksList(scoped, filter);

    // P9: keep a snapshot so handleDrop can look up positions by id.
    // The board renders matching children inside their matching parent. Keep
    // controller-wide selection, bulk, and keyboard navigation scoped to the
    // cards a person can actually see; `boardRenderedTasks` preserves the raw
    // set the renderer needs to build those inline children.
    this.boardRenderedTasks = boardScope ? filtered : undefined;
    this.currentTasks = boardScope ? partitionParentsAndChildren(filtered).topLevel : filtered;
    if (this.hasWorkspaceCountTarget) {
      const open = filtered.filter((task) => task.status !== 'done' && task.status !== 'cancelled').length;
      this.workspaceCountTarget.textContent = `${open} open`;
    }

    if (this.listRenderSignature() !== this.lastListRender) this.renderList();
  }

  /**
   * renderList — S3: the branch-render logic extracted out of loadList() so
   * it can also be called from selectTask()/closePane() (re-rendering just
   * the selection's aria-selected state, without a network round-trip).
   * Reads currentTasks/currentSections/currentSortMode/currentView/
   * selectedTaskId; does not fetch anything.
   */
  private listRenderSignature(): string {
    // The list projection never displays the inspector's body or history.
    const visibleFields = (tasks: TaskDto[] | undefined) => tasks?.map((task) => [
      task.id, task.title, task.status, task.priority, task.due, task.list,
      task.completed_at, task.deleted_at, task.updated, task.section_id,
      task.board_column_id, task.position, task.parent, task.tags, Boolean(task.recurrence),
    ]);
    return JSON.stringify([
      this.currentScope, this.currentView, this.currentFilter, this.currentSections,
      this.currentSortMode, this.activeWorkflow,
      this.currentLists.map((list) => [list.id, list.name, list.icon, list.color]),
      visibleFields(this.currentTasks), visibleFields(this.boardRenderedTasks),
      visibleFields(this.boardFamilyTasks), this.currentSubtaskDisplayInfo && [...this.currentSubtaskDisplayInfo],
      this.selectedTaskId, [...this.selectedTaskIds], [...this.pendingStatusVersions.keys()],
    ]);
  }

  private renderList(): void {
    const list = this.viewElements.list;
    const scrollPositions: Array<[HTMLElement, number, number]> = [];
    const sameScope = this.lastRenderedScope === JSON.stringify(this.currentScope);
    const boardScroll = sameScope ? list.querySelector<HTMLElement>('.tasks-board')?.scrollLeft ?? 0 : 0;
    for (let node: HTMLElement | null = sameScope ? list : null; node; node = node.parentElement) {
      if (node.scrollTop || node.scrollLeft) scrollPositions.push([node, node.scrollTop, node.scrollLeft]);
    }
    const active = document.activeElement instanceof HTMLElement && list.contains(document.activeElement)
      ? document.activeElement : null;
    const taskId = active?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId;
    const sectionId = active?.closest<HTMLElement>('[data-section-id]')?.dataset.sectionId;
    const columnId = active?.closest<HTMLElement>('[data-board-column-id]')?.dataset.boardColumnId;
    const drafts = (sameScope ? Array.from(list.querySelectorAll<HTMLInputElement>('.task-add-input')) : []).map((input) => ({
      section: input.closest<HTMLElement>('[data-section-id]')?.dataset.sectionId,
      column: input.closest<HTMLElement>('[data-board-column-id]')?.dataset.boardColumnId,
      value: input.value,
      due: input.dataset.pendingDue,
    }));
    const controlClass = active?.classList[0];
    const inputSelection = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      ? { value: active.value, start: active.selectionStart, end: active.selectionEnd } : null;
    this.renderListContents();
    const board = list.querySelector<HTMLElement>('.tasks-board');
    if (board) board.scrollLeft = boardScroll;
    for (const input of list.querySelectorAll<HTMLInputElement>('.task-add-input')) {
      const section = input.closest<HTMLElement>('[data-section-id]')?.dataset.sectionId;
      const column = input.closest<HTMLElement>('[data-board-column-id]')?.dataset.boardColumnId;
      const draft = drafts.find((item) => item.section === section && item.column === column);
      if (draft && (draft.value || draft.due) && !input.value && !input.dataset.pendingDue) {
        input.dispatchEvent(new CustomEvent('jin:restore-task-draft', { detail: { title: draft.value, due: draft.due } }));
      }
    }
    for (const [node, top, left] of scrollPositions) {
      node.scrollTop = top;
      node.scrollLeft = left;
    }
    for (const row of list.querySelectorAll<HTMLElement>('[data-task-id]')) {
      if (row.classList.contains('task-item') && this.pendingCreates.has(row.dataset.taskId ?? '')) {
        row.inert = true;
        row.setAttribute('aria-busy', 'true');
      }
    }
    this.lastRenderedScope = JSON.stringify(this.currentScope);
    this.lastListRender = this.listRenderSignature();
    if (!sameScope || !active || active.isConnected || !controlClass) return;
    const candidates = Array.from(list.getElementsByClassName(controlClass));
    const replacement = candidates.find((node): node is HTMLElement => {
      if (!(node instanceof HTMLElement)) return false;
      if (taskId) return node.closest<HTMLElement>('[data-task-id]')?.dataset.taskId === taskId;
      return (!sectionId || node.closest<HTMLElement>('[data-section-id]')?.dataset.sectionId === sectionId)
        && (!columnId || node.closest<HTMLElement>('[data-board-column-id]')?.dataset.boardColumnId === columnId);
    });
    if (!replacement) return;
    if (inputSelection && (replacement instanceof HTMLInputElement || replacement instanceof HTMLTextAreaElement)) {
      replacement.value = inputSelection.value;
      if (inputSelection.start !== null && inputSelection.end !== null) {
        replacement.setSelectionRange(inputSelection.start, inputSelection.end);
      }
    }
    replacement.focus({ preventScroll: true });
  }

  private renderListContents(): void {
    const el = this.viewElements;
    const filtered = this.boardRenderedTasks ?? this.currentTasks;
    const checklist = this.activeWorkflow?.workflow_kind === 'checklist' && !this.statusFilterTarget.value;
    // Route whole visible families by their root's status. A completed child
    // stays beneath its open parent; a terminal parent carries its children
    // into the disclosure. Missing/filtered parents are already standalone
    // roots in partitionParentsAndChildren, so filters never insert tasks.
    const families = checklist ? partitionParentsAndChildren(filtered) : null;
    const familyTasks = (belongs: (root: TaskDto) => boolean): TaskDto[] =>
      families?.topLevel.filter(belongs).flatMap((root) => [root, ...(families.childrenByParent.get(root.id) ?? [])]) ?? [];
    const openTasks = checklist
      ? familyTasks((root) => root.status !== 'done' && root.status !== 'cancelled')
      : filtered;
    const selectedListId = this.currentListId;

    const callbacks: TaskRowCallbacks = {
      // S7: click / shift-click / ctrl-cmd-click multi-select. Takes over
      // the item body's click entirely (item.ts falls back to `onNavigate`
      // only when this is omitted) — the plain-click branch below reproduces
      // the exact pre-S7 single-select-opens-the-pane behavior.
      onItemClick: (taskId, event) => {
        this.handleItemClick(taskId, event);
      },
      onStatusToggle: (taskId, currentStatus) => {
        void this.handleStatusToggle(taskId, currentStatus);
      },
      isStatusPending: (taskId) => this.pendingStatusVersions.has(taskId),
      onDeleteRequest: (taskId, taskTitle) => {
        this.openDeleteDialog(taskId, taskTitle);
      },
      onCreateTask: (title, due) => { void this.handleCreateTask(title, due); },
      // ITEM 4: calendar for create-row due date
      onPickDueForCreate: (currentDue, onSelected) => {
        this.openCalendarForCreate(currentDue, onSelected);
      },
      // P8: reschedule affordance
      onReschedule: (taskId, newDue) => {
        void this.handleReschedule(taskId, newDue);
      },
      onPickDate: (taskId, currentDue) => {
        void this.openDueDatePickerForReschedule(taskId, currentDue);
      },
      // P9: DnD
      // Manual row ordering has a truthful affordance only in one concrete
      // list. Board cards retain their independent status-column drag path.
      onDrop: this.currentListId
        ? (draggedId, sectionId, aboveId, belowId) => {
            void this.handleDrop(draggedId, sectionId, aboveId, belowId);
          }
        : undefined,
      // S4: board Kanban-by-status — Reopen action + cross-column drop.
      onReopen: (taskId) => {
        void this.handleReopen(taskId);
      },
      onStatusDrop: (taskId, targetStatus) => {
        void this.handleStatusDrop(taskId, targetStatus);
      },
      onColumnDrop: (taskId, columnId) => { void this.handleColumnDrop(taskId, columnId); },
      onEditBoardColumn: (columnId) => { void this.manageColumns(columnId); },
      onColumnCreate: (columnId, title, due) => { void this.handleCreateTask(title, due, columnId); },
      onManageSubtasks: (taskId) => { void this.selectTaskAndFocusSubtasks(taskId); },
      onToggleBoardSubtask: (parentId, childId, currentStatus) => {
        void this.handleBoardSubtaskStatus(parentId, childId, currentStatus);
      },
      onSelectBoardSubtask: (_parentId, childId) => { void this.selectTask(childId); },
      onAddBoardSubtask: (parentId, title) => this.addBoardSubtask(parentId, title),
      isBoardSubtasksExpanded: (parentId) => this.boardSubtaskExpansion.get(parentId),
      onSetBoardSubtasksExpanded: (parentId, expanded) => {
        this.boardSubtaskExpansion.set(parentId, expanded);
      },
      getBoardSubtaskDraft: (parentId) => this.boardSubtaskDrafts.get(parentId),
      onSetBoardSubtaskDraft: (parentId, value) => {
        if (value === null) this.boardSubtaskDrafts.delete(parentId);
        else this.boardSubtaskDrafts.set(parentId, value);
      },
      isBoardSubtaskComposerOpen: (parentId) => this.openBoardSubtaskComposers.has(parentId),
      onSetBoardSubtaskComposerOpen: (parentId, open) => {
        if (open) this.openBoardSubtaskComposers.add(parentId);
        else this.openBoardSubtaskComposers.delete(parentId);
      },
      onMoveBoardSubtask: (parentId, childId, columnId) => {
        return this.moveBoardSubtask(parentId, childId, columnId);
      },
    };

    // These callbacks close over the rendered list id instead of consulting
    // currentListId later. A detached row can still finish an async callback
    // after navigation; it must never put its draft into the newly selected
    // list's composer.
    const renderedListId = selectedListId;
    const draftKeyForRenderedList = (sectionId: string | null): string =>
      this.sectionDraftKeyForList(renderedListId, sectionId);
    const sectionCallbacks: SectionCallbacks = {
      onRenameSection: (sectionId, newName) => {
        void this.handleRenameSection(sectionId, newName);
      },
      onDeleteSection: (sectionId, sectionName) => {
        this.openDeleteSectionDialog(sectionId, sectionName);
      },
      onAddSection: () => {
        this.openAddSection();
      },
      onReorderSection: (sectionId, position) => {
        void this.handleReorderSection(sectionId, position);
      },
      onCreateTaskInSection: (sectionId, title, due, draft) => this.handleCreateTaskInSection(sectionId, title, due, draft),
      getSectionTaskDraft: (sectionId) => this.sectionTaskDrafts.get(draftKeyForRenderedList(sectionId)),
      isSectionCreatePending: (sectionId, draft) => this.sectionCreatesInFlight.has(
        this.sectionCreateKey(draftKeyForRenderedList(sectionId), draft),
      ),
      onSetSectionTaskDraft: (sectionId, value) => {
        if (this.currentListId === renderedListId) {
          this.sectionTaskDrafts.set(draftKeyForRenderedList(sectionId), value);
        }
      },
      isSectionExpanded: (sectionId) => this.sectionExpansion.get(draftKeyForRenderedList(sectionId)),
      onSetSectionExpanded: (sectionId, expanded) => {
        if (this.currentListId === renderedListId) {
          this.sectionExpansion.set(draftKeyForRenderedList(sectionId), expanded);
        }
      },
    };

    // S3 (Approach §2): selecting a task item opens the ONE detail pane
    // beside the list — it never navigates away or swaps a page.
    const onNavigate = (kind: string, id: string) => {
      if (kind === 'tasks') {
        void this.selectTask(id);
      } else {
        this.navigateTo(kind as 'notes' | 'tasks' | 'events', id);
      }
    };

    // P6/DT-4/S4: render branch based on view + list selection.
    //
    // Gate is evaluated in view-priority order:
    //   1. Board view (ANY scope — a specific list, "All Lists", or a smart
    //      view once S5 ships): renderBoardView always wins for board now.
    //      S4 (AC-S4-07, retiring AC-S1-08) removes the `selectedListId &&`
    //      gate this branch used to carry — the board is Kanban by
    //      TaskStatus (never section), so it no longer needs a specific
    //      list's sections to render meaningfully.
    //   2. List view with sections (specific list + ≥1 section): renderListViewWithSections
    //   3. Flat list view (no list selected, or list view with no sections): renderTasksList
    //
    // DT-4 root cause (pre-S4): the old gate put `currentSections.length > 0`
    // first, so a sectionless list with board view fell through to
    // renderTasksList and ignored currentView entirely.
    const boardView = this.activeWorkflow?.workflow_kind === 'board'
      || (!this.activeWorkflow?.workflow_kind && this.currentScope.kind === 'list' && this.currentView === 'board');
    const namedListView = Boolean(selectedListId)
      && this.currentScope.kind === 'list'
      && !boardView;
    if (namedListView) el.list.dataset.tasksListPresentation = 'list';
    else delete el.list.dataset.tasksListPresentation;
    if (boardView) {
      // `renderBoardView` owns the actual labelled list/column semantics.
      // This static host is only a layout wrapper in board mode.
      el.list.setAttribute('role', 'presentation');
      el.list.removeAttribute('aria-multiselectable');
      el.list.removeAttribute('aria-label');
    } else {
      el.list.setAttribute('role', 'listbox');
      el.list.setAttribute('aria-multiselectable', 'true');
      el.list.setAttribute('aria-label', 'Tasks list');
    }

    if (this.currentScope.kind === 'smart' && this.currentScope.id === 'flexible') {
      renderFlexibleTaskGroups(
        el,
        this.viewTemplates,
        groupFlexibleTasks(filtered, this.currentLists),
        onNavigate,
        callbacks,
        this.selectedTaskId,
        this.currentSubtaskDisplayInfo,
        this.selectedTaskIds,
      );
    } else if (boardView) {
      // Board view: Kanban by TaskStatus (Todo/Doing/Done), any scope.
      el.list.classList.remove('hidden');
      el.emptyState.classList.add('hidden');
      renderBoardView(
        el.list,
        this.viewTemplates,
        openTasks,
        this.currentSortMode,
        onNavigate,
        callbacks,
        this.selectedTaskId,
        this.currentSubtaskDisplayInfo,
        this.selectedTaskIds,
        this.activeWorkflow?.workflow_kind === 'board' ? this.activeWorkflow.columns : undefined,
        this.activeWorkflow?.workflow_kind === 'board' ? this.activeWorkflow.initial_column_id : undefined,
        this.boardFamilyTasks,
      );
    } else if (selectedListId && this.currentSections.length > 0) {
      // List view with sections.
      el.list.classList.remove('hidden');
      el.emptyState.classList.add('hidden');
      renderListViewWithSections(
        el.list,
        this.viewTemplates,
        openTasks,
        this.currentSections,
        this.currentSortMode,
        onNavigate,
        callbacks,
        sectionCallbacks,
        this.selectedTaskId,
        this.selectedTaskIds,
      );
    } else {
      // Flat list view (no sections, or "all lists").
      // When a specific list is selected, respect its sort_mode so a drag-reorder is
      // immediately visible (manual → position asc via sortTasksForMode).
      // The "All Lists" aggregate view uses the global priority+updated sort.
      const sorted = selectedListId
        ? sortTasksForMode(openTasks, this.currentSortMode)
        : sortTasksList(openTasks);
      // S6 (AC-S6-13): nest children under their parent ONLY in a list scope
      // (a single list is selected) — "All Lists" renders every task standalone.
      renderTasksList(
        el,
        this.viewTemplates,
        sorted,
        onNavigate,
        callbacks,
        this.selectedTaskId,
        Boolean(selectedListId),
        this.currentSubtaskDisplayInfo,
        this.selectedTaskIds,
        // Bug B fix: a sectionless list (currentSections.length === 0) falls
        // through to this flat-list branch and would otherwise never get an
        // Add Section control (renderListViewWithSections requires >0
        // sections to render at all). "All Lists" (no selectedListId) still
        // gets none — sections are a single-list concept.
        selectedListId ? sectionCallbacks.onAddSection : undefined,
        namedListView ? {
          sectionId: null,
          initialDraft: sectionCallbacks.getSectionTaskDraft?.(null),
          onDraftChange: (draft) => sectionCallbacks.onSetSectionTaskDraft?.(null, draft),
          onSubmit: (title, due, draft) => this.handleCreateTaskInSection(null, title, due, draft),
          keepComposerVisibleWhenEmpty: !this.currentFilter.status && !this.currentFilter.priority && !this.currentFilter.tag,
        } : undefined,
      );
    }

    if (checklist) {
      appendTaskDisclosure(el.list, 'Completed', sortTasksForMode(familyTasks((root) => root.status === 'done'), this.currentSortMode),
        this.viewTemplates, onNavigate, callbacks, this.selectedTaskId, this.selectedTaskIds);
      appendTaskDisclosure(el.list, 'Cancelled', sortTasksForMode(familyTasks((root) => root.status === 'cancelled'), this.currentSortMode),
        this.viewTemplates, onNavigate, callbacks, this.selectedTaskId, this.selectedTaskIds);
    }

    // Update view toggle button state.
    this.updateViewToggleButton();
    const manage = this.element.querySelector<HTMLButtonElement>('.tasks-manage-columns');
    if (manage) manage.hidden = this.activeWorkflow?.workflow_kind !== 'board';
    if (this.hasSortModeSelectTarget) {
      this.sortModeSelectTarget.value = this.currentSortMode;
    }

    // S7: 2+ selected -> the pane switches to the bulk panel instead of a
    // single task's fields (Approach: "the pane switches to a bulk panel").
    // Synchronous — every selected task is already in `filtered`/currentTasks,
    // no bridge fetch needed (unlike the single-select pane, which always
    // re-hydrates via getTaskById for the D1 reason — AC-S3-05 — that does
    // not apply here: the bulk panel never reads/writes a task's `body`).
    if (this.selectedTaskIds.size >= 2) {
      this.updateBulkPanel();
    }

    if (this.boardMoveCueTaskId) {
      const arrived = el.list.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(this.boardMoveCueTaskId)}"]`);
      arrived?.classList.add('task-item--board-arrived');
      if (this.boardMoveCueTimer !== null) window.clearTimeout(this.boardMoveCueTimer);
      this.boardMoveCueTimer = window.setTimeout(() => {
        el.list.querySelectorAll('.task-item--board-arrived').forEach((card) => card.classList.remove('task-item--board-arrived'));
        this.boardMoveCueTimer = null;
      }, 700);
      this.boardMoveCueTaskId = null;
    }

    initIcons();
  }

  // ── Detail pane (S3 — Approach §2) ──────────────────────────────────────────
  //
  // ONE editor, beside the list, never a page swap and never a modal. The
  // list is NEVER hidden (AC-S3-01); switching selection re-hydrates the pane
  // in place, in one click (AC-S3-02). The pane ALWAYS hydrates via
  // getTaskById — never from the list_tasks projection, whose body is always
  // "" — the structural cure for D1 (AC-S3-05).

  /**
   * openDetail — handle jin:open-detail event from RouterController (deep link).
   * data-action="jin:open-detail->tasks#openDetail" on the section element.
   */
  openDetail(event: Event): void {
    const ce = event as CustomEvent<{ id: string }>;
    if (!ce.detail?.id) return;
    void this.handleOpenDetail(ce.detail.id);
  }

  /**
   * handleOpenDetail — AC-S3-08: a deep link may reference a task outside the
   * active scope. Fetch the task first (the same getTaskById the pane always
   * uses), switch scope to its list if needed, THEN select — the list stays
   * visible and clickable throughout, never a page swap.
   *
   * S5: switching scope here is a TasksController-initiated change (not a
   * rail click), so it dispatches `jin:scope-set` — a distinct event from
   * `jin:scope-changed` — purely so `ListsController` can update its own
   * active-row indicator without looping back into another `setScope()`
   * reload (see lists_controller.ts's class doc comment).
   */
  private async handleOpenDetail(taskId: string): Promise<void> {
    const transition = ++this.detailTransitionVersion;
    if (taskId === this.selectedTaskId) return;
    if (!await this.flushDetailDraft()) return;
    // S7: a deep link is always a single-task selection — abandon any active
    // bulk multi-selection so the invariant (exactly one of `selectedTaskId`
    // set / `selectedTaskIds.size >= 2`) holds regardless of entry point.
    this.selectedTaskIds.clear();
    const task = await this.fetchTaskForPane(taskId);
    if (task === undefined) return;
    if (transition !== this.detailTransitionVersion) return;
    // The existing inspector stays editable while a deep link is fetched.
    // Persist any input made during that wait before changing ownership.
    if (!await this.flushDetailDraft() || transition !== this.detailTransitionVersion) return;
    if (task.list !== this.currentListId) {
      // Loading another list is the last asynchronous step. Prevent a new
      // draft from forming while its old owner is about to be replaced.
      this.detailContentTarget.inert = true;
      this.currentScope = { kind: 'list', id: task.list };
      this.updateWorkspaceTitle();
      this.dispatch('scope-set', { detail: { scope: this.currentScope }, prefix: 'jin', bubbles: true });
      try {
        await this.loadList(this.currentFilter);
      } finally {
        this.detailContentTarget.inert = false;
      }
      if (transition !== this.detailTransitionVersion) return;
    }
    this.selectedTaskId = taskId;
    this.renderList();
    this.setDetailOpen(true);
    await this.hydratePaneFromTask(task);
  }

  /**
   * selectTask — an item click selects it: the pane opens BESIDE the list
   * (which never gets a `.hidden` class — AC-S3-01) and re-hydrates in a
   * single click, with no intermediate back navigation (AC-S3-02).
   */
  private async selectTask(taskId: string): Promise<void> {
    if (taskId === this.selectedTaskId && this.mainTarget.classList.contains('tasks-main--detail-open')) return;
    const transition = ++this.detailTransitionVersion;
    if (!await this.flushDetailDraft() || transition !== this.detailTransitionVersion) return;
    // S7: a plain single-item select always wins over any active bulk
    // multi-selection (same invariant as handleOpenDetail above).
    this.selectedTaskIds.clear();
    this.selectedTaskId = taskId;
    this.renderList();
    this.setDetailOpen(true);
    this.destroyRepeatSelectFields();
    this.viewElements.detailContent.innerHTML = '';
    const task = await this.fetchTaskForPane(taskId);
    if (task === undefined) return;
    // S7: guard against a stale/superseded call clobbering a NEWER selection
    // made while this fetch was in flight (e.g. a rapid ctrl-click sequence
    // that moved on to bulk-select mode before this single-select's fetch
    // resolved) — same pattern `refreshPane` already uses below.
    if (this.selectedTaskId !== taskId || transition !== this.detailTransitionVersion) return;
    await this.hydratePaneFromTask(task);
  }

  /** Opens the existing parent inspector and sends a keyboard user straight
   * to its built-in subtask manager, including when that parent is open. */
  private async selectTaskAndFocusSubtasks(taskId: string): Promise<void> {
    await this.selectTask(taskId);
    if (this.selectedTaskId !== taskId || this.detailDraftTaskId !== taskId
      || !this.mainTarget.classList.contains('tasks-main--detail-open')) return;
    const subtasks = this.detailContentTarget.querySelector<HTMLElement>('.task-detail__subtasks');
    if (!subtasks) return;
    subtasks.tabIndex = -1;
    subtasks.focus();
  }

  /**
   * refreshPane — re-hydrate the pane for a task that is already selected
   * (used after a save whose effect the pane's own fields must reflect,
   * e.g. status — legal next-statuses change with the new status).
   */
  private async refreshPane(taskId: string): Promise<void> {
    if (this.selectedTaskId !== taskId) return;
    if (!await this.flushDetailDraft()) return;
    const refreshVersion = ++this.detailHydrationVersion;
    const task = await this.fetchTaskForPane(taskId);
    if (task === undefined || refreshVersion !== this.detailHydrationVersion || this.selectedTaskId !== taskId) return;
    await this.hydratePaneFromTask(task);
  }

  /**
   * closePane — AC-S3-09: Escape or the pane's own close (X) control clears
   * the selection and collapses the pane.
   */
  private closePane(): void {
    ++this.detailTransitionVersion;
    void this.closePaneGuarded();
  }

  private async closePaneGuarded(): Promise<void> {
    if (!await this.flushDetailDraft()) return;
    this.detailHydrationVersion++;
    const closedTaskId = this.selectedTaskId;
    this.selectedTaskId = null;
    this.detailDraftTaskId = null;
    this.setDetailOpen(false);
    this.destroyRepeatSelectFields();
    this.viewElements.detailContent.innerHTML = '';
    this.renderList();
    if (closedTaskId) {
      const body = Array.from(this.viewElements.list.querySelectorAll<HTMLElement>('.task-item__body'))
        .find((candidate) => candidate.dataset.taskId === closedTaskId);
      const inlineChildTitle = Array.from(this.viewElements.list.querySelectorAll<HTMLElement>('.task-board-family__row'))
        .find((row) => row.dataset.taskId === closedTaskId)
        ?.querySelector<HTMLButtonElement>('.task-board-family__title');
      (inlineChildTitle ?? body)?.focus();
    }
  }

  /** setDetailOpen — toggles the `.tasks-main--detail-open` grid-track class. */
  private setDetailOpen(open: boolean): void {
    if (this.hasMainTarget) {
      this.mainTarget.classList.toggle('tasks-main--detail-open', open);
    }
    this.updateDetailOverlayAccessibility();
    if (open && !this.taskNavigationGuardInstalled) {
      installNavigationGuard(async (intent) => {
        if (intent.kind === 'tasks') return true;
        const saved = await this.flushDetailDraft();
        if (saved) {
          this.taskNavigationGuardInstalled = false;
          installNavigationGuard(null);
        }
        return saved;
      });
      this.taskNavigationGuardInstalled = true;
    } else if (!open && this.taskNavigationGuardInstalled) {
      installNavigationGuard(null);
      this.taskNavigationGuardInstalled = false;
    }
    if (open && this.isFiltersConstrained()) this.filtersExpanded = false;
    this.updateFilterDisclosure();
  }

  /**
   * Detail is an in-place full-workspace view. Its list remains rendered to
   * preserve context and scroll position, so CSS alone cannot keep covered
   * controls out of keyboard navigation.
   */
  private updateDetailOverlayAccessibility(): void {
    if (!this.hasMainTarget || !this.hasListPanelTarget) return;
    const covered = this.mainTarget.classList.contains('tasks-main--detail-open')
      && (this.detailMedia?.matches ?? false);
    this.listPanelTarget.toggleAttribute('inert', covered);
    if (covered) {
      this.detailPanelTarget.setAttribute('role', 'dialog');
      this.detailPanelTarget.setAttribute('aria-modal', 'true');
      this.detailPanelTarget.setAttribute('aria-label', 'Task details');
      if (!this.detailPanelTarget.contains(document.activeElement)) {
        this.detailPanelTarget.querySelector<HTMLElement>('.tasks-detail-pane__close-btn')?.focus({ preventScroll: true });
      }
    } else {
      this.detailPanelTarget.removeAttribute('role');
      this.detailPanelTarget.removeAttribute('aria-modal');
      this.detailPanelTarget.removeAttribute('aria-label');
    }
    if (covered) {
      this.listPanelTarget.setAttribute('aria-hidden', 'true');
    } else {
      this.listPanelTarget.removeAttribute('aria-hidden');
    }
  }

  /** Save the current inspector title and notes before changing its owner. */
  private async flushDetailDraft(): Promise<boolean> {
    const taskId = this.detailDraftTaskId;
    if (!taskId || this.selectedTaskId !== taskId) return true;
    if (this.pendingDetailSave) {
      if (!await this.pendingDetailSave) return false;
    }
    while (this.selectedTaskId === taskId) {
      const titleNode = this.detailContentTarget.querySelector<HTMLElement>('.task-detail__title-editable');
      const bodyNode = this.detailContentTarget.querySelector<HTMLTextAreaElement>('.task-detail__body');
      if (!titleNode || !bodyNode) return true;
      const title = (titleNode.textContent ?? '').trim();
      const body = bodyNode.value;
      const changedTitle = title !== this.detailSavedTitle;
      const changedBody = body !== this.detailSavedBody;
      if (!title) {
        titleNode.setAttribute('aria-invalid', 'true');
        titleNode.focus();
        return false;
      }
      if (!changedTitle && !changedBody) return true;
      const input: { title?: string; body?: string } = {};
      if (changedTitle) input.title = title;
      if (changedBody) input.body = body;
      const promise = this.saveTaskChange(taskId, {
        ...(changedTitle ? { title } : {}), ...(changedBody ? { body } : {}),
      }, () => editTask(taskId, input), 'flushDetailDraft').then((result) => result !== undefined);
      this.pendingDetailSave = promise;
      const succeeded = await promise;
      if (this.pendingDetailSave === promise) this.pendingDetailSave = null;
      if (!succeeded) {
        bodyNode.setAttribute('aria-invalid', String(changedBody));
        titleNode.setAttribute('aria-invalid', String(Boolean(changedTitle)));
        return false;
      }
      this.detailSavedTitle = title;
      this.detailSavedBody = body;
      bodyNode.removeAttribute('aria-invalid');
      titleNode.removeAttribute('aria-invalid');
      void this.loadList(this.currentFilter, true);
    }
    return true;
  }

  // ── S7: bulk multi-select (Approach: "click, shift-click range, cmd/ctrl-
  // click toggle") ───────────────────────────────────────────────────────────

  /**
   * handleItemClick — the item body's click, routed here instead of straight
   * to `onNavigate` (Approach §2's plain-click flow) whenever the render
   * layer wires `onItemClick` (every call site in `renderList()` does).
   * Reads the raw click's modifier keys to pick one of the three multi-
   * select interactions:
   *   - shift-click  -> range-select from the last anchor to this item
   *   - ctrl/cmd-click -> toggle this item's membership in the selection
   *   - plain click  -> single-select (the exact pre-S7 behavior: clears any
   *     bulk selection, opens the ONE detail pane for this item)
   */
  private handleItemClick(taskId: string, event: MouseEvent): void {
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      const applySelection = () => {
        if (event.shiftKey) this.selectRange(taskId);
        else this.toggleSelection(taskId);
      };
      // A run of modifier clicks is one synchronous selection gesture when
      // no inspector draft exists. Awaiting an already-resolved flush for
      // every click let the next click supersede the previous selection.
      if (!this.detailDraftTaskId) {
        applySelection();
        return;
      }
      const transition = ++this.detailTransitionVersion;
      void (async () => {
        if (!await this.flushDetailDraft() || transition !== this.detailTransitionVersion) return;
        applySelection();
      })();
      return;
    }
    this.selectionAnchorId = taskId;
    void this.selectTask(taskId);
  }

  /**
   * toggleSelection — ctrl/cmd-click: add/remove `taskId` from the bulk
   * selection. Promotes an existing single selection (`selectedTaskId`) into
   * the bulk set on the FIRST toggle, so ctrl-clicking a second item after a
   * plain click extends from one selected item to two, matching ordinary
   * file-manager multi-select conventions. Normalizes back down to
   * single-select mode (or fully clears) when the set shrinks below 2 —
   * `renderList()` only ever renders the bulk panel at size >= 2 (AC-S7-01/02).
   */
  private toggleSelection(taskId: string): void {
    if (this.selectedTaskIds.size === 0 && this.selectedTaskId && this.selectedTaskId !== taskId) {
      this.selectedTaskIds.add(this.selectedTaskId);
    }
    if (this.selectedTaskIds.has(taskId)) {
      this.selectedTaskIds.delete(taskId);
    } else {
      this.selectedTaskIds.add(taskId);
    }
    this.selectionAnchorId = taskId;

    if (this.selectedTaskIds.size >= 2) {
      this.selectedTaskId = null;
      this.setDetailOpen(true);
      this.renderList();
    } else if (this.selectedTaskIds.size === 1) {
      const [onlyId] = this.selectedTaskIds;
      this.selectedTaskIds.clear();
      this.selectedTaskId = onlyId;
      this.setDetailOpen(false);
      this.renderList();
    } else {
      this.clearSelection();
    }
  }

  /**
   * selectRange — shift-click: select every item between the last anchor and
   * `taskId`, inclusive, in the currently rendered flat order
   * (`computeSelectionRange`, lib/tasks/bulk.ts pure helper). Falls back to a
   * plain single-select on `taskId` when there is no anchor to range from
   * (the pure helper's own fallback for an anchor outside the current set).
   */
  private selectRange(taskId: string): void {
    const anchor = this.selectionAnchorId ?? this.selectedTaskId;
    if (!anchor) {
      this.selectionAnchorId = taskId;
      this.selectedTaskIds.clear();
      void this.selectTask(taskId);
      return;
    }
    const order = this.currentTasks.map((t) => t.id);
    const range = computeSelectionRange(order, anchor, taskId);
    this.selectedTaskIds = new Set(range.length > 0 ? range : [taskId]);

    if (this.selectedTaskIds.size >= 2) {
      this.selectedTaskId = null;
      this.setDetailOpen(true);
      this.renderList();
    } else {
      const [onlyId] = this.selectedTaskIds;
      this.selectedTaskIds.clear();
      void this.selectTask(onlyId ?? taskId);
    }
  }

  /** clearSelection — abandon the bulk selection entirely and close the pane. */
  private clearSelection(): void {
    this.selectedTaskIds.clear();
    this.selectionAnchorId = null;
    this.closePane();
  }

  /**
   * updateBulkPanel — render the bulk panel for the current
   * `selectedTaskIds` (called from `renderList()` whenever size >= 2).
   * `statusOptions` is the INTERSECTION of `legalNextStatuses` across the
   * whole selection (AC-S7-02) — never a union, never re-derived by hand.
   */
  private updateBulkPanel(): void {
    const el = this.viewElements;
    const selected = this.currentTasks.filter((t) => this.selectedTaskIds.has(t.id));
    const workflowByList = new Map(this.currentLists.map((list) => [list.id, list.workflow_kind] as const));
    const statusOptions = intersectLegalNextStatuses(selected, workflowByList);
    const availableLists = this.currentLists.map((l) => ({ id: l.id, name: l.name }));

    const bulkCallbacks: BulkPanelCallbacks = {
      onSetStatus: (status) => {
        void this.runBulkStatusChange(status);
      },
      onMoveToList: (listId) => {
        void this.runBulkMoveToList(listId);
      },
      onDelete: () => {
        this.openBulkDeleteDialog();
      },
      onClearSelection: () => {
        this.clearSelection();
      },
    };

    this.destroyRepeatSelectFields();
    renderBulkPanel(el, selected.length, statusOptions, availableLists, bulkCallbacks);
    JinSelect.enhanceAll(el.detailContent);
  }

  /**
   * openBulkDeleteDialog — reuses the SAME `_deleteConfirmModal` the single-
   * task delete flow uses (Approach: "confirmations use JinModal/ConfirmDialog",
   * never `window.confirm`). `confirmDeleteTask()` branches on
   * `pendingBulkDeleteIds` vs. `pendingDeleteId` to run the right path.
   */
  private openBulkDeleteDialog(): void {
    if (!this._deleteConfirmModal) return;
    const ids = [...this.selectedTaskIds];
    if (ids.length === 0) return;
    this.pendingBulkDeleteIds = ids;
    this._deleteConfirmModal.updateMessage(
      `Delete ${ids.length} tasks? This cannot be undone.`,
    );
    this._deleteConfirmModal.open();
  }

  /**
   * runBulkStatusChange — AC-S7-02's status control fires this with a value
   * that is ALWAYS a member of the intersection (the select never renders
   * anything else) — never re-validated here, `updateBulkPanel` is the one
   * place that computes the offered set.
   *
   * S6 interaction (bulk-selecting a parent AND its child): `done`/
   * `cancelled` are the two statuses core cascades from a parent down to its
   * open children (Approach §6). If both a parent and one of its children
   * are in the selection AND the target is one of those two, the child is
   * excluded from its own bridge call (`partitionCascadingChildren`) — the
   * parent's call already cascades it, and a redundant explicit call would
   * either double-apply or (done -> done, cancelled -> cancelled not being
   * legal self-transitions) surface a false failure and corrupt the honest
   * "N of M" count. The excluded child is still counted as succeeded.
   */
  private async runBulkStatusChange(status: string): Promise<void> {
    const ids = [...this.selectedTaskIds];
    if (ids.length === 0) return;
    const tasksById = new Map(this.currentTasks.map((t) => [t.id, t]));
    const cascades = status === 'done' || status === 'cancelled';
    const { toApply, cascaded } = cascades
      ? partitionCascadingChildren(ids, tasksById)
      : { toApply: ids, cascaded: [] as string[] };

    const { succeeded, failed } = await runBulkOperation(toApply, (id) =>
      this.guarded(() => setTaskStatus(id, status), 'runBulkStatusChange'),
    );

    this.finishBulkOperation('updated', ids.length, succeeded.length + cascaded.length, failed);
  }

  /**
   * runBulkMoveToList — a parent's `list` change cascades to every child
   * (Approach §6: "a subtask lives with its parent"), so the same
   * cascade-skip applies here unconditionally (not gated on a target value,
   * unlike status — every move-to-list cascades).
   */
  private async runBulkMoveToList(listId: string, confirmedReset = false): Promise<void> {
    const ids = [...this.selectedTaskIds];
    if (ids.length === 0) return;
    const tasksById = new Map(this.currentTasks.map((t) => [t.id, t]));
    const target = this.currentLists.find((list) => list.id === listId);
    if (!target) return;
    if (!confirmedReset) {
      const moveSelect = this.detailContentTarget.querySelector<HTMLSelectElement>('.tasks-bulk-panel__list-select');
      if (moveSelect) JinSelect.enhance(moveSelect).setValue('');
    }
    const { toApply, cascaded } = partitionCascadingChildren(ids, tasksById);

    const resetCount = ids.filter((id) => tasksById.get(id)?.status === 'doing'
      && tasksById.get(id)?.list !== listId).length;
    if (target.workflow_kind === 'checklist' && resetCount > 0 && !confirmedReset) {
      this._moveConfirmModal?.destroy();
      this._moveConfirmModal = new ConfirmDialog({
        title: 'Move to List', ariaLabel: 'Confirm task move', confirmLabel: 'Move tasks',
        message: `${resetCount} In Progress ${resetCount === 1 ? 'task' : 'tasks'} will become unchecked in ${target.name}. Move ${ids.length} selected ${ids.length === 1 ? 'task' : 'tasks'}?`,
        onConfirm: () => { void this.runBulkMoveToList(listId, true); },
      });
      this._moveConfirmModal.open();
      return;
    }

    const { succeeded, failed } = await runBulkOperation(toApply, (id) =>
      this.guarded(() => {
        const task = tasksById.get(id)!;
        return moveTask(id, {
          listId,
          sectionId: null,
          boardColumnId: null,
          position: task.position || between(null, null),
          confirmDoingToChecklist: confirmedReset,
        });
      }, 'runBulkMoveToList'),
    );

    this.finishBulkOperation('moved', ids.length, succeeded.length + cascaded.length, failed);
  }

  /**
   * runBulkDelete — a parent's soft-delete cascades to every child
   * (AC-S6-09), so the cascade-skip applies unconditionally here too, exactly
   * as for move-to-list.
   */
  private async runBulkDelete(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const tasksById = new Map(this.currentTasks.map((t) => [t.id, t]));
    const { toApply, cascaded } = partitionCascadingChildren(ids, tasksById);

    const { succeeded, failed } = await runBulkOperation(toApply, (id) =>
      this.guarded(() => deleteTask(id), 'runBulkDelete'),
    );

    this.finishBulkOperation('deleted', ids.length, succeeded.length + cascaded.length, failed);
  }

  /**
   * finishBulkOperation — the ONE place a bulk batch settles (Approach §8's
   * deliberate exception to "mutate() dispatches once per call"): the N
   * calls above all went through `guarded()` only (never `mutate()`, which
   * would fire N `jin:tasks-changed` events), so nothing has dispatched yet.
   *
   * AC-S7-08: dispatch `jin:tasks-changed` exactly ONCE here, unconditionally
   * — never zero (stale sidebar counts, S5's whole complaint) and never N
   * (thrash) — regardless of how many of the N calls succeeded, INCLUDING a
   * partial failure.
   *
   * AC-S7-03/05/06: report the honest count through `app:error` — "`N` of
   * `M`" — whenever at least one attempted call failed; never silently
   * succeed and never silently abort (the batch always finishes attempting
   * every remaining id regardless — see `runBulkOperation`).
   */
  private finishBulkOperation(
    verb: string,
    total: number,
    succeededCount: number,
    failedIds: string[],
  ): void {
    this.notifyTasksChanged();

    if (failedIds.length > 0) {
      this.dispatch('error', {
        detail: toSyntheticErrorDto(
          new Error(`${succeededCount} of ${total} tasks ${verb}`),
          'bulkOperation',
        ),
        prefix: 'app',
        bubbles: true,
      });
    }

    this.clearSelection();
    void this.loadList(this.currentFilter);
  }

  // ── S7: keyboard flow ─────────────────────────────────────────────────────

  /**
   * isTypingTarget — true when `target` is a native editing/choice control or
   * an editable region. Global task navigation must not consume keystrokes
   * that belong to an open select or a user's text caret.
   */
  private isTypingTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    return el.tagName === 'INPUT'
      || el.tagName === 'TEXTAREA'
      || el.tagName === 'SELECT'
      || el.isContentEditable;
  }

  /**
   * moveSelection — ArrowUp/ArrowDown (AC-S7-04): move the single-select
   * cursor to the next/previous item in the currently rendered flat order.
   * Deliberately does NOT fetch/open the pane (closes it if one was already
   * open, to avoid showing stale data for the newly-highlighted item) —
   * Enter is what commits to opening it (AC-S7-05). Always collapses any
   * active bulk selection first (arrow-nav is a single-item concern).
   */
  private moveSelection(delta: number): void {
    // Collapsed section rows remain in currentTasks (so expanding is lossless)
    // but not in a named list's keyboard order. Traverse DOM once so this is
    // linear and follows the actual rendered section/sort order; smart and
    // board views keep their established currentTasks navigation semantics.
    const visibleTasks = this.listTarget.dataset.tasksListPresentation === 'list'
      ? (() => {
          const tasksById = new Map(this.currentTasks.map((task) => [task.id, task]));
          return Array.from(this.listTarget.querySelectorAll<HTMLElement>('.task-item[data-task-id]'))
            .filter((item) => !item.closest('.hidden'))
            .map((item) => tasksById.get(item.dataset.taskId ?? ''))
            .filter((task): task is TaskDto => Boolean(task));
        })()
      : this.currentTasks;
    if (visibleTasks.length === 0) return;
    const currentIndex = this.selectedTaskId
      ? visibleTasks.findIndex((t) => t.id === this.selectedTaskId)
      : -1;
    const nextIndex =
      currentIndex === -1
        ? delta > 0
          ? 0
          : visibleTasks.length - 1
        : Math.max(0, Math.min(visibleTasks.length - 1, currentIndex + delta));
    const nextTask = visibleTasks[nextIndex];
    if (!nextTask) return;

    this.selectedTaskIds.clear();
    this.selectedTaskId = nextTask.id;
    this.selectionAnchorId = nextTask.id;
    this.setDetailOpen(false);
    this.destroyRepeatSelectFields();
    this.viewElements.detailContent.innerHTML = '';
    this.renderList();
    this.focusItemElement(nextTask.id);
  }

  private async moveSelectionGuarded(delta: number): Promise<void> {
    const transition = ++this.detailTransitionVersion;
    if (!await this.flushDetailDraft() || transition !== this.detailTransitionVersion) return;
    this.moveSelection(delta);
  }

  /** focusItemElement — real DOM focus (roving tabindex), not a CSS-only highlight. */
  private focusItemElement(taskId: string): void {
    const body = this.listTarget.querySelector<HTMLElement>(
      `[data-task-id="${taskId}"] .task-item__body`,
    );
    body?.focus();
  }

  /** focusQuickAdd — `n` shortcut (AC-S7-07): focus the always-visible add-task input. */
  private focusQuickAdd(): void {
    const input = this.quickAddInput();
    input?.focus();
  }

  private quickAddInput(): HTMLInputElement | null {
    const workflow = this.activeWorkflow;
    if (workflow?.workflow_kind === 'board') {
      const columns = [...workflow.columns].sort((a, b) => compareRank(a.position, b.position) || a.id.localeCompare(b.id));
      const initialId = workflow.initial_column_id
        ?? columns.find((column) => column.type === 'queue')?.id
        ?? columns.find((column) => column.type === 'none')?.id;
      const initial = Array.from(this.listTarget.querySelectorAll<HTMLElement>('.tasks-board__column[data-board-column-id]'))
        .find((column) => column.dataset.boardColumnId === initialId);
      return initial?.querySelector<HTMLInputElement>('.task-add-input') ?? null;
    }
    const inputs = Array.from(this.listTarget.querySelectorAll<HTMLInputElement>('.task-add-input'));
    const visible = inputs.find((input) => !input.closest('.hidden'));
    if (visible) return visible;
    // In a fully folded named list, New task remains useful: open the first
    // section rather than focusing an inert, hidden composer.
    const folded = inputs[0]?.closest<HTMLElement>('.tasks-section-group');
    folded?.querySelector<HTMLButtonElement>('.tasks-section-group__toggle')?.click();
    return folded?.querySelector<HTMLInputElement>('.task-add-input') ?? inputs[0] ?? null;
  }

  /** selectTaskAndFocusTitle — Enter (AC-S7-05): open the pane, then focus its title. */
  private async selectTaskAndFocusTitle(taskId: string): Promise<void> {
    await this.selectTask(taskId);
    const titleEl = this.viewElements.detailContent.querySelector<HTMLElement>(
      '.browse-detail__title',
    );
    titleEl?.focus();
  }

  /**
   * fetchTaskForPane — the ONE fetch path the pane ever hydrates from
   * (AC-S3-05): always `getTaskById`, never the `list_tasks` projection
   * (whose `body` is always `""`). Handles the not-found (code 3) case with
   * the dedicated inline state; any other rejection surfaces via app:error
   * (AC-X-05) rather than being silently swallowed.
   */
  private async fetchTaskForPane(taskId: string): Promise<TaskDto | undefined> {
    const el = this.viewElements;
    el.detailLoadingState.classList.remove('hidden');
    el.detailNotFoundState.classList.add('hidden');
    try {
      const task = await getTaskById(taskId);
      el.detailLoadingState.classList.add('hidden');
      return task;
    } catch (err: unknown) {
      el.detailLoadingState.classList.add('hidden');
      if (isJinErrorDto(err) && err.code === 3) {
        el.detailNotFoundState.classList.remove('hidden');
      } else {
        const dto = isJinErrorDto(err) ? err : toSyntheticErrorDto(err, 'fetchTaskForPane');
        this.dispatch('error', { detail: dto, prefix: 'app', bubbles: true });
      }
      return undefined;
    }
  }

  /**
   * hydratePaneFromTask — populate the field-selector data (lists/sections/
   * tags) and render the pane for an already-fetched task. Every field save
   * goes through mutate() (Approach §8 / AC-X-05 / AC-X-08); title/status/
   * list additionally refresh the pane itself since its own field set
   * depends on the changed value (legal next-statuses, available sections).
   * Every save also reloads the list so the affected row stays in sync,
   * beside the pane, in place (S3 action plan item 7).
   */
  private async hydratePaneFromTask(task: TaskDto): Promise<void> {
    const hydrationVersion = ++this.detailHydrationVersion;
    const el = this.viewElements;
    el.detailNotFoundState.classList.add('hidden');

    let availableLists: Array<{ id: string; name: string }> = [];
    let availableSections: SectionDto[] = [];
    let allTagSlugs: string[] = [];
    // S8 (AC-S8-02): slug -> color, for the tag color picker's preselect and
    // the chip's own color dot.
    let tagColors: Record<string, string> = {};
    let tagNames: Record<string, string> = {};
    let owningList: ListDto | undefined;

    const childrenAtRead = [...this.inspectorChildren.values()].filter((child) => child.task.parent === task.id);
    const [lists, tags, listTaskDtos] = await Promise.all([
      this.guarded(() => listLists(), 'hydratePane:listLists'),
      this.guarded(() => listTags(), 'hydratePane:listTags'),
      task.parent ? Promise.resolve(undefined)
        : this.guarded(() => listTasks({ list: task.list }), 'hydratePane:listTasksForSubtasks'),
    ]);
    if (lists !== undefined) {
      availableLists = lists.map((l) => ({ id: l.id, name: l.name }));
      const activeList = lists.find((l) => l.id === task.list);
      if (activeList) { availableSections = activeList.sections; owningList = activeList; }
    }
    if (tags !== undefined) {
      allTagSlugs = tags.map((t) => t.slug);
      tagColors = Object.fromEntries(tags.map((t) => [t.slug, t.color]));
      tagNames = Object.fromEntries(tags.map((t) => [t.slug, t.name]));
    }

    // S6: subtasks — fetched fresh (independent of the active filter bar, so
    // a status/priority/tag filter can never hide a child from its parent's
    // Subtasks section) and scoped to the parent's OWN list (children always
    // share their parent's list — Approach §6 cascade).
    let subtasks: TaskDto[] = [];
    if (!task.parent) {
      if (listTaskDtos !== undefined) {
        subtasks = listTaskDtos.filter((t) => t.parent === task.id);
      }
    }

    if (hydrationVersion !== this.detailHydrationVersion || this.selectedTaskId !== task.id) return;

    const recurrenceOwner = task.recurrence_instance && task.recurrence_instance.owner_task_id !== task.id
      ? await this.guarded(() => getTaskById(task.recurrence_instance!.owner_task_id), 'hydratePane:recurrenceOwner')
      : task;
    if (hydrationVersion !== this.detailHydrationVersion || this.selectedTaskId !== task.id) return;

    // A child may settle while this hydration's reads are in flight. Keep
    // references only for this read so a stale projection cannot drop it.
    if (!task.parent) {
      const children = new Set([...childrenAtRead, ...this.inspectorChildren.values()]);
      for (const child of children) {
        if (child.task.parent === task.id && child.state !== 'failed'
          && !subtasks.some((item) => item.id === child.task.id)) subtasks.push(child.task);
      }
    }

    const authority = repeatAuthority(task, recurrenceOwner ?? task);
    let repeatMount: Element | null = null;
    const detailCbs: TaskDetailCallbacks = {
      owningList,
      recurrenceOwner: recurrenceOwner ?? null,
      recurrenceDraft: this.repeatDrafts.get(task.id)?.value,
      recurrencePending: this.repeatPending.has(task.id),
      recurrenceConflict: this.repeatDrafts.has(task.id) && this.repeatDrafts.get(task.id)!.authority !== authority,
      onResetRecurrenceDraft: () => {
        if (!repeatMount?.isConnected) return;
        this.repeatDrafts.delete(task.id);
        void this.refreshPane(task.id).then(() => {
          if (this.selectedTaskId === task.id) this.viewElements.detailContent.querySelector<HTMLButtonElement>('.task-detail__repeat-edit')?.focus();
        });
      },
      onRecurrenceDraftChange: (value) => {
        // Detached calendar callbacks must not overwrite a newer mounted editor.
        if (this.selectedTaskId !== task.id || !repeatMount?.isConnected) return;
        this.repeatDrafts.set(task.id, { value, version: ++this.repeatDraftVersion, authority: this.repeatDrafts.get(task.id)?.authority ?? authority });
      },
      onSaveColumn: async (taskId, columnId) => {
        const target = owningList;
        if (!target || target.workflow_kind !== 'board') return;
        const result = await this.saveTaskChange(taskId, this.boardPlacementPatch(task, columnId, target), () => moveTask(taskId, {
          listId: target.id,
          sectionId: task.section_id ?? null,
          boardColumnId: columnId,
          position: task.position || between(null, null),
        }), 'onSaveColumn');
        if (result === undefined) return;
        void this.loadList(this.currentFilter);
        void this.refreshPane(taskId);
      },
      onSaveTitle: async (taskId, title) => {
        if (taskId === this.selectedTaskId && title !== undefined) await this.flushDetailDraft();
      },
      onSaveBody: async (taskId, body) => {
        if (taskId === this.selectedTaskId && body !== undefined) await this.flushDetailDraft();
      },
      onSaveStatus: async (taskId, status) => {
        const result = await this.saveTaskChange(taskId, { status }, () => setTaskStatus(taskId, status), 'onSaveStatus');
        if (result === undefined) return;
        void this.loadList(this.currentFilter);
        void this.refreshPane(taskId);
      },
      onSavePriority: async (taskId, priority) => {
        const result = await this.saveTaskChange(taskId, { priority }, () => editTask(taskId, { priority }), 'onSavePriority');
        if (result === undefined) return;
        void this.loadList(this.currentFilter);
      },
      onPickDue: (currentDue, onSelected) => {
        this.openCalendarForDetail(currentDue, (dueString) => {
          void (async () => {
            onSelected(dueString);
            const result = await this.saveDue(task.id, dueString || null);
            if (result === undefined) return;
            void this.loadList(this.currentFilter);
          })();
        });
      },
      onPickRecurrenceUntil: (currentUntil, onSelected) => {
        this.openCalendarForRecurrenceUntil(currentUntil, (until) => {
          if (this.selectedTaskId !== task.id) return;
          const current = this.repeatDrafts.get(task.id);
          const value = current?.value ?? savedRepeatDraft(task, recurrenceOwner ?? task);
          if (value.until !== (currentUntil ?? '')) return;
          this.repeatDrafts.set(task.id, { value: { ...value, until: until ?? '' },
            version: ++this.repeatDraftVersion, authority: current?.authority ?? authority });
          if (repeatMount?.isConnected) onSelected(until);
          else void this.refreshPane(task.id);
        });
      },
      onClearDue: async (taskId) => {
        this.detailContentTarget.querySelector<HTMLButtonElement>('.task-detail__due-btn')?.focus();
        const result = await this.saveDue(taskId, null);
        if (result === undefined) return;
        void this.loadList(this.currentFilter);
      },
      onSaveRecurrence: async (taskId, recurrence, upcomingCount) => {
        return this.persistRepeat(taskId, recurrence, upcomingCount);
      },
      onSetDueAndSaveRecurrence: async (taskId, recurrence, upcomingCount) => new Promise<boolean>((resolve) => {
        const version = this.repeatDrafts.get(taskId)?.version;
        this.repeatPending.add(taskId);
        const cancel = () => {
          this.repeatPending.delete(taskId);
          if (this.selectedTaskId === taskId) void this.refreshPane(taskId);
          resolve(false);
        };
        this.openCalendarForDetail(null, (dueString) => {
          if (!dueString) { cancel(); return; }
          void this.persistRepeat(taskId, { ...recurrence, anchor_due: dueString }, upcomingCount, dueString, version).then(resolve);
        }, cancel);
      }),
      onSaveList: async (taskId, listId) => {
        if (listId === task.list) return;
        const target = this.currentLists.find((list) => list.id === listId);
        const listSelect = this.detailContentTarget.querySelector<HTMLSelectElement>('.task-detail__list-select');
        // Keep the current identity visible until the atomic move succeeds.
        if (listSelect) JinSelect.enhance(listSelect).setValue(task.list);
        if (!target) return;
        const perform = async (confirmedReset: boolean) => {
          const result = await this.saveTaskChange(taskId, { list: listId, section_id: null, board_column_id: null }, () => moveTask(taskId, {
            listId,
            sectionId: null,
            boardColumnId: null,
            position: task.position || between(null, null),
            confirmDoingToChecklist: confirmedReset,
          }), 'onSaveList');
          if (result === undefined) return;
          void this.loadList(this.currentFilter);
          void this.refreshPane(taskId);
        };
        if (target.workflow_kind === 'checklist' && task.status === 'doing') {
          this._moveConfirmModal?.destroy();
          this._moveConfirmModal = new ConfirmDialog({
            title: 'Move to List', ariaLabel: 'Confirm task move', confirmLabel: 'Move task',
            message: `“${task.title}” is In Progress. Moving it to ${target.name} will make it unchecked.`,
            onConfirm: () => { void perform(true); },
          });
          this._moveConfirmModal.open();
          return;
        }
        await perform(false);
      },
      onSaveSection: async (taskId, sectionId) => {
        const result = await this.saveTaskChange(taskId, { section_id: sectionId }, () => editTask(taskId,
          sectionId ? { section_id: sectionId } : { clear_section: true }), 'onSaveSection');
        if (result === undefined) return;
        void this.loadList(this.currentFilter);
      },
      onSaveTags: async (taskId, tags) => {
        const result = await this.saveTaskChange(taskId, { tags }, () => editTask(taskId, { tags }), 'onSaveTags');
        if (result === undefined) return;
        void this.loadList(this.currentFilter);
      },
      // S8 (AC-S8-02): tag color picker.
      tagColors,
      tagNames,
      onPickTagColor: (slug, currentColor) => {
        this.openTagColorPicker(slug, currentColor);
      },
      availableLists,
      availableSections,
      allTagSlugs,
      // ── S6: Subtasks section ────────────────────────────────────────────
      subtasks,
      onAddSubtask: async (parentId, title) => {
          const update = (detail: object) => {
            if (this.selectedTaskId === parentId) this.detailContentTarget.querySelector('.task-detail__subtasks')
              ?.dispatchEvent(new CustomEvent('jin:subtask-update', { detail }));
          };
          const pendingId = `pending-child-${++this.nextPendingTask}`;
          const now = new Date().toISOString();
          const pending: TaskDto = { id: pendingId, title, parent: parentId, list: task.list, status: 'todo',
            priority: 'none', due: null, completed_at: null, deleted_at: null, created: now, updated: now, backlinks: [] };
          const child = { task: pending, state: 'pending' as 'pending' | 'saved' | 'failed' };
          this.inspectorChildren.set(pendingId, child);
          update({ task: pending });
          const result = await this.mutate(
            () => createTask({ title, list: task.list, parent: parentId }),
            'onAddSubtask',
          );
          if (result === undefined) {
            child.state = 'failed';
            this.inspectorChildren.delete(pendingId);
            update({ id: pendingId, remove: true });
            if (this.selectedTaskId === parentId) this.detailContentTarget.querySelector('.task-detail__subtasks')
              ?.dispatchEvent(new CustomEvent('jin:subtask-draft', { detail: title }));
            return false;
          }
          child.task = result;
          child.state = 'saved';
          this.inspectorChildren.delete(pendingId);
          update({ task: result, replaceId: pendingId });
          void this.loadList(this.currentFilter);
          return true;
      },
      onToggleSubtaskStatus: (subtaskId, currentStatus) => {
        const update = (status: string) => this.detailContentTarget.querySelector('.task-detail__subtasks')
          ?.dispatchEvent(new CustomEvent('jin:subtask-update', { detail: { id: subtaskId, status } }));
        update(currentStatus === 'done' ? 'todo' : 'done');
        void (async () => {
          if (!await this.handleStatusToggle(subtaskId, currentStatus)) update(currentStatus);
        })();
      },
      onDeleteSubtask: (subtaskId, subtaskTitle) => {
        this.openDeleteDialog(subtaskId, subtaskTitle);
      },
      onSelectSubtask: (subtaskId) => {
        void this.selectTask(subtaskId);
      },
    };

    if (this.detailDraftTaskId === task.id) {
      const liveTitle = this.detailContentTarget.querySelector<HTMLElement>('.task-detail__title-editable')?.textContent;
      const liveBody = this.detailContentTarget.querySelector<HTMLTextAreaElement>('.task-detail__body')?.value;
      // A blur-save may finish while list/tag/subtask hydration is pending.
      // The mounted editor still owns both fields even when its text now
      // equals the updated saved baseline; stale fetched content cannot roll
      // that successful edit back into the DOM.
      if (liveTitle !== undefined && liveTitle !== null) task = { ...task, title: liveTitle };
      if (liveBody !== undefined) task = { ...task, body: liveBody };
    } else {
      this.detailDraftTaskId = task.id;
      this.detailSavedTitle = task.title;
      this.detailSavedBody = task.body ?? '';
    }
    this.destroyRepeatSelectFields();
    renderTaskPane(
      el,
      this.viewTemplates,
      task,
      (kind, targetId) => { this.navigateTo(kind, targetId); },
      (taskId) => { this.openPromoteDialog(taskId); },
      (taskId, reminders) => { void this.handleSaveReminders(taskId, reminders); },
      detailCbs,
      () => { this.closePane(); },
      (taskId, taskTitle) => { this.openDeleteDialog(taskId, taskTitle); },
    );

    repeatMount = el.detailContent.firstElementChild;
    this.repeatSelectFields = Array.from(el.detailContent.querySelectorAll<HTMLSelectElement>('.task-detail__repeat-select'))
      .map(select => {
        const field = JinSelectField.enhance(select);
        const popupId = select.parentElement?.querySelector('[aria-controls]')?.getAttribute('aria-controls');
        if (popupId) document.getElementById(popupId)?.classList.add('task-detail__repeat-popup');
        return field;
      });
    JinSelect.enhanceAll(el.detailContent);
    initIcons();
    this.updateDetailOverlayAccessibility();
  }

  private destroyRepeatSelectFields(): void {
    this.repeatSelectFields.forEach(field => field.destroy());
    this.repeatSelectFields = [];
  }

  private async persistRepeat(
    taskId: string, recurrence: TaskDto['recurrence'] | null | undefined, upcomingCount?: number,
    due?: string, draftVersion = this.repeatDrafts.get(taskId)?.version,
  ): Promise<boolean> {
    this.repeatPending.add(taskId);
    const authority = this.repeatDrafts.get(taskId)?.authority;
    const parts = authority?.split(':');
    const expected = parts?.[0] ? { series_id: parts[0], revision: Number(parts[1]), enabled: parts[2] === 'true' } : undefined;
    const input = recurrence === null
      ? { clear_recurrence: true, recurrence_scope: 'this_and_following' as const }
      : { ...(recurrence ? { recurrence } : {}), ...(due ? { due } : {}),
        recurrence_upcoming_count: upcomingCount, recurrence_expected: expected, recurrence_scope: 'this_and_following' as const };
    const result = await this.mutate(() => editTask(taskId, input), 'onSaveRecurrence');
    this.repeatPending.delete(taskId);
    if (result !== undefined) {
      const draft = this.repeatDrafts.get(taskId);
      if (draft?.version === draftVersion) this.repeatDrafts.delete(taskId);
      else if (draft) draft.authority = repeatAuthority(result);
    }
    if (result !== undefined) void this.loadList(this.currentFilter);
    if (this.selectedTaskId === taskId) {
      const active = document.activeElement;
      const calendar = document.getElementById('jin-due-date-dialog') as HTMLDialogElement | null;
      // Chromium can retain the closed dialog's confirm button as the active
      // element until its close task runs. It still belongs to this commit.
      const calendarCommitFocus = Boolean(due && calendar && !calendar.open && calendar.contains(active));
      // Disabled Save controls and closed native dialogs can both drop focus
      // to body. Restore this Repeat action only when no other field owns it.
      const canRestoreFocus = active === document.body || active === document.documentElement
        || calendarCommitFocus || (this.viewElements.detailContent.querySelector('.task-detail__repeat-editor')?.contains(active) ?? false);
      await this.refreshPane(taskId);
      if (result !== undefined && canRestoreFocus && !this.repeatDrafts.has(taskId) && this.selectedTaskId === taskId) {
        this.viewElements.detailContent.querySelector<HTMLButtonElement>('.task-detail__repeat-edit')?.focus();
      }
    }
    return result !== undefined;
  }

  // ── P1 S1.1 — Status toggle (complete/reopen) ─────────────────────────────

  private async handleStatusToggle(taskId: string, currentStatus: string, reload = true): Promise<boolean> {
    // legal transitions per task.rs:39-51
    const nextStatus = currentStatus === 'done' || currentStatus === 'cancelled' ? 'todo' : 'done';
    if (this.pendingStatusVersions.has(taskId)) return false;

    const version = ++this.statusMutationVersion;
    this.pendingStatusVersions.set(taskId, version);
    const result = await this.saveTaskChange(taskId, {
      status: nextStatus, completed_at: nextStatus === 'done' ? new Date().toISOString() : null,
    }, () => setTaskStatus(taskId, nextStatus), 'handleStatusToggle');
    if (this.pendingStatusVersions.get(taskId) !== version) return result !== undefined;
    this.pendingStatusVersions.delete(taskId);

    if (result === undefined) { this.renderList(); return false; }

    // Reconcile without replacing the visible list with the global loader.
    if (reload) void this.loadList(this.currentFilter, true);
    return true;
  }

  private async handleBoardSubtaskStatus(parentId: string, childId: string, currentStatus: string): Promise<void> {
    const child = this.boardFamilyTasks?.find((task) => task.id === childId && task.parent === parentId);
    if (!child) return;
    this.boardSubtaskExpansion.set(parentId, true);
    this.boardSubtaskFocus = { childId, kind: 'toggle' };
    if (!await this.handleStatusToggle(childId, currentStatus, false)) {
      this.boardSubtaskFocus = null;
      return;
    }
    await this.loadList(this.currentFilter, true);
    this.restoreBoardSubtaskFocus();
  }

  private async addBoardSubtask(parentId: string, title: string): Promise<boolean> {
    const parent = this.boardFamilyTasks?.find((task) => task.id === parentId && task.parent === null);
    if (!parent || !title.trim()) return false;
    const result = await this.mutate(
      () => createTask({ title: title.trim(), list: parent.list, parent: parentId }),
      'addBoardSubtask',
    );
    if (result === undefined) return false;
    this.boardSubtaskExpansion.set(parentId, true);
    this.openBoardSubtaskComposers.add(parentId);
    this.boardSubtaskDrafts.delete(parentId);
    await this.loadList(this.currentFilter, true);
    this.viewElements.list.querySelector<HTMLInputElement>(`[data-board-subtask-add-input="${CSS.escape(parentId)}"]`)?.focus();
    return true;
  }

  private async moveBoardSubtask(parentId: string, childId: string, columnId: string): Promise<boolean> {
    const list = this.activeWorkflow;
    const family = this.boardFamilyTasks;
    const child = family?.find((task) => task.id === childId && task.parent === parentId);
    if (!list || list.workflow_kind !== 'board' || !family || !child) return false;
    const targetColumn = list.columns.find((column) => column.id === columnId);
    if (!targetColumn) return false;
    const alreadyCompatible = targetColumn.type === 'queue'
      ? child.status === 'todo'
      : targetColumn.type === 'done'
        ? child.status === 'done'
        : targetColumn.type === 'none'
          ? child.status === 'todo' || child.status === 'doing'
          : child.status === 'doing';
    // Selecting a mismatched current column is an intentional repair: core
    // normalizes its status to the stage's workflow meaning.
    if (child.board_column_id === columnId && alreadyCompatible) return true;
    const last = family
      .filter((task) => task.id !== childId && task.board_column_id === columnId)
      .sort((a, b) => compareRank(a.position ?? '', b.position ?? '') || a.id.localeCompare(b.id))
      .at(-1);
    this.boardSubtaskExpansion.set(parentId, true);
    this.boardSubtaskFocus = { childId, kind: 'move' };
    const result = await this.mutate(() => moveTask(childId, {
      listId: list.id,
      sectionId: child.section_id ?? null,
      boardColumnId: columnId,
      position: between(last?.position ?? null, null),
    }), 'moveBoardSubtask');
    if (result === undefined) {
      this.boardSubtaskFocus = null;
      return false;
    }
    await this.loadList(this.currentFilter, true);
    this.restoreBoardSubtaskFocus();
    return true;
  }

  private restoreBoardSubtaskFocus(): void {
    const target = this.boardSubtaskFocus;
    this.boardSubtaskFocus = null;
    if (!target) return;
    this.viewElements.list.querySelector<HTMLElement>(
      `[data-board-subtask-${target.kind}="${CSS.escape(target.childId)}"]`,
    )?.focus();
  }

  // ── S4: board Kanban-by-status — Reopen action + cross-column drop ───────

  /**
   * AC-S4-06: a `done` board card's explicit Reopen action — the FSM's one
   * legal way back (`done -> todo`). Goes through mutate() like every other
   * task-mutating call (Approach §8 / AC-X-08) — the board drag inherits
   * the same `jin:tasks-changed` dispatch; this does not add a second one.
   */
  private async handleReopen(taskId: string): Promise<void> {
    const result = await this.saveTaskChange(taskId, { status: 'todo', completed_at: null }, () => setTaskStatus(taskId, 'todo'), 'handleReopen');
    if (result === undefined) return;
    void this.loadList(this.currentFilter, true);
  }

  /**
   * handleStatusDrop — AC-S4-03: a cross-column drop on the board IS a
   * status transition. The column that accepted the drop (render.ts) has
   * already refused the interaction entirely for any status that is not a
   * legal successor of the dragged task (AC-S4-04/05 — the illegal column
   * never calls `preventDefault()` on `dragover`, so `drop` never fires
   * there at all), so `targetStatus` here is always legal.
   */
  private async handleStatusDrop(taskId: string, targetStatus: string): Promise<void> {
    const result = await this.saveTaskChange(taskId, {
      status: targetStatus, completed_at: targetStatus === 'done' ? new Date().toISOString() : null,
    }, () => setTaskStatus(taskId, targetStatus), 'handleStatusDrop');
    if (result === undefined) return;
    void this.loadList(this.currentFilter, true);
  }

  private async handleColumnDrop(taskId: string, columnId: string): Promise<void> {
    const list = this.activeWorkflow;
    if (!list || list.workflow_kind !== 'board') return;
    const task = this.currentTasks.find((item) => item.id === taskId);
    if (!task) return;
    const peers = this.currentTasks.filter((item) => item.board_column_id === columnId && item.id !== taskId);
    const last = peers.sort((a, b) => compareRank(a.position ?? '', b.position ?? '') || a.id.localeCompare(b.id)).at(-1);
    const position = between(last?.position ?? null, null);
    this.boardMoveCueTaskId = taskId;
    const result = await this.saveTaskChange(taskId, { ...this.boardPlacementPatch(task, columnId, list), position }, () => moveTask(taskId, {
      listId: list.id,
      sectionId: task.section_id ?? null,
      boardColumnId: columnId,
      position,
    }), 'handleColumnDrop');
    if (result !== undefined) {
      void this.loadList(this.currentFilter, true);
    }
  }

  focusNewTask(): void {
    this.quickAddInput()?.focus();
  }

  openNewContainer(): void {
    window.dispatchEvent(new CustomEvent('jin:open-task-container'));
  }

  async manageColumns(editColumnId?: string): Promise<void> {
    const list = this.activeWorkflow;
    if (!list || list.workflow_kind !== 'board') return;
    const members = await this.guarded(() => listTasks({ list: list.id }), 'manageColumns:listTasks');
    if (members === undefined) return;

    this._columnsManagerDestroy?.();
    this._columnsManagerDestroy = null;
    this._columnsModal?.destroy();
    const modal = new JinModal({ title: `${list.name} columns`, ariaLabel: 'Manage board columns' });
    this._columnsModal = modal;
    const manager = createBoardColumnsManager({
      list,
      members,
      editColumnId,
      onUpdated: async (updated) => {
        this.currentLists = this.currentLists.map((item) => item.id === updated.id ? updated : item);
        await this.loadList(this.currentFilter, true);
      },
    });
    this._columnsManagerDestroy = manager.destroy;
    modal.setBody(manager.element);
    const disposeManager = () => manager.destroy();
    manager.element.closest('dialog')?.addEventListener('close', disposeManager, { once: true });

    const footer = document.createElement('button');
    footer.type = 'button';
    footer.textContent = 'Done';
    footer.className = 'jin-control jin-control--primary';
    footer.addEventListener('click', () => modal.close());
    modal.setFooter(footer);
    modal.open();
    manager.focusInitial();
  }

  // ── P1 S1.3 — Delete task (S2: now uses ConfirmDialog) ───────────────────

  private openDeleteDialog(taskId: string, taskTitle: string): void {
    // S2: No more hasDeleteTaskDialogTarget guard — the ConfirmDialog is a
    // direct JS reference (composition), independent of Stimulus subtree scoping.
    if (!this._deleteConfirmModal) return;
    this.pendingDeleteId = taskId;
    this._deleteConfirmModal.updateMessage(
      `Delete "${taskTitle}"? This cannot be undone.`,
    );
    this._deleteConfirmModal.open();
  }

  /** Legacy close action — delegates to the ConfirmDialog (which self-closes). */
  closeDeleteTask(): void {
    this._deleteConfirmModal?.close();
    this.pendingDeleteId = null;
    this.pendingBulkDeleteIds = null;
  }

  async confirmDeleteTask(): Promise<void> {
    // Called by ConfirmDialog.onConfirm — the SAME modal instance the
    // single-task delete flow uses (openBulkDeleteDialog reuses it rather
    // than opening a second confirm surface). S7: a pending BULK delete
    // takes priority — openBulkDeleteDialog/openDeleteDialog never set both.
    if (this.pendingBulkDeleteIds) {
      const ids = this.pendingBulkDeleteIds;
      this.pendingBulkDeleteIds = null;
      await this.runBulkDelete(ids);
      return;
    }

    // Called by ConfirmDialog.onConfirm. The dialog self-closes after this returns.
    if (!this.pendingDeleteId) return;
    const id = this.pendingDeleteId;
    this.pendingDeleteId = null;

    const result = await this.mutate(() => deleteTask(id), 'confirmDeleteTask');
    if (result === undefined) return;
    this.repeatDrafts.delete(id);
    // S3 (AC-S3-07): deleting the task currently open in the pane closes it —
    // there is nothing left to show.
    if (this.selectedTaskId === id) {
      this.selectedTaskId = null;
      this.setDetailOpen(false);
      this.destroyRepeatSelectFields();
    this.viewElements.detailContent.innerHTML = '';
    } else if (this.selectedTaskId && this.detailContentTarget.querySelector(`.task-detail__subtask-row[data-task-id="${CSS.escape(id)}"]`)) {
      // S6: the deleted task may have been a subtask of the currently open
      // pane — refresh it so the Subtasks section drops the deleted row.
      this.detailContentTarget.querySelector('.task-detail__subtasks')?.dispatchEvent(
        new CustomEvent('jin:subtask-update', { detail: { id, remove: true } }));
    }
    void this.loadList(this.currentFilter);
  }

  // ── P1 S1.4 — Create-in-place ────────────────────────────────────────────
  // Note: the static addTaskInput target is removed; creation is handled by the
  // dynamic buildAddTaskRow (onCreateTask callback) rendered per list/section.

  private async handleCreateTask(title: string, due?: string, columnId?: string): Promise<void> {
    const listId = this.currentListId;
    // S6: pass currentListId so tasks created in-list land in the correct list.
    // currentListId holds the list id (never a display name — it comes from the
    // id-valued list filter / selection). null → undefined so the backend defaults.
    const result = await this.createVisibleTask(
      { title, due, list: this.currentListId ?? undefined, board_column_id: columnId },
      'handleCreateTask',
    );
    if (result === undefined) {
      if (this.currentListId === listId) {
        const input = Array.from(this.viewElements.list.querySelectorAll<HTMLInputElement>('.task-add-input'))
          .find((candidate) => candidate.closest<HTMLElement>('[data-board-column-id]')?.dataset.boardColumnId === columnId);
        if (input && !input.value) {
          input.dispatchEvent(new CustomEvent('jin:restore-task-draft', { detail: { title, due } }));
        }
      }
      return;
    }
    void this.loadList(this.currentFilter);
  }

  private sectionDraftKeyForList(listId: string | null, sectionId: string | null): string {
    return `${listId ?? ''}:${sectionId ?? '__unsectioned__'}`;
  }

  private sectionCreateKey(section: string, draft: TaskAddDraft): string {
    return JSON.stringify([section, draft.title.trim(), draft.due ?? null]);
  }

  private async handleCreateTaskInSection(
    sectionId: string | null,
    title: string,
    due?: string,
    submittedDraft: TaskAddDraft = { title, due },
  ): Promise<boolean> {
    const listId = this.currentListId;
    if (!listId) return false;
    const sectionKey = sectionId ?? '__unsectioned__';
    const draftKey = this.sectionDraftKeyForList(listId, sectionId);
    const createKey = this.sectionCreateKey(draftKey, submittedDraft);
    if (this.sectionCreatesInFlight.has(createKey)) return false;
    this.sectionCreatesInFlight.add(createKey);
    const request = this.createVisibleTask(
      { title, due, list: listId, ...(sectionId ? { section_id: sectionId } : {}) },
      'handleCreateTaskInSection',
      this.sectionCreateTails.get(draftKey),
    );
    this.sectionCreateTails.set(draftKey, request);
    try {
      const result = await request;
      if (this.currentListId !== listId) return result !== undefined;
      if (result === undefined) {
        const draft = this.sectionTaskDrafts.get(draftKey);
        if (!draft?.title && !draft?.due) {
          this.sectionTaskDrafts.set(draftKey, submittedDraft);
          for (const input of this.viewElements.list.querySelectorAll<HTMLInputElement>('.task-add-input')) {
            if (input.closest<HTMLElement>('[data-section-id]')?.dataset.sectionId === sectionKey
              && !input.value && !input.dataset.pendingDue) {
              input.dispatchEvent(new CustomEvent('jin:restore-task-draft', { detail: submittedDraft }));
            }
          }
        }
        return false;
      }
      await this.loadList(this.currentFilter, true);
      return true;
    } finally {
      this.sectionCreatesInFlight.delete(createKey);
      if (this.sectionCreateTails.get(draftKey) === request) this.sectionCreateTails.delete(draftKey);
    }
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private navigateTo(kind: 'notes' | 'tasks' | 'events', id: string): void {
    this.dispatch('navigate', {
      detail: { kind, id },
      prefix: 'jin',
      bubbles: true,
    });
  }

  private openPromoteDialog(taskId: string): void {
    this.dispatch('open-promote', {
      detail: { taskId },
      prefix: 'jin',
      bubbles: true,
    });
  }

  /**
   * currentFilter — status/priority/tag ONLY. S5: `list` is no longer read
   * from a shared `<select>` — scope (which list, or which smart view) is
   * owned entirely by `currentScope` / `jin:scope-changed` (Approach §4).
   * `TasksFilter.list` stays declared in transform.ts (`filterTasksList`
   * keeps matching it — AC-X-06); this controller simply never populates it,
   * which `filterTasksList` already treats as "no list filter" (a no-op).
   */
  private get currentFilter(): TasksFilter {
    return {
      status: this.statusFilterTarget.value || undefined,
      priority: this.priorityFilterTarget.value || undefined,
      tag: this.hasTagFilterTarget ? (this.tagFilterTarget.value || undefined) : undefined,
    };
  }

  private get viewElements(): TasksViewElements {
    return {
      listPanel: this.listPanelTarget,
      list: this.listTarget,
      emptyState: this.emptyStateTarget,
      loadingState: this.loadingStateTarget,
      detailPanel: this.detailPanelTarget,
      detailLoadingState: this.detailLoadingStateTarget,
      detailNotFoundState: this.detailNotFoundStateTarget,
      detailContent: this.detailContentTarget,
    };
  }

  private get viewTemplates(): TasksTemplates {
    // S2: #tmpl-task-row retired — #tmpl-task-item is the ONE template cloned
    // for both the List row and the Board card (lib/tasks/item.ts).
    const taskItemEl = document.getElementById('tmpl-task-item') as HTMLTemplateElement | null;
    const backlinkRowEl = document.getElementById(
      'tmpl-backlink-row'
    ) as HTMLTemplateElement | null;
    if (!taskItemEl || !backlinkRowEl) {
      throw new Error(
        '[TasksController] required <template> elements not found. ' +
          'Ensure #tmpl-task-item and #tmpl-backlink-row are present in the document.'
      );
    }
    return { taskItem: taskItemEl, backlinkRow: backlinkRowEl };
  }
}
