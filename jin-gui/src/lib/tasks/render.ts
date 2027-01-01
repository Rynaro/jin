/**
 * tasks/render.ts — DOM rendering functions for the Tasks browse + detail view.
 *
 * All rendering uses <template> cloning (list rows) or createElement (detail panels).
 * No raw innerHTML string injection — only template cloning + textContent/attribute assignment.
 *
 * HIG mandate: status is shown by color AND glyph AND label (WCAG 1.4.1 color-independence).
 *
 * The controller (TasksController) calls these as a thin adapter.
 * Tested by: src/__tests__/tasks_controller.test.ts
 *
 * P1 additions:
 *   - Status circle is a standalone button (.task-item__status-btn) → toggle complete/reopen.
 *   - Hover action cluster (.task-item__actions) with edit + delete buttons.
 *   - Add-task row always rendered at bottom of list for rapid in-place creation.
 *   - Detail panel shows body + save/cancel for title+body edit.
 *
 * S2 (one item, two skins): the List row and Board card are both built by
 * `buildTaskItem` (item.ts) from ONE `<template id="tmpl-task-item">` — see
 * that module for the item builder and its callback contract
 * (`TaskRowCallbacks`, re-exported here for backward-compat imports).
 *
 * S4 (Kanban by status): `renderBoardView` groups by `TaskStatus` now, not
 * section — List and Board are genuinely different tools (List = planning
 * surface grouped by section; Board = pushing work forward through a fixed
 * Todo/Doing/Done pipeline). `renderListViewWithSections` is unaffected —
 * section grouping stays a LIST-view-only concern.
 */

import type { TaskDto, TaskBacklinkDto, SectionDto, ReminderDto, TaskRecurrence } from '../../types/dto';
import { repeatSummary, savedRepeatDraft, sameRepeatRule, type TaskRepeatDraft } from './repeat';
import { applyJinColor } from '../ui/color_picker';
import { JinSelectField } from '../ui/select';
import {
  recurrenceEligibility,
  taskStatusLabel,
  taskStatusGlyph,
  taskPriorityLabel,
  taskPriorityGlyph,
  formatTaskDue,
  formatReminderLabel,
  groupTasksBySection,
  sortTasksForMode,
  legalNextStatuses,
  computeSubtaskDisplayInfo,
  partitionParentsAndChildren,
  type TaskGroup,
  type SubtaskDisplayInfo,
} from './transform';
import { listNameById } from '../lists/transform';
import type { BrowseNavigateCallback } from '../notes/render';
import { buildTaskItem, createTaskDragPreview, wirePointerDrag, type TaskRowCallbacks } from './item';
import { configureTaskCompletion } from './completion';
import { guardNativeDrag } from '../ui/movement';
import { createCompactNumberStepper } from '../ui/number_stepper';
import { between, compareRank } from './rank';
import type { FlexibleTaskGroup } from './scopes';
import type { ListDto } from '../../types/dto';

// Re-exported for backward-compat call sites (S1-era imports of these symbols
// from render.ts): the item builder and its callback contract now live in
// item.ts (S2 — one item, two skins), alongside the item's own due-chip
// renderer (moved from here since it renders a task-item child, not a
// section/board/detail concern).
export { buildTaskItem, type TaskRowCallbacks };
export { buildDueChipGroup } from './item';

// ── Interface types ───────────────────────────────────────────────────────────

/** References to the named target elements managed by TasksController. */
export interface TasksViewElements {
  listPanel: HTMLElement;
  list: HTMLElement;
  emptyState: HTMLElement;
  loadingState: HTMLElement;
  detailPanel: HTMLElement;
  detailLoadingState: HTMLElement;
  detailNotFoundState: HTMLElement;
  detailContent: HTMLElement;
}

/**
 * References to the <template> elements used for dynamic rows.
 * S2: `taskRow` retired in favor of `taskItem` — the ONE template cloned for
 * both the List row and the Board card (`#tmpl-task-item`, item.ts).
 */
export interface TasksTemplates {
  taskItem: HTMLTemplateElement;
  backlinkRow: HTMLTemplateElement;
}

// TaskRowCallbacks now lives in item.ts (imported + re-exported above).

/**
 * Section-level callbacks (P5/P6 section management).
 */
export interface SectionCallbacks {
  /** Called when the rename field for a section header is confirmed. */
  onRenameSection?: (sectionId: string, newName: string) => void;
  /** Called when the delete button on a section header is clicked. */
  onDeleteSection?: (sectionId: string, sectionName: string) => void;
  /** Called when the "Add Section" button is clicked. */
  onAddSection?: () => void;
  /** Called when the section-assign dropdown changes on a task. */
  onAssignSection?: (taskId: string, sectionId: string | null) => void;
  /**
   * S8 (AC-S8-01): called after a NAMED section header is dropped onto a
   * sibling section — `position` is a fresh fractional rank key computed by
   * `between()`, ready to pass straight to the `reorderSection(listId,
   * sectionId, position)` bridge call. Mirrors `ListRowCallbacks.onReorder`
   * (lib/lists/render.ts, AC-S5-08) exactly. The "No Section" bucket
   * (`sectionId === null`) is never draggable — there is nothing to reorder
   * it against, the same way Inbox is pinned first in the lists rail.
   */
  onReorderSection?: (sectionId: string, position: string) => void;
  /** Create directly in this visible section (null is the unsectioned bucket). */
  onCreateTaskInSection?: (sectionId: string | null, title: string, due?: string, draft?: TaskAddDraft) => Promise<boolean>;
  /** Keep a local add draft through a controller redraw. */
  getSectionTaskDraft?: (sectionId: string | null) => TaskAddDraft | undefined;
  isSectionCreatePending?: (sectionId: string | null, draft: TaskAddDraft) => boolean;
  onSetSectionTaskDraft?: (sectionId: string | null, draft: TaskAddDraft) => void;
  isSectionExpanded?: (sectionId: string | null) => boolean | undefined;
  onSetSectionExpanded?: (sectionId: string | null, expanded: boolean) => void;
}

/** Unsubmitted local entry, preserved across a list redraw. */
export interface TaskAddDraft {
  title: string;
  due?: string;
}

/** Local composer state preserved by a named list across a redraw. */
export interface TaskAddRowOptions {
  isPending?: (draft: TaskAddDraft) => boolean;
  sectionId?: string | null;
  initialDraft?: TaskAddDraft;
  onDraftChange?: (draft: TaskAddDraft) => void;
  /** State-aware path; ordinary callbacks retain their established arity. */
  onSubmit?: (title: string, due: string | undefined, draft: TaskAddDraft) => void | Promise<boolean>;
  keepComposerVisibleWhenEmpty?: boolean;
}

/**
 * ITEM 5: Per-field callbacks for the task detail editor.
 * When provided to renderTaskPane, each attribute becomes editable in-place.
 * Omit the interface entirely (pass undefined) to get the existing read-only view.
 */
export interface TaskDetailCallbacks {
  owningList?: ListDto;
  recurrenceOwner?: TaskDto | null;
  recurrenceDraft?: TaskRepeatDraft;
  recurrencePending?: boolean;
  recurrenceConflict?: boolean;
  onResetRecurrenceDraft?: () => void;
  onRecurrenceDraftChange?: (draft: TaskRepeatDraft) => void;
  onSaveColumn?: (taskId: string, columnId: string) => Promise<void>;
  /** Called on title blur / Enter. Should call edit_task({title}). */
  onSaveTitle?: (taskId: string, title: string) => Promise<void>;
  /** Called on body blur (only when content changed). Should call edit_task({body}). */
  onSaveBody?: (taskId: string, body: string) => Promise<void>;
  /** Called when the status selector changes. Should call set_task_status. */
  onSaveStatus?: (taskId: string, status: string) => Promise<void>;
  /** Called when the priority selector changes. Should call edit_task({priority}). */
  onSavePriority?: (taskId: string, priority: string) => Promise<void>;
  /**
   * Opens the shared calendar for due-date editing.
   * The controller calls onSelected(dueString) after persisting the change.
   * dueString is '' when the user cleared the date.
   */
  onPickDue?: (currentDue: string | null, onSelected: (dueString: string) => void) => void;
  /**
   * Opens the shared calendar for a recurrence end date. The value is a plain
   * calendar date: cancellation leaves the local draft alone and an explicit
   * clear returns null.
   */
  onPickRecurrenceUntil?: (currentUntil: string | null, onSelected: (until: string | null) => void) => void;
  /** Called when the inline "Clear" affordance is clicked. Should call edit_task({clear_due:true}). */
  onClearDue?: (taskId: string) => Promise<void>;
  /** Save or clear the task's typed repeat rule. */
  onSaveRecurrence?: (taskId: string, recurrence: TaskDto['recurrence'] | null | undefined, upcomingCount?: number) => Promise<void | boolean>;
  /**
   * Collect a due date, then save the recurrence against that authoritative
   * date. Recurrence rules require a due date, but their draft controls remain
   * available so setting up a routine is a single deliberate action.
   */
  onSetDueAndSaveRecurrence?: (taskId: string, recurrence: NonNullable<TaskDto['recurrence']>, upcomingCount?: number) => Promise<void | boolean>;
  /** Called when the list selector changes. Should call edit_task({list}). */
  onSaveList?: (taskId: string, listId: string) => Promise<void>;
  /** Called when section selector changes. sectionId null = clear. Should call edit_task({section_id}) / clear_section. */
  onSaveSection?: (taskId: string, sectionId: string | null) => Promise<void>;
  /** Called when tags change (remove or add). Full new slug array. Should call edit_task({tags}). */
  onSaveTags?: (taskId: string, tags: string[]) => Promise<void>;
  /**
   * S8 (AC-S8-02): slug -> color map for every known tag (from `listTags()`),
   * used to preselect the tag color picker's current swatch and to tint each
   * chip's own color dot. A slug absent from this map (e.g. a brand-new tag
   * not yet round-tripped through `listTags()`) falls back to 'accent'.
   */
  tagColors?: Record<string, string>;
  /** Stable membership keys map to their user-facing shared tag labels. */
  tagNames?: Record<string, string>;
  /**
   * S8 (AC-S8-02): called when the user clicks a chip's color dot to open the
   * tag color picker modal. The controller opens a `JinModal`-hosted picker
   * and, on a color pick, calls `setTagColor(slug, color)` (the dead bridge
   * function this story wires).
   */
  onPickTagColor?: (slug: string, currentColor: string) => void;
  /** All known lists (for the list selector). */
  availableLists?: Array<{ id: string; name: string }>;
  /** Sections of the task's current list (for the section selector). */
  availableSections?: SectionDto[];
  /** All known tag slugs (for datalist suggestions on the add-tag input). */
  allTagSlugs?: string[];
  // ── S6: Subtasks section ──────────────────────────────────────────────────
  /** This task's direct children (empty/omitted when it has none, or when `task` is itself a subtask — depth is capped at one). */
  subtasks?: TaskDto[];
  /** Creates a child. Resolve true only after persistence, so the composer can retain a failed draft. */
  onAddSubtask?: (parentId: string, title: string) => Promise<boolean>;
  /** Called when a subtask row's status checkbox is toggled. Should call set_task_status. */
  onToggleSubtaskStatus?: (subtaskId: string, currentStatus: string) => void;
  /** Called when a subtask row's delete button is activated. Controller opens the delete confirm dialog. */
  onDeleteSubtask?: (subtaskId: string, subtaskTitle: string) => void;
  /** Called when a subtask row's title is clicked. Selects that subtask in the pane. */
  onSelectSubtask?: (subtaskId: string) => void;
}

// ── S7: selection resolution (single-select fallback vs. bulk set) ──────────

/**
 * resolveItemSelected — is `taskId` selected, for aria-selected/highlight
 * purposes? When `selectedTaskIds` is provided AND non-empty (S7 bulk
 * multi-select is active — Approach: "click, shift-click range, cmd/ctrl-
 * click toggle"), membership in that set governs. Otherwise falls back to
 * the pre-S7 single-select comparison against `selectedTaskId` — every
 * existing call site that never passes `selectedTaskIds` (or passes an
 * empty one) keeps its EXACT pre-S7 behavior (AC-S3-03: exactly one item
 * selected at a time).
 */
function resolveItemSelected(
  taskId: string,
  selectedTaskId: string | null | undefined,
  selectedTaskIds: ReadonlySet<string> | undefined,
): boolean {
  if (selectedTaskIds && selectedTaskIds.size > 0) return selectedTaskIds.has(taskId);
  return taskId === selectedTaskId;
}

/**
 * ensureRovingTabStop — S7 roving-tabindex fallback: if NOTHING in
 * `container` ended up with `tabindex="0"` (no selection is active yet —
 * fresh render, or the pane was just closed), promote the FIRST rendered
 * item's body button to the default Tab stop so the list is never entirely
 * Tab-unreachable before the user has clicked or arrow-key-navigated
 * anything.
 */
function ensureRovingTabStop(container: HTMLElement): void {
  const bodies = Array.from(container.querySelectorAll<HTMLElement>('.task-item__body'));
  // A folded section is still mounted so its task buttons remain queryable;
  // they must not retain the sole roving stop or make a hidden row tabbable.
  for (const body of bodies) {
    if (body.closest('.hidden')) body.tabIndex = -1;
  }
  if (bodies.some((body) => !body.closest('.hidden') && body.tabIndex === 0)) return;
  const first = bodies.find((body) => !body.closest('.hidden'));
  if (first) first.tabIndex = 0;
}

// ── Lifecycle helpers ─────────────────────────────────────────────────────────

export function showTasksListLoading(el: TasksViewElements): void {
  el.loadingState.classList.remove('hidden');
  el.list.classList.add('hidden');
  el.emptyState.classList.add('hidden');
}

export function hideTasksListLoading(el: TasksViewElements): void {
  el.loadingState.classList.add('hidden');
  el.list.classList.remove('hidden');
}

export function showTasksListEmptyState(el: TasksViewElements): void {
  el.list.classList.add('hidden');
  el.emptyState.classList.remove('hidden');
}

// ── List rendering ────────────────────────────────────────────────────────────

/**
 * renderTasksList — populate the tasks list.
 *
 * - Clears existing rows.
 * - Clones the shared task-item <template> for each task (variant: 'row').
 * - Status is shown by glyph AND text label (never color-only — WCAG 1.4.1).
 * - Priority is shown by glyph AND text label.
 * - Fires onNavigate when a row's main area is activated.
 * - P1: wires status toggle, delete, edit, and create-in-place callbacks.
 *
 * `nestChildren` (S6, default `false`): when true (a single list is the
 * active scope — AC-S6-13), children render nested directly beneath their
 * parent, indented/collapsible, and are excluded from the top-level rows
 * (`.task-item--child`, no drag). When false ("All Lists" / no single list
 * scope), every task — including children — renders standalone: a parent
 * gets the `2/5` progress badge (AC-S6-11) and a child gets a parent
 * breadcrumb chip (Approach §6 action plan item 6).
 *
 * `subtaskDisplayInfo` (S5, optional): a pre-computed
 * `computeSubtaskDisplayInfo` map to use INSTEAD of deriving one from
 * `tasks`. A smart view's `tasks` here is already narrowed by `applyScope`
 * (e.g. Today = open + due today-or-earlier) — a parent with no due date of
 * its own would be filtered OUT of that narrowed set, which would silently
 * blank its child's breadcrumb chip if this function recomputed the map
 * from `tasks` alone (AC-S6-10). The caller (TasksController) resolves this
 * map against the FULL fetched task set, before scoping, and passes it
 * through. Omit it (the pre-S5 call shape) to fall back to deriving it from
 * `tasks` as before — unaffected for a list scope, where parent + child
 * always share the same fetched set already (Approach §6: "a subtask lives
 * with its parent").
 *
 * `onAddSection` (optional): renders the same "Add Section" affordance
 * `renderListViewWithSections` renders via `SectionCallbacks.onAddSection`.
 * A list with zero sections never reaches `renderListViewWithSections` (its
 * gate requires `currentSections.length > 0`), so without this hook here a
 * sectionless list could never create its first section — the only surviving
 * Add Section control lived behind a gate that required a section to already
 * exist. The caller passes this only when a specific list scope is active
 * (never for "All Lists").
 */
export function renderTasksList(
  el: TasksViewElements,
  templates: TasksTemplates,
  tasks: TaskDto[],
  onNavigate: BrowseNavigateCallback,
  callbacks?: TaskRowCallbacks,
  selectedTaskId?: string | null,
  nestChildren: boolean = false,
  subtaskDisplayInfo?: Map<string, SubtaskDisplayInfo>,
  selectedTaskIds?: ReadonlySet<string>,
  onAddSection?: () => void,
  addTaskOptions?: TaskAddRowOptions,
): void {
  el.list.innerHTML = '';

  if (tasks.length === 0) {
    // A named, unfiltered List has a useful first action even before it has
    // open rows (or when its only rows are in terminal disclosures). Keep the
    // existing composer as that entry point instead of pairing it with the
    // generic search-style empty state. Filtered scopes retain that feedback.
    if (addTaskOptions?.keepComposerVisibleWhenEmpty) {
      el.emptyState.classList.add('hidden');
      el.list.classList.remove('hidden');
    } else {
      showTasksListEmptyState(el);
    }
  } else {
    el.emptyState.classList.add('hidden');
    el.list.classList.remove('hidden');
    if (nestChildren) {
      appendTasksWithNesting(el.list, tasks, templates, onNavigate, callbacks, selectedTaskId, selectedTaskIds);
    } else {
      const displayInfo = subtaskDisplayInfo ?? computeSubtaskDisplayInfo(tasks);
      for (const task of tasks) {
        el.list.appendChild(
          buildTaskItem(
            templates.taskItem,
            task,
            'row',
            onNavigate,
            callbacks,
            resolveItemSelected(task.id, selectedTaskId, selectedTaskIds),
            displayInfo.get(task.id),
          ),
        );
      }
    }
  }

  // A named, flat list uses its established in-place composer as the first
  // working action. Other projections retain their existing trailing add row:
  // section composers belong with their section and board composers with Todo.
  if (callbacks?.onCreateTask) {
    const addRow = buildAddTaskRow(callbacks.onCreateTask, callbacks.onPickDueForCreate, addTaskOptions);
    if (addTaskOptions?.sectionId === null) el.list.prepend(addRow);
    else el.list.appendChild(addRow);
    el.list.classList.remove('hidden');
  }

  // Bug B fix: bootstrap path for a sectionless list's first section (see
  // the `onAddSection` doc above).
  if (onAddSection) {
    el.list.appendChild(buildAddSectionRow(onAddSection));
    el.list.classList.remove('hidden');
  }

  ensureRovingTabStop(el.list);
}

/** Render Flexible as calm list groups, preserving list order and manual task ranks. */
export function renderFlexibleTaskGroups(
  el: TasksViewElements,
  templates: TasksTemplates,
  groups: FlexibleTaskGroup[],
  onNavigate: BrowseNavigateCallback,
  callbacks?: TaskRowCallbacks,
  selectedTaskId?: string | null,
  subtaskDisplayInfo?: Map<string, SubtaskDisplayInfo>,
  selectedTaskIds?: ReadonlySet<string>,
): void {
  el.list.innerHTML = '';
  if (groups.length === 0) {
    showTasksListEmptyState(el);
    return;
  }
  el.emptyState.classList.add('hidden');
  el.list.classList.remove('hidden');
  for (const group of groups) {
    const wrapper = document.createElement('li');
    wrapper.className = 'tasks-flexible-group';
    const heading = document.createElement('h3');
    heading.className = 'tasks-flexible-group__heading text-subheadline';
    heading.textContent = group.list.name;
    wrapper.appendChild(heading);
    const rows = document.createElement('ul');
    rows.className = 'tasks-flexible-group__tasks';
    rows.setAttribute('role', 'list');
    for (const task of group.tasks) {
      rows.appendChild(buildTaskItem(
        templates.taskItem,
        task,
        'row',
        onNavigate,
        callbacks,
        resolveItemSelected(task.id, selectedTaskId, selectedTaskIds),
        subtaskDisplayInfo?.get(task.id),
      ));
    }
    wrapper.appendChild(rows);
    el.list.appendChild(wrapper);
  }
  ensureRovingTabStop(el.list);
}

// ── S6 — nested children in list view (AC-S6-13/14/15) ───────────────────────

/**
 * appendTasksWithNesting — render `tasks` (already scoped to one list/group)
 * with each top-level task's children rendered as `.task-item--child` rows
 * directly beneath it (siblings in DOM order), never also as top-level items
 * (AC-S6-13). Each parent-with-children gets a collapse toggle (AC-S6-14) and
 * the `2/5` progress badge (AC-S6-11). Shared by `renderTasksList` (flat list,
 * a single list scope) and `buildSectionGroup` (list view WITH sections) —
 * nesting is a list-view-ONLY concern; the board and smart views render every
 * task standalone instead (Approach §6 action plan item 6).
 */
function appendTasksWithNesting(
  container: HTMLElement,
  tasks: TaskDto[],
  templates: TasksTemplates,
  onNavigate: BrowseNavigateCallback,
  callbacks: TaskRowCallbacks | undefined,
  selectedTaskId: string | null | undefined,
  selectedTaskIds?: ReadonlySet<string>,
): void {
  const { topLevel, childrenByParent } = partitionParentsAndChildren(tasks);

  for (const task of topLevel) {
    const children = childrenByParent.get(task.id) ?? [];
    const progress =
      children.length > 0
        ? { done: children.filter((c) => c.status === 'done').length, total: children.length }
        : undefined;

    const parentItem = buildTaskItem(
      templates.taskItem,
      task,
      'row',
      onNavigate,
      callbacks,
      resolveItemSelected(task.id, selectedTaskId, selectedTaskIds),
      progress ? { progress } : undefined,
    );
    container.appendChild(parentItem);

    if (children.length > 0) {
      const childItems = children.map((child) => {
        const childItem = buildTaskItem(
          templates.taskItem,
          child,
          'row',
          onNavigate,
          callbacks,
          resolveItemSelected(child.id, selectedTaskId, selectedTaskIds),
          { isChild: true },
        );
        childItem.dataset.parentId = task.id;
        return childItem;
      });
      for (const childItem of childItems) container.appendChild(childItem);
      appendCollapseToggle(parentItem, childItems);
    }
  }
}

/**
 * appendCollapseToggle — insert a collapse/expand caret into `parentItem`
 * (AC-S6-14). Collapsing REMOVES `childItems` from the DOM entirely (not
 * merely a CSS `hidden` class) — jsdom cannot see CSS visibility, and the
 * criterion is explicit that collapsed children "SHALL no longer be present
 * in the rendered list". Expanding re-inserts them directly after the parent,
 * in original order.
 */
function appendCollapseToggle(parentItem: HTMLElement, childItems: HTMLElement[]): void {
  parentItem.classList.add('task-item--has-children');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'task-item__collapse-toggle tap-target';
  toggle.setAttribute('aria-label', 'Collapse subtasks');
  toggle.setAttribute('aria-expanded', 'true');

  const icon = document.createElement('span');
  icon.className = 'jin-chevron jin-chevron--disclosure';
  icon.dataset.direction = 'down';
  icon.setAttribute('aria-hidden', 'true');
  toggle.appendChild(icon);

  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const expanded = toggle.getAttribute('aria-expanded') === 'true';
    if (expanded) {
      for (const child of childItems) child.remove();
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-label', 'Expand subtasks');
      icon.dataset.direction = 'right';
    } else {
      let anchor: Element = parentItem;
      for (const child of childItems) {
        anchor.after(child);
        anchor = child;
      }
      toggle.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-label', 'Collapse subtasks');
      icon.dataset.direction = 'down';
    }
  });

  parentItem.appendChild(toggle);
}

// ── P6 — List view with section groups ───────────────────────────────────────

/**
 * renderListViewWithSections — render tasks grouped by section in List view.
 *
 * Renders one collapsible <section> element per group (named sections in position
 * order, then "No Section" last). Within each group, tasks are sorted by sortMode.
 *
 * Section headers support:
 *   - Double-click to rename (contenteditable input, Enter/Esc to commit/cancel).
 *   - Delete button (fires onDeleteSection callback → controller opens confirm dialog).
 * An "Add Section" button is rendered at the bottom.
 *
 * No innerHTML: all DOM manipulation via createElement + textContent.
 */
export function renderListViewWithSections(
  container: HTMLElement,
  templates: TasksTemplates,
  tasks: TaskDto[],
  sections: SectionDto[],
  sortMode: string,
  onNavigate: BrowseNavigateCallback,
  taskCallbacks?: TaskRowCallbacks,
  sectionCallbacks?: SectionCallbacks,
  selectedTaskId?: string | null,
  selectedTaskIds?: ReadonlySet<string>,
): void {
  container.innerHTML = '';

  // A child belongs beside its parent in the list, even for legacy children
  // that were saved before section inheritance was introduced. Grouping them
  // by the child's own (often null) section would split a nested pair across
  // a named section and the No Section bucket. This projection is render-only:
  // the stored task keeps its own data and moving a parent is reflected on the
  // next render without a background migration.
  const parentsById = new Map(tasks.map((task) => [task.id, task]));
  const tasksInParentSections = tasks.map((task) => {
    const parent = task.parent ? parentsById.get(task.parent) : undefined;
    if (!parent || task.section_id === parent.section_id) return task;
    return { ...task, section_id: parent.section_id };
  });

  const groups = groupTasksBySection(tasksInParentSections, sections)
    // An empty No Section heading is never useful; named empty sections stay
    // visible because they are deliberate planning containers.
    .filter((group) => group.sectionId !== null || group.tasks.length > 0);

  for (const group of groups) {
    const groupEl = buildSectionGroup(
      group,
      templates,
      sortMode,
      onNavigate,
      taskCallbacks,
      sectionCallbacks,
      selectedTaskId,
      selectedTaskIds,
    );
    container.appendChild(groupEl);
  }

  // "Add Section" affordance at the bottom.
  if (sectionCallbacks?.onAddSection) {
    container.appendChild(buildAddSectionRow(sectionCallbacks.onAddSection));
  }

  ensureRovingTabStop(container);
}

/**
 * The board's fixed column set (S4 — Approach §3). Cancelled is deliberately
 * absent: it is a FILTER (and lives in the Completed smart view), never a
 * column — a draggable Cancelled column would invite `cancelled -> doing` /
 * `cancelled -> done`, both illegal per `TaskStatus::can_transition_to`.
 */
const BOARD_STATUS_COLUMNS: readonly string[] = ['todo', 'doing', 'done'];

function isBoardPlacementValid(task: TaskDto, columns: ListDto['columns']): boolean {
  return columns.some((column) => column.id === task.board_column_id
    && (column.type === 'queue' ? task.status === 'todo'
      : column.type === 'done' ? task.status === 'done'
        : column.type === 'none' ? task.status === 'todo' || task.status === 'doing'
          : task.status === 'doing'));
}

/**
 * renderBoardView — render tasks as Kanban columns keyed by `TaskStatus`
 * (S4 — Approach §3, "Board = Kanban by status").
 *
 * Before S4 the board grouped by SECTION, making it a second, confusingly
 * similar grid to the list (owner complaint #1). S4 re-keys it: exactly
 * three fixed columns — Todo / Doing / Done (AC-S4-01) — never a per-list
 * section. Cancelled tasks are filtered out entirely (AC-S4-02); section
 * data is no longer consulted by the board at all.
 *
 * Each task is rendered via `buildTaskItem(..., 'card', ...)` — the SAME
 * item builder and callback wiring as the List row (S2 — one item, two
 * skins). A cross-column drop is a status transition
 * (`mutate(() => setTaskStatus(...))`, wired by the controller through
 * `onStatusDrop`); illegal columns refuse the drop entirely rather than
 * merely rejecting it after the fact (AC-S4-03/04/05) — see the
 * `dragstart`/`dragend` listeners below and each column's own `dragover`.
 * The dragged card's OWN source column is neither an illegal target NOR a
 * `legalNextStatuses` successor (the FSM has no self-transition arm) — a
 * drop back into it is a no-op cancel, not a transition request (AC-S4-09),
 * so it stays a neutral, enabled drop target rather than greyed out.
 *
 * The add-task row lives ONLY in the Todo column (AC-S4-08, retiring
 * AC-S2-04 — core always creates at `todo`; an add row under Done would be
 * a lie).
 *
 * `sortMode` is the list's ACTIVE sort mode (never a hardcoded `'manual'`,
 * AC-S2-05/06 carried forward) — cards within a column are ordered by
 * `sortTasksForMode(tasks, sortMode)`, exactly like the list view. Within a
 * column, dragging never reorders (Approach §3) — there is no `position`
 * semantics on a status axis.
 *
 * No innerHTML: all DOM manipulation via createElement + textContent (card
 * bodies come from template cloning via buildTaskItem).
 *
 * `subtaskDisplayInfo` (S5, optional): same escape hatch as
 * `renderTasksList` — a pre-computed `computeSubtaskDisplayInfo` map,
 * resolved against the FULL fetched task set rather than the (possibly
 * smart-view-narrowed) `tasks` passed here, so a parent filtered out of the
 * active scope doesn't blank its child's breadcrumb chip (AC-S6-10). Omit
 * it to fall back to deriving the map from `tasks` alone, as before.
 */
export function renderBoardView(
  container: HTMLElement,
  templates: TasksTemplates,
  tasks: TaskDto[],
  sortMode: string,
  onNavigate: BrowseNavigateCallback,
  taskCallbacks?: TaskRowCallbacks,
  selectedTaskId?: string | null,
  subtaskDisplayInfo?: Map<string, SubtaskDisplayInfo>,
  selectedTaskIds?: ReadonlySet<string>,
  typedColumns?: ListDto['columns'],
  initialColumnId?: string | null,
  boardFamilyTasks?: TaskDto[],
): void {
  container.innerHTML = '';

  const boardEl = document.createElement('div');
  boardEl.className = 'tasks-board';
  boardEl.setAttribute('role', 'list');
  boardEl.setAttribute('aria-label', 'Task board');

  // AC-S4-02: cancelled tasks never appear on the board — that status lives
  // in the status filter and the Completed smart view instead.
  const boardTasks = tasks.filter((t) => t.status !== 'cancelled');

  // The board is a work surface, so a related task belongs under the card
  // that gives it context. `boardFamilyTasks` deliberately remains wider than
  // a filtered board: it lets a visible parent retain an honest count while a
  // child is filtered out. A child only becomes its own card when its parent
  // cannot be rendered in the current result.
  const fullBoardTasks = (boardFamilyTasks ?? tasks)
    .filter((task) => task.deleted_at === null && task.status !== 'cancelled');
  const visibleFamilies = partitionParentsAndChildren(boardTasks);
  const { childrenByParent: fullChildrenByParent } = partitionParentsAndChildren(fullBoardTasks);
  const visibleChildrenByParent = visibleFamilies.childrenByParent;
  const cardTasks = visibleFamilies.topLevel;

  // Progress is computed from the full active family before filters narrow
  // the cards, so a parent remains honest about hidden child work.
  const displayInfo = subtaskDisplayInfo ?? computeSubtaskDisplayInfo(fullBoardTasks);

  const columnEls: HTMLElement[] = [];
  const columns = typedColumns?.length
    ? [...typedColumns].sort((a, b) => compareRank(a.position, b.position) || a.id.localeCompare(b.id))
    : BOARD_STATUS_COLUMNS.map((status) => ({ id: status, name: taskStatusLabel(status), type: status, position: status }));
  const placementIsValid = (task: TaskDto) => !typedColumns?.length || isBoardPlacementValid(task, columns as ListDto['columns']);
  for (const column of columns) {
    const colTasks = typedColumns?.length
      ? cardTasks.filter((t) => t.board_column_id === column.id && placementIsValid(t))
      : cardTasks.filter((t) => t.status === column.type);
    const colEl = buildStatusColumn(
      column.type,
      colTasks,
      templates,
      sortMode,
      onNavigate,
      taskCallbacks,
      selectedTaskId,
      displayInfo,
      selectedTaskIds,
      typedColumns?.length ? column as ListDto['columns'][number] : undefined,
      undefined,
      typedColumns?.length ? column.id === (initialColumnId ?? columns.find((item) => item.type === 'queue')?.id ?? columns.find((item) => item.type === 'none')?.id) : false,
      {
        fullChildrenByParent,
        visibleChildrenByParent,
        columns: typedColumns,
      },
    );
    columnEls.push(colEl);
    boardEl.appendChild(colEl);
  }

  if (typedColumns?.length) {
    const needsPlacement = cardTasks.filter((task) => !placementIsValid(task));
    if (needsPlacement.length) {
      const repair = buildStatusColumn('repair', needsPlacement, templates, sortMode, onNavigate,
        taskCallbacks, selectedTaskId, displayInfo, selectedTaskIds, undefined, 'Needs placement', false, {
          fullChildrenByParent,
          visibleChildrenByParent,
          columns: typedColumns,
        });
      repair.classList.add('tasks-board__column--repair');
      columnEls.push(repair);
      boardEl.appendChild(repair);
    }
  }

  const resetBoardDrag = () => {
    for (const colEl of columnEls) {
      colEl.classList.remove('tasks-board__column--drop-disabled', 'tasks-board__column--pointer-drop-target');
      colEl.setAttribute('aria-disabled', 'false');
    }
  };

  // A card's title and quiet body can start a drag after the pointer moves;
  // completion, menus, links and editing controls retain their own clicks.
  // Ordinary clicks, including whitespace, still open the inspector.
  for (const card of Array.from(boardEl.querySelectorAll<HTMLElement>('.task-item--card[data-task-id]'))) {
    const taskId = card.dataset.taskId;
    const sourceStatus = card.dataset.taskStatus;
    if (!taskId || !sourceStatus || sourceStatus === 'cancelled' || (!taskCallbacks?.onStatusDrop && !taskCallbacks?.onColumnDrop)) continue;
    const legal = new Set(legalNextStatuses(sourceStatus));

    card.addEventListener('click', (event) => {
      const target = event.target as Element;
      // The compact checklist is an independent interactive surface. Its
      // whitespace must not select the parent card behind it.
      if (target.closest('.task-board-family')) return;
      if (target.closest('button, a, input, select, textarea, [contenteditable="true"]')) return;
      if (taskCallbacks?.onItemClick) taskCallbacks.onItemClick(taskId, event);
      else onNavigate('tasks', taskId);
    });

    wirePointerDrag(card, {
      preserveClickTarget: true,
      shouldStart: (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return false;
        if (target.closest('.task-board-family')) return false;
        if (target.closest('input, select, textarea, a, [contenteditable="true"]')) return false;
        const button = target.closest('button');
        return !button || button.classList.contains('task-item__body') || button.classList.contains('task-item__drag-handle');
      },
      onActivate: () => {
        card.classList.add('task-item--dragging');
        taskCallbacks.onDragStart?.(taskId);
        for (const colEl of columnEls) {
          const status = colEl.dataset.columnStatus ?? '';
          const available = typedColumns?.length ? Boolean(colEl.dataset.boardColumnId) : status === sourceStatus || legal.has(status);
          colEl.classList.toggle('tasks-board__column--drop-disabled', !available);
          colEl.setAttribute('aria-disabled', available ? 'false' : 'true');
        }
      },
      createPreview: () => createTaskDragPreview(card),
      resolveTarget: (clientX, clientY) => {
        const hit = document.elementFromPoint?.(clientX, clientY) ?? null;
        const column = hit?.closest<HTMLElement>('.tasks-board__column') ?? null;
        return column && boardEl.contains(column) ? column : null;
      },
      onTargetChange: (previous, next, point) => {
        const viewport = boardEl.getBoundingClientRect();
        if (point.x < viewport.left + 32) boardEl.scrollLeft -= 18;
        else if (point.x > viewport.right - 32) boardEl.scrollLeft += 18;
        const status = next?.dataset.columnStatus ?? '';
        const available = next && (typedColumns?.length ? Boolean(next.dataset.boardColumnId) : status === sourceStatus || legal.has(status));
        if (previous !== next) previous?.classList.remove('tasks-board__column--pointer-drop-target');
        if (next && available) next.classList.add('tasks-board__column--pointer-drop-target');
      },
      onCommit: (target) => {
        const status = target.dataset.columnStatus ?? '';
        if (typedColumns?.length) {
          const columnId = target.dataset.boardColumnId;
          if (columnId && columnId !== card.dataset.boardColumnId) taskCallbacks.onColumnDrop?.(taskId, columnId);
        } else if (status !== sourceStatus && legal.has(status)) taskCallbacks.onStatusDrop?.(taskId, status);
      },
      onCleanup: () => {
        card.classList.remove('task-item--dragging');
        resetBoardDrag();
      },
    });
  }

  container.appendChild(boardEl);
  if (typedColumns?.length) {
    const cancelled = tasks.filter((task) => task.status === 'cancelled');
    if (cancelled.length) {
      const closed = document.createElement('details');
      closed.className = 'tasks-closed-group';
      const summary = document.createElement('summary'); summary.textContent = `Cancelled · ${cancelled.length}`;
      closed.append(summary);
      const list = document.createElement('ul'); list.className = 'browse-list tasks-closed-group__list';
      for (const task of cancelled) list.append(buildTaskItem(templates.taskItem, task, 'row', onNavigate, taskCallbacks,
        resolveItemSelected(task.id, selectedTaskId, selectedTaskIds), displayInfo.get(task.id)));
      closed.append(list); container.append(closed);
    }
  }
  ensureRovingTabStop(boardEl);
}

/** Closed checklist families remain nested beneath their visible root. */
export function appendTaskDisclosure(
  container: HTMLElement,
  label: string,
  tasks: TaskDto[],
  templates: TasksTemplates,
  onNavigate: BrowseNavigateCallback,
  callbacks?: TaskRowCallbacks,
  selectedTaskId?: string | null,
  selectedTaskIds?: ReadonlySet<string>,
): void {
  if (!tasks.length) return;
  const { topLevel } = partitionParentsAndChildren(tasks);
  const host = document.createElement('li');
  host.className = 'tasks-closed-group';
  host.setAttribute('role', 'presentation');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = `${label} · ${topLevel.length}`;
  details.append(summary);
  const list = document.createElement('ul');
  list.className = 'browse-list tasks-closed-group__list';
  appendTasksWithNesting(list, tasks, templates, onNavigate, callbacks, selectedTaskId, selectedTaskIds);
  details.append(list); host.append(details); container.append(host);
}

/**
 * buildStatusColumn — one Kanban column for a single stage.
 * Header is name + live count ONLY — no rename/delete/collapse, unlike the
 * retired section-keyed column: the three statuses are fixed by the core
 * FSM, not user data, so there is nothing here for the user to rename or
 * delete.
 */
interface BoardFamilyContext {
  fullChildrenByParent: Map<string, TaskDto[]>;
  visibleChildrenByParent: Map<string, TaskDto[]>;
  columns?: ListDto['columns'];
}

function buildStatusColumn(
  status: string,
  colTasks: TaskDto[],
  templates: TasksTemplates,
  sortMode: string,
  onNavigate: BrowseNavigateCallback,
  taskCallbacks?: TaskRowCallbacks,
  selectedTaskId?: string | null,
  displayInfo?: Map<string, SubtaskDisplayInfo>,
  selectedTaskIds?: ReadonlySet<string>,
  typedColumn?: ListDto['columns'][number],
  specialLabel?: string,
  isInitial = false,
  familyContext?: BoardFamilyContext,
): HTMLElement {
  const col = document.createElement('div');
  col.className = 'tasks-board__column';
  col.dataset.columnStatus = status;
  if (typedColumn) col.dataset.boardColumnId = typedColumn.id;
  if (typedColumn) {
    const color = (typedColumn as typeof typedColumn & { color?: string | null }).color;
    if (color) applyJinColor(col, color, '--tasks-board-stage-color');
    col.dataset.columnType = typedColumn.type;
  }
  col.setAttribute('role', 'listitem');
  col.setAttribute('aria-disabled', 'false');

  // ── Column header: name + live count ──────────────────────────────────
  const header = document.createElement('div');
  header.className = 'tasks-board__column-header';

  if (typedColumn) {
    const marker = document.createElement('span');
    marker.className = 'tasks-board__column-marker';
    marker.setAttribute('aria-hidden', 'true');
    header.appendChild(marker);
  }

  const label = specialLabel ?? typedColumn?.name ?? taskStatusLabel(status);

  const nameEl = document.createElement('span');
  nameEl.className = 'tasks-board__column-name text-subheadline';
  nameEl.textContent = label;
  header.appendChild(nameEl);

  const countEl = document.createElement('span');
  countEl.className = 'tasks-board__column-count text-caption2';
  countEl.textContent = String(colTasks.length);
  countEl.setAttribute('aria-label', `${colTasks.length} tasks`);
  header.appendChild(countEl);

  if (typedColumn && taskCallbacks?.onEditBoardColumn) {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'tasks-board__column-edit jin-control jin-control--icon';
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', 'pencil');
    icon.setAttribute('aria-hidden', 'true');
    edit.append(icon);
    edit.setAttribute('aria-label', `Edit ${label} column`);
    edit.addEventListener('click', (event) => {
      event.stopPropagation();
      taskCallbacks.onEditBoardColumn?.(typedColumn.id);
    });
    header.appendChild(edit);
  }

  if (typedColumn) {
    const typeLabel = typedColumn.type === 'in_progress' ? 'In Progress' : typedColumn.type === 'done' ? 'Done' : typedColumn.type === 'none' ? 'No status change' : 'Queue';
    const metadata = document.createElement('span');
    metadata.className = 'tasks-board__column-meta';
    if (label.trim().toLocaleLowerCase() !== typeLabel.toLocaleLowerCase()) {
      const descriptor = document.createElement('small');
      descriptor.className = 'tasks-board__column-type';
      descriptor.textContent = typeLabel;
      metadata.appendChild(descriptor);
    }
    if (isInitial) {
      const initial = document.createElement('small');
      initial.className = 'tasks-board__column-initial';
      initial.textContent = 'New tasks';
      metadata.appendChild(initial);
    }
    if (metadata.childElementCount) header.appendChild(metadata);
  }

  col.appendChild(header);

  // ── Card list — ordered by the active sort mode (AC-S2-05/06) ──────────
  // A board remains a semantic list: cards contain native controls (including
  // inline checklist controls), which are not valid descendants of listbox
  // options and are hidden by VoiceOver in that arrangement.
  const cardList = document.createElement('ul');
  cardList.className = 'tasks-board__column-body';
  cardList.setAttribute('role', 'list');
  cardList.setAttribute('aria-label', `${label} column`);

  const sorted = sortTasksForMode(colTasks, sortMode);
  for (const task of sorted) {
    const card = buildTaskItem(
        templates.taskItem,
        task,
        'card',
        onNavigate,
        taskCallbacks,
        resolveItemSelected(task.id, selectedTaskId, selectedTaskIds),
        displayInfo?.get(task.id),
      );
    if (typedColumn) card.dataset.boardColumnId = typedColumn.id;
    appendBoardFamily(
      card,
      task,
      familyContext?.fullChildrenByParent.get(task.id) ?? [],
      familyContext?.visibleChildrenByParent.get(task.id) ?? [],
      familyContext?.columns,
      onNavigate,
      taskCallbacks,
    );
    card.setAttribute('role', 'listitem');
    card.removeAttribute('aria-selected');
    cardList.appendChild(card);
  }
  col.appendChild(cardList);

  // AC-S4-08 (RETIRES AC-S2-04): the add-task row lives ONLY in the Todo
  // column now that columns are status-keyed — core always creates at
  // `todo`, so an add row under any other column would be a lie.
  if (typedColumn && taskCallbacks?.onColumnCreate) {
    cardList.appendChild(buildAddTaskRow((title, due) => taskCallbacks.onColumnCreate?.(typedColumn.id, title, due), taskCallbacks.onPickDueForCreate));
  } else if (status === 'todo' && taskCallbacks?.onCreateTask) {
    cardList.appendChild(buildAddTaskRow(taskCallbacks.onCreateTask, taskCallbacks.onPickDueForCreate));
  }

  return col;
}

/** Keep related board work in the parent card that provides its context. */
function appendBoardFamily(
  card: HTMLElement,
  parent: TaskDto,
  allChildren: TaskDto[],
  visibleChildren: TaskDto[],
  columns: ListDto['columns'] | undefined,
  onNavigate: BrowseNavigateCallback,
  callbacks: TaskRowCallbacks | undefined,
): void {
  if (parent.parent) return;
  const canAdd = Boolean(callbacks?.onAddBoardSubtask);
  if (allChildren.length === 0 && !canAdd) return;
  const meta = card.querySelector<HTMLElement>('.task-item__meta');
  if (!meta) return;

  const saved = callbacks?.isBoardSubtasksExpanded?.(parent.id);
  let expanded = saved ?? (parent.status !== 'done' && parent.status !== 'cancelled' && allChildren.length > 0 && allChildren.length <= 3);
  if (allChildren.length) {
    card.classList.add('task-item--family-deck');
    const face = document.createElement('div');
    face.className = 'task-item__family-face';
    while (card.firstChild) face.appendChild(card.firstChild);
    card.appendChild(face);
  }
  if (allChildren.length > 1) card.classList.add('task-item--family-deck-many');
  const previous = meta.querySelector<HTMLElement>('.task-item__family-control');
  const disclosure = document.createElement('button');
  disclosure.type = 'button';
  disclosure.className = 'task-item__family-control task-item__family-disclosure text-caption2';
  if (!allChildren.length) disclosure.classList.add('task-item__family-disclosure--empty');
  disclosure.dataset.boardSubtaskDisclosure = parent.id;
  disclosure.setAttribute('aria-controls', `board-subtasks-${parent.id}`);
  if (previous) previous.replaceWith(disclosure);
  else meta.insertBefore(disclosure, meta.firstChild);

  const panel = document.createElement('section');
  panel.className = 'task-board-family';
  if (allChildren.length) panel.classList.add('task-board-family--has-children');
  if (visibleChildren.length) panel.classList.add('task-board-family--visible-children');
  panel.id = `board-subtasks-${parent.id}`;
  panel.setAttribute('aria-label', `Subtasks for ${parent.title}`);
  card.appendChild(panel);
  const contents = document.createElement('div');
  contents.className = 'task-board-family__contents';
  const chevron = document.createElement('i');
  chevron.className = 'task-item__family-chevron';
  if (allChildren.length) {
    chevron.classList.add('jin-chevron', 'jin-chevron--disclosure');
    chevron.dataset.direction = 'down';
  }
  if (!allChildren.length) chevron.setAttribute('data-lucide', 'plus');
  chevron.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  disclosure.append(chevron, label);

  const updateDisclosure = (): void => {
    const done = allChildren.filter((child) => child.status === 'done').length;
    const count = `${done}/${allChildren.length}`;
    label.textContent = allChildren.length ? `Subtasks ${count}` : 'Add subtask';
    disclosure.setAttribute('aria-label', allChildren.length
      ? `${expanded ? 'Hide' : 'Show'} subtasks for ${parent.title}, ${count} complete`
      : `Add subtask to ${parent.title}`);
    disclosure.classList.toggle('task-item__family-disclosure--expanded', expanded);
  };
  const applyExpandedState = (next: boolean, persist: boolean): void => {
    expanded = next;
    if (persist) callbacks?.onSetBoardSubtasksExpanded?.(parent.id, next);
    panel.inert = !next;
    panel.setAttribute('aria-hidden', String(!next));
    card.classList.toggle('task-item--family-deck-tucked', !next && allChildren.length > 0);
    disclosure.setAttribute('aria-expanded', String(next));
    updateDisclosure();
  };
  disclosure.addEventListener('click', (event) => {
    event.stopPropagation();
    applyExpandedState(!expanded, true);
    if (expanded && allChildren.length === 0) {
      panel.querySelector<HTMLButtonElement>('.task-board-family__add-trigger')?.click();
    } else if (expanded) {
      panel.querySelector<HTMLElement>('[data-board-subtask-toggle], .task-board-family__add-trigger')?.focus();
    }
  });

  if (visibleChildren.length) {
    const list = document.createElement('ul');
    list.className = 'task-board-family__list';
    list.setAttribute('role', 'list');
    for (const [index, child] of visibleChildren.entries()) {
      const row = buildBoardSubtaskRow(parent, child, columns, onNavigate, callbacks);
      // Preserve the paper order even while sheets receive focus: the parent
      // face covers child one, then each preceding sheet covers the next.
      row.style.zIndex = String(visibleChildren.length - index);
      list.appendChild(row);
    }
    contents.appendChild(list);
  } else if (allChildren.length) {
    const filtered = document.createElement('p');
    filtered.className = 'task-board-family__filtered text-caption2';
    filtered.textContent = 'Subtasks are hidden by the current filters.';
    contents.appendChild(filtered);
  }
  if (canAdd && callbacks) contents.appendChild(buildBoardSubtaskComposer(parent, callbacks));
  panel.appendChild(contents);
  applyExpandedState(expanded, false);
}

function buildBoardSubtaskRow(
  parent: TaskDto,
  child: TaskDto,
  columns: ListDto['columns'] | undefined,
  onNavigate: BrowseNavigateCallback,
  callbacks: TaskRowCallbacks | undefined,
): HTMLElement {
  const row = document.createElement('li');
  row.className = 'task-board-family__row';
  row.dataset.taskId = child.id;
  row.dataset.taskStatus = child.status;
  row.addEventListener('click', (event) => {
    const target = event.target as Element;
    if (target.closest('button, select, input, textarea, a')) return;
    if (callbacks?.onSelectBoardSubtask) callbacks.onSelectBoardSubtask(parent.id, child.id);
    else onNavigate('tasks', child.id);
  });
  const sheet = document.createElement('div');
  sheet.className = 'task-board-family__sheet';

  const completion = document.createElement('button');
  completion.dataset.boardSubtaskToggle = child.id;
  configureTaskCompletion(completion, child, (_childId, currentStatus) => {
    if (callbacks?.onToggleBoardSubtask) callbacks.onToggleBoardSubtask(parent.id, child.id, currentStatus);
    else callbacks?.onStatusToggle?.(child.id, currentStatus);
  });
  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'task-board-family__title';
  title.textContent = child.title;
  title.setAttribute('aria-label', `Open subtask ${child.title}`);
  title.addEventListener('click', (event) => {
    event.stopPropagation();
    if (callbacks?.onSelectBoardSubtask) callbacks.onSelectBoardSubtask(parent.id, child.id);
    else onNavigate('tasks', child.id);
  });
  sheet.append(completion, title);

  if (columns?.length) {
    const stage = document.createElement('select');
    stage.className = 'task-board-family__stage form-select';
    stage.dataset.boardSubtaskMove = child.id;
    stage.setAttribute('aria-label', `Move ${child.title} to board stage`);
    for (const column of columns) stage.add(new Option(column.name, column.id));
    const original = child.board_column_id ?? '';
    const hasOriginalStage = columns.some((column) => column.id === original);
    const originalPlacementIsValid = hasOriginalStage && isBoardPlacementValid(child, columns);
    if (!originalPlacementIsValid) stage.add(new Option('Needs placement', ''), 0);
    stage.value = originalPlacementIsValid ? original : '';
    const activeColumn = columns.find((column) => column.id === original);
    if (activeColumn) stage.dataset.columnType = activeColumn.type;
    const stageColor = (activeColumn as (typeof activeColumn & { color?: string | null }) | undefined)?.color;
    if (stageColor) applyJinColor(stage, stageColor, '--tasks-board-stage-color');
    stage.addEventListener('change', (event) => {
      event.stopPropagation();
      const target = stage.value;
      if (!target || (target === original && originalPlacementIsValid) || !callbacks?.onMoveBoardSubtask) return;
      stage.disabled = true;
      Promise.resolve(callbacks.onMoveBoardSubtask(parent.id, child.id, target)).then((moved) => {
        if (moved === false) stage.value = originalPlacementIsValid ? original : '';
        stage.disabled = false;
      }).catch(() => { stage.value = originalPlacementIsValid ? original : ''; stage.disabled = false; });
    });
    sheet.appendChild(stage);
  } else {
    const stage = document.createElement('span');
    stage.className = 'task-board-family__stage-label text-caption2';
    stage.textContent = taskStatusLabel(child.status);
    stage.setAttribute('aria-label', `Current stage ${taskStatusLabel(child.status)}`);
    sheet.appendChild(stage);
  }
  row.appendChild(sheet);
  return row;
}

function buildBoardSubtaskComposer(parent: TaskDto, callbacks: TaskRowCallbacks): HTMLElement {
  const host = document.createElement('div');
  host.className = 'task-board-family__composer';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'task-board-family__add-trigger';
  trigger.textContent = 'Add subtask';
  trigger.setAttribute('aria-label', `Add a subtask to ${parent.title}`);
  const form = document.createElement('form');
  form.className = 'task-board-family__add';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'task-board-family__add-input form-input';
  input.dataset.boardSubtaskAddInput = parent.id;
  input.placeholder = 'Add subtask…';
  input.value = callbacks.getBoardSubtaskDraft?.(parent.id) ?? '';
  input.setAttribute('aria-label', `New subtask for ${parent.title}`);
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'task-board-family__add-submit jin-control jin-control--secondary';
  submit.textContent = 'Add';
  const updateSubmit = (): void => { submit.disabled = !input.value.trim(); };
  input.addEventListener('input', () => { callbacks.onSetBoardSubtaskDraft?.(parent.id, input.value); updateSubmit(); });
  const setOpen = (open: boolean, focus = false): void => {
    form.hidden = !open;
    trigger.hidden = open;
    callbacks.onSetBoardSubtaskComposerOpen?.(parent.id, open);
    if (focus) input.focus();
  };
  trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    setOpen(true, true);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.focus();
  });
  let submitting = false;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const title = input.value.trim();
    if (submitting || !title || !callbacks.onAddBoardSubtask) return;
    submitting = true;
    submit.disabled = true;
    Promise.resolve(callbacks.onAddBoardSubtask(parent.id, title)).then((added) => {
      if (added === false) { submitting = false; updateSubmit(); input.focus(); return; }
      callbacks.onSetBoardSubtaskDraft?.(parent.id, null);
      input.value = '';
      submitting = false;
      updateSubmit();
    }).catch(() => { submitting = false; updateSubmit(); input.focus(); });
  });
  updateSubmit();
  form.append(input, submit);
  // State-aware controllers distinguish a user-closed composer from an
  // absent state entry. Draft-only restoration stays as a compatibility
  // fallback for older callers that cannot provide that state.
  const restoredOpen = callbacks.isBoardSubtaskComposerOpen
    ? callbacks.isBoardSubtaskComposerOpen(parent.id) === true
    : input.value.length > 0;
  form.hidden = !restoredOpen;
  trigger.hidden = restoredOpen;
  host.append(trigger, form);
  return host;
}

// ── Section group helpers ─────────────────────────────────────────────────────

function buildSectionGroup(
  group: TaskGroup,
  templates: TasksTemplates,
  sortMode: string,
  onNavigate: BrowseNavigateCallback,
  taskCallbacks?: TaskRowCallbacks,
  sectionCallbacks?: SectionCallbacks,
  selectedTaskId?: string | null,
  selectedTaskIds?: ReadonlySet<string>,
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'tasks-section-group';
  if (group.sectionId) {
    section.dataset.sectionId = group.sectionId;
    // S8 (AC-S8-01): stashed for sibling-position lookups during drag-reorder
    // (below) — mirrors `li.dataset.listPosition` in lib/lists/render.ts.
    section.dataset.sectionPosition = group.position;
  }

  // ── Header ──
  const header = buildSectionHeader(group, sectionCallbacks);
  section.appendChild(header);

  // ── S8: drag-to-reorder (AC-S8-01) ────────────────────────────────────────
  // Named sections only — the "No Section" bucket (sectionId === null) is
  // never draggable, the same way Inbox is pinned first in the lists rail.
  if (group.sectionId !== null && sectionCallbacks?.onReorderSection) {
    wireSectionReorderDrag(header, section, group.sectionId, group.position, sectionCallbacks.onReorderSection);
  }

  // ── Task list ──
  // S7: role="listbox" + aria-multiselectable pairs with buildTaskItem's
  // role="option" on each row (Approach: correct ARIA for a multi-selectable
  // list, not a fake click-handler-on-a-div).
  const ul = document.createElement('ul');
  ul.className = 'browse-list tasks-section-group__list';
  ul.setAttribute('role', 'listbox');
  ul.setAttribute('aria-multiselectable', 'true');
  ul.setAttribute('aria-label', `${group.sectionName} tasks`);
  const expanded = sectionCallbacks?.isSectionExpanded?.(group.sectionId) ?? true;
  if (!expanded) {
    ul.dataset.collapsed = 'true';
    ul.classList.add('hidden');
  }

  // S6 (AC-S6-13): a section group is always a list-scope, list-view render —
  // children nest directly beneath their parent, never also as top-level rows.
  const sorted = sortTasksForMode(group.tasks, sortMode);
  appendTasksWithNesting(ul, sorted, templates, onNavigate, taskCallbacks, selectedTaskId, selectedTaskIds);

  // Add-task row at bottom of each section group.
  if (taskCallbacks?.onCreateTask) {
    const sectionCreate = sectionCallbacks?.onCreateTaskInSection;
    ul.appendChild(buildAddTaskRow(
      taskCallbacks.onCreateTask,
      taskCallbacks.onPickDueForCreate,
      sectionCreate ? {
        sectionId: group.sectionId,
        initialDraft: sectionCallbacks?.getSectionTaskDraft?.(group.sectionId),
        isPending: (draft) => sectionCallbacks?.isSectionCreatePending?.(group.sectionId, draft) ?? false,
        onDraftChange: (value) => sectionCallbacks?.onSetSectionTaskDraft?.(group.sectionId, value),
        onSubmit: sectionCreate
          ? (title, due, draft) => sectionCreate(group.sectionId, title, due, draft)
          : undefined,
      } : undefined,
    ));
  }

  section.appendChild(ul);
  return section;
}

/**
 * wireSectionReorderDrag — S8 (AC-S8-01): wire the previously-dead
 * `reorderSection(listId, sectionId, position)` bridge call. Drag starts from
 * the section HEADER only (not the whole `<section>`, which also contains
 * draggable task items — nesting two independently-draggable elements would
 * make the browser pick whichever is closest to the pointer, which is
 * already the task item when the drag starts on a row; scoping to the header
 * keeps the two DnD affordances from ever competing). Drop computes a fresh
 * `between()` rank key from the hover-half (top vs bottom) of the TARGET
 * section, exactly mirroring `buildListRow`'s drag-reorder in
 * lib/lists/render.ts (AC-S5-08).
 */
function wireSectionReorderDrag(
  header: HTMLElement,
  section: HTMLElement,
  sectionId: string,
  position: string,
  onReorderSection: (sectionId: string, position: string) => void,
): void {
  header.draggable = true;
  header.classList.add('tasks-section-group__header--draggable');

  const clearTarget = () => {
    for (const sibling of Array.from(section.parentElement?.children ?? [])) {
      sibling.classList.remove('tasks-section-group--drop-above', 'tasks-section-group--drop-below');
    }
  };

  header.addEventListener('dragstart', (e: DragEvent) => {
    guardNativeDrag(header);
    if (e.dataTransfer) {
      e.dataTransfer.setData('application/x-jin-section-id', sectionId);
      e.dataTransfer.effectAllowed = 'move';
    }
    header.classList.add('tasks-section-group__header--dragging');
  });

  header.addEventListener('dragend', () => {
    header.classList.remove('tasks-section-group__header--dragging');
    clearTarget();
  });

  header.addEventListener('dragover', (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes('application/x-jin-section-id')) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const rect = section.getBoundingClientRect();
    const above = e.clientY < rect.top + rect.height / 2;
    const targetClass = above ? 'tasks-section-group--drop-above' : 'tasks-section-group--drop-below';
    if (!section.classList.contains(targetClass)) {
      clearTarget();
      section.classList.add(targetClass);
    }
  });

  header.addEventListener('dragleave', (e: DragEvent) => {
    if (e.relatedTarget instanceof Node && header.contains(e.relatedTarget)) return;
    clearTarget();
  });

  header.addEventListener('drop', (e: DragEvent) => {
    clearTarget();
    const draggedId = e.dataTransfer?.getData('application/x-jin-section-id') ?? '';
    if (!draggedId) return;
    e.preventDefault();
    if (draggedId === sectionId) return;

    const container = section.parentElement;
    const siblings = Array.from(
      container?.querySelectorAll<HTMLElement>('.tasks-section-group[data-section-id]') ?? [],
    );
    const idx = siblings.indexOf(section);

    const rect = section.getBoundingClientRect();
    const isAbove = e.clientY < rect.top + rect.height / 2;

    let abovePos: string | null;
    let belowPos: string | null;
    if (isAbove) {
      const prevSibling = siblings[idx - 1];
      abovePos = prevSibling?.dataset.sectionPosition ?? null;
      belowPos = position;
    } else {
      abovePos = position;
      const nextSibling = siblings[idx + 1];
      belowPos = nextSibling?.dataset.sectionPosition ?? null;
    }

    const newPosition = between(abovePos, belowPos);
    onReorderSection(draggedId, newPosition);
  });
}

/**
 * buildSectionHeader — the List view's section-group header (name, count,
 * collapse toggle, rename, delete). S4: the board no longer groups by
 * section at all (it is Kanban by TaskStatus now — see buildStatusColumn
 * above), so the retired `'board'` mode branch this function used to carry
 * is gone; this is a LIST-VIEW-ONLY helper now.
 */
function buildSectionHeader(
  group: TaskGroup,
  callbacks: SectionCallbacks | undefined,
): HTMLElement {
  const header = document.createElement('div');
  header.className = 'tasks-section-group__header';

  // Collapse toggle.
  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'tasks-section-group__toggle tap-target';
  const initiallyExpanded = callbacks?.isSectionExpanded?.(group.sectionId) ?? true;
  toggleBtn.setAttribute('aria-label', `${initiallyExpanded ? 'Collapse' : 'Expand'} ${group.sectionName} section`);
  toggleBtn.setAttribute('aria-expanded', String(initiallyExpanded));

  const chevron = document.createElement('span');
  chevron.className = 'jin-chevron jin-chevron--disclosure';
  chevron.dataset.direction = 'down';
  chevron.setAttribute('aria-hidden', 'true');
  toggleBtn.appendChild(chevron);

  toggleBtn.addEventListener('click', () => {
    const sectionEl = header.closest('.tasks-section-group');
    const listEl = sectionEl?.querySelector('.tasks-section-group__list') as HTMLElement | null;
    if (listEl) {
      const collapsed = listEl.dataset.collapsed === 'true';
      listEl.dataset.collapsed = collapsed ? 'false' : 'true';
      listEl.classList.toggle('hidden', !collapsed ? true : false);
      toggleBtn.setAttribute('aria-expanded', collapsed ? 'true' : 'false');
      toggleBtn.setAttribute('aria-label', `${collapsed ? 'Collapse' : 'Expand'} ${group.sectionName} section`);
      callbacks?.onSetSectionExpanded?.(group.sectionId, collapsed);
      const root = sectionEl?.parentElement as HTMLElement | null;
      if (root) ensureRovingTabStop(root);
    }
  });
  header.appendChild(toggleBtn);

  // Section name (double-click to rename).
  const nameEl = document.createElement('span');
  nameEl.className = 'tasks-section-group__name text-subheadline';
  nameEl.textContent = group.sectionName;

  if (group.sectionId !== null && callbacks?.onRenameSection) {
    const onRenameSection = callbacks.onRenameSection;
    const sectionId = group.sectionId;
    nameEl.setAttribute('title', 'Double-click to rename');

    nameEl.addEventListener('dblclick', () => {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'tasks-section-group__rename-input';
      input.value = nameEl.textContent ?? '';
      input.setAttribute('aria-label', `Rename section ${group.sectionName}`);

      const commitRename = () => {
        const newName = input.value.trim();
        if (newName && newName !== group.sectionName) {
          onRenameSection(sectionId, newName);
        }
        if (input.parentNode) input.replaceWith(nameEl);
      };
      const cancelRename = () => {
        if (input.parentNode) input.replaceWith(nameEl);
      };

      input.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
        if (e.key === 'Escape') { e.preventDefault(); cancelRename(); }
      });
      input.addEventListener('blur', commitRename);

      nameEl.replaceWith(input);
      input.focus();
      input.select();
    });
  }
  header.appendChild(nameEl);

  // Task count badge.
  const countEl = document.createElement('span');
  countEl.className = 'tasks-section-group__count text-caption2';
  countEl.textContent = String(group.tasks.length);
  countEl.setAttribute('aria-label', `${group.tasks.length} tasks`);
  header.appendChild(countEl);

  // Delete button (named sections only).
  if (group.sectionId !== null && callbacks?.onDeleteSection) {
    const onDeleteSection = callbacks.onDeleteSection;
    const sectionId = group.sectionId;

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'tasks-section-group__delete-btn tap-target';
    deleteBtn.setAttribute('aria-label', `Delete section "${group.sectionName}"`);

    const deleteIcon = document.createElement('i');
    deleteIcon.setAttribute('data-lucide', 'trash-2');
    deleteIcon.setAttribute('aria-hidden', 'true');
    deleteBtn.appendChild(deleteIcon);

    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onDeleteSection(sectionId, group.sectionName);
    });
    header.appendChild(deleteBtn);
  }

  return header;
}

export function buildAddSectionRow(onAddSection: () => void): HTMLElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tasks-section-group__add-section-btn tap-target';
  btn.setAttribute('aria-label', 'Add section');

  const icon = document.createElement('i');
  icon.setAttribute('data-lucide', 'plus');
  icon.setAttribute('aria-hidden', 'true');
  btn.appendChild(icon);

  const label = document.createElement('span');
  label.textContent = 'Add Section';
  btn.appendChild(label);

  btn.addEventListener('click', () => onAddSection());
  return btn;
}

// ── Detail rendering ──────────────────────────────────────────────────────────

/**
 * renderTaskPane — populate the task DETAIL PANE (S3: `renderTaskDetail` ->
 * `renderTaskPane`). This is now the ONLY task editor (Approach §2) — it
 * renders BESIDE the list (never a page swap, never a modal) and carries
 * every affordance the two retired editors had between them, plus the one
 * the old page-swap detail never had: Delete (AC-S3-07).
 *
 * Renders:
 *   - A pane header: Delete + Close (X) — AC-S3-07 / AC-S3-09.
 *   - Title (editable on click)
 *   - Body (textarea, editable)
 *   - Status (glyph + label + color — color is supplementary)
 *   - Priority (glyph + label)
 *   - Due date
 *   - List name
 *   - Backlinks (navigable) — AC-S3-10
 *   - Promote-to-event action — AC-S3-11
 */
export function renderTaskPane(
  el: TasksViewElements,
  templates: TasksTemplates,
  task: TaskDto,
  onNavigate: BrowseNavigateCallback,
  onPromote?: (taskId: string) => void,
  onSaveReminders?: (taskId: string, reminders: Array<{ kind: string; value: string }>) => void,
  detailCallbacks?: TaskDetailCallbacks,
  onClose?: () => void,
  onDeleteRequest?: (taskId: string, taskTitle: string) => void,
): void {
  el.detailContent.innerHTML = '';

  // ── Pane header: task identity + Delete + Close (S3) ────────────────────
  let paneHeader: HTMLDivElement | null = null;
  if (onClose || onDeleteRequest) {
    paneHeader = document.createElement('div');
    paneHeader.className = 'tasks-detail-pane__header';

    const contextHost = document.createElement('span');
    contextHost.className = 'tasks-detail-context-trigger-host';
    contextHost.dataset.sidebarContextAnchor = 'tasks-detail';
    paneHeader.appendChild(contextHost);

    const actions = document.createElement('div');
    actions.className = 'tasks-detail-pane__header-actions';
    actions.setAttribute('role', 'group');
    actions.setAttribute('aria-label', 'Task actions');

    if (onDeleteRequest) {
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'tasks-detail-pane__delete-btn jin-control jin-control--icon tap-target';
      deleteBtn.setAttribute('aria-label', `Delete "${task.title}"`);
      const deleteIcon = document.createElement('i');
      deleteIcon.setAttribute('data-lucide', 'trash-2');
      deleteIcon.setAttribute('aria-hidden', 'true');
      deleteBtn.appendChild(deleteIcon);
      deleteBtn.addEventListener('click', () => onDeleteRequest(task.id, task.title));
      actions.appendChild(deleteBtn);
    }

    if (onClose) {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'tasks-detail-pane__close-btn jin-control jin-control--icon tap-target';
      closeBtn.setAttribute('aria-label', 'Close task details');
      const closeIcon = document.createElement('i');
      closeIcon.setAttribute('data-lucide', 'x');
      closeIcon.setAttribute('aria-hidden', 'true');
      closeBtn.appendChild(closeIcon);
      closeBtn.addEventListener('click', () => onClose());
      actions.appendChild(closeBtn);
    }

    paneHeader.appendChild(actions);
  }

  // ── Title ─────────────────────────────────────────────────────────────────
  const titleEl = document.createElement('h2');
  titleEl.className = 'browse-detail__title text-title2';
  titleEl.textContent = task.title;

  // Wire title editability: blur/Enter auto-save (ITEM 5; S3 — the only editor)
  if (detailCallbacks?.onSaveTitle) {
    titleEl.setAttribute('contenteditable', 'true');
    titleEl.setAttribute('aria-label', 'Task title (editable)');
    titleEl.classList.add('task-detail__title-editable');

    if (detailCallbacks?.onSaveTitle) {
      const origTitle = task.title;
      const onSaveTitle = detailCallbacks.onSaveTitle;
      const commitTitle = () => {
        const newTitle = (titleEl.textContent ?? '').trim();
        if (newTitle && newTitle !== origTitle) {
          void onSaveTitle(task.id, newTitle);
        }
      };
      titleEl.addEventListener('blur', commitTitle);
      titleEl.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter') { e.preventDefault(); commitTitle(); titleEl.blur(); }
        if (e.key === 'Escape') { titleEl.textContent = origTitle; titleEl.blur(); }
      });
    }
  }

  if (paneHeader) {
    paneHeader.insertBefore(titleEl, paneHeader.querySelector('.tasks-detail-pane__header-actions'));
    el.detailContent.appendChild(paneHeader);
  } else {
    el.detailContent.appendChild(titleEl);
  }

  // ── Body (P1) ────────────────────────────────────────────────────────────
  const bodySection = document.createElement('section');
  bodySection.className = 'task-detail__body-section';

  const bodyLabel = document.createElement('label');
  bodyLabel.className = 'form-label task-detail__section-heading';
  bodyLabel.id = `task-notes-label-${task.id}`;
  bodyLabel.setAttribute('for', `task-body-${task.id}`);
  const notesIcon = document.createElement('i');
  notesIcon.setAttribute('data-lucide', 'file-text');
  notesIcon.setAttribute('aria-hidden', 'true');
  const notesCopy = document.createElement('span');
  notesCopy.textContent = 'Notes';
  bodyLabel.append(notesIcon, notesCopy);
  bodySection.appendChild(bodyLabel);

  const bodyEl = document.createElement('textarea');
  bodyEl.id = `task-body-${task.id}`;
  bodyEl.className = 'task-detail__body form-input';
  bodyEl.value = task.body ?? '';
  bodyEl.placeholder = 'Add a description…';
  bodyEl.setAttribute('aria-label', 'Task notes (body)');
  bodySection.setAttribute('aria-labelledby', bodyLabel.id);
  bodyEl.rows = 2;

  // CSS `field-sizing: content` lets this writing surface reflow when the
  // inspector width or text scale changes, without retaining stale inline
  // heights across a refresh.

  if (detailCallbacks?.onSaveBody) {
    const origBody = task.body ?? '';
    const onSaveBody = detailCallbacks.onSaveBody;
    bodyEl.addEventListener('blur', () => {
      if (bodyEl.value !== origBody) {
        void onSaveBody(task.id, bodyEl.value);
      }
    });
  }

  bodySection.appendChild(bodyEl);
  el.detailContent.appendChild(bodySection);

  // ── ITEM 5: Editable fields (status / priority / due / list / section / tags) ──
  // S6: extract resolver lists before the if/else so both branches can display names.
  // When detailCallbacks is undefined (read-only path), resolverLists is [] and
  // listNameById falls back to the raw id (acceptable — controller always provides callbacks).
  const resolverLists = detailCallbacks?.availableLists ?? [];

  if (detailCallbacks) {
    el.detailContent.appendChild(buildDetailFields(task, detailCallbacks));
  } else {
    // ── Read-only meta (status badge + priority badge) ─────────────────────
    const metaEl = document.createElement('div');
    metaEl.className = 'browse-detail__meta';

    const statusEl = document.createElement('span');
    statusEl.className = 'browse-status-badge task-detail__status jin-badge';
    statusEl.setAttribute('role', 'img');
    const sLabel = taskStatusLabel(task.status);
    statusEl.setAttribute('aria-label', `Status: ${sLabel}`);
    statusEl.dataset.taskStatus = task.status.toLowerCase();

    const statusIconEl = document.createElement('i');
    statusIconEl.className = 'task-detail__status-icon';
    statusIconEl.setAttribute('data-lucide', taskStatusGlyph(task.status));
    statusIconEl.setAttribute('aria-hidden', 'true');

    const statusLabelEl = document.createElement('span');
    statusLabelEl.className = 'task-detail__status-label';
    statusLabelEl.textContent = sLabel;

    statusEl.appendChild(statusIconEl);
    statusEl.appendChild(statusLabelEl);
    metaEl.appendChild(statusEl);

    const priorityEl = document.createElement('span');
    priorityEl.className = 'browse-status-badge task-detail__priority jin-badge';
    priorityEl.setAttribute('role', 'img');
    const pLabel = taskPriorityLabel(task.priority);
    priorityEl.setAttribute('aria-label', `Priority: ${pLabel}`);

    const priorityIconEl = document.createElement('i');
    priorityIconEl.className = 'task-detail__priority-icon';
    const pGlyph = taskPriorityGlyph(task.priority);
    if (pGlyph) {
      priorityIconEl.textContent = pGlyph;
      priorityIconEl.setAttribute('data-priority', task.priority.toLowerCase());
    } else {
      priorityIconEl.style.display = 'none';
    }
    priorityIconEl.setAttribute('aria-hidden', 'true');

    const priorityLabelEl = document.createElement('span');
    priorityLabelEl.className = 'task-detail__priority-label';
    priorityLabelEl.textContent = pLabel;

    priorityEl.appendChild(priorityIconEl);
    priorityEl.appendChild(priorityLabelEl);
    metaEl.appendChild(priorityEl);

    el.detailContent.appendChild(metaEl);

    // ── Read-only Due date + list ──────────────────────────────────────────
    const dueEl = document.createElement('p');
    dueEl.className = 'task-detail__due text-callout';
    dueEl.setAttribute('aria-label', `Due: ${formatTaskDue(task.due)}`);

    const dueLabelEl = document.createElement('span');
    dueLabelEl.className = 'task-detail__due-label';
    dueLabelEl.textContent = 'Due: ';

    const dueValueEl = document.createElement('span');
    dueValueEl.className = 'task-detail__due-value';
    dueValueEl.textContent = formatTaskDue(task.due);

    dueEl.appendChild(dueLabelEl);
    dueEl.appendChild(dueValueEl);
    el.detailContent.appendChild(dueEl);
    if (task.recurrence) {
      const repeatEl = document.createElement('p');
      repeatEl.className = 'task-detail__due text-callout';
      repeatEl.setAttribute('aria-label', 'Repeats');
      repeatEl.textContent = `Repeats: ${task.recurrence.frequency}${task.recurrence.mode === 'completion' ? ' after completion' : ''}`;
      el.detailContent.appendChild(repeatEl);
    }

    const listEl = document.createElement('p');
    listEl.className = 'task-detail__list text-callout';
    // S6: resolve id → display name; falls back to the id if unknown.
    listEl.setAttribute('aria-label', `List: ${listNameById(resolverLists, task.list)}`);

    const listLabelEl = document.createElement('span');
    listLabelEl.className = 'task-detail__list-label';
    listLabelEl.textContent = 'List: ';

    const listValueEl = document.createElement('span');
    listValueEl.className = 'task-detail__list-value';
    // S6: display name, not the raw id.
    listValueEl.textContent = listNameById(resolverLists, task.list);

    listEl.appendChild(listLabelEl);
    listEl.appendChild(listValueEl);
    el.detailContent.appendChild(listEl);
  } // end else (read-only path)

  // ── Promote to Event action ───────────────────────────────────────────────
  if (onPromote) {
    const actionsEl = document.createElement('div');
    actionsEl.className = 'browse-detail__actions';

    const promoteBtn = document.createElement('button');
    promoteBtn.type = 'button';
    promoteBtn.className = 'task-promote-btn jin-control jin-control--secondary jin-control--icon-label tap-target';
    promoteBtn.setAttribute('aria-label', `Schedule time for "${task.title}"`);
    promoteBtn.dataset.taskId = task.id;

    const promoteIcon = document.createElement('i');
    promoteIcon.setAttribute('data-lucide', 'calendar-plus');
    promoteIcon.setAttribute('aria-hidden', 'true');

    const promoteLabelEl = document.createElement('span');
    promoteLabelEl.className = 'jin-control__label';
    promoteLabelEl.textContent = 'Schedule time';

    promoteBtn.appendChild(promoteIcon);
    promoteBtn.appendChild(promoteLabelEl);
    promoteBtn.addEventListener('click', () => onPromote(task.id));

    actionsEl.appendChild(promoteBtn);
    el.detailContent.appendChild(actionsEl);
  }

  // ── P10 — Reminder chips / editor ────────────────────────────────────────
  if (onSaveReminders) {
    const reminders = task.reminders ?? [];
    const reminderEditorEl = buildReminderEditor(task.id, reminders, onSaveReminders);
    el.detailContent.appendChild(reminderEditorEl);
  } else if ((task.reminders ?? []).length > 0) {
    // Read-only view (no save callback): show chips without remove buttons.
    const chipsEl = buildReminderChips(task.reminders ?? []);
    if (chipsEl) el.detailContent.appendChild(chipsEl);
  }

  if ((task.completion_history?.length ?? 0) > 0) {
    const history = document.createElement('section');
    history.className = 'task-detail__reminders';
    const heading = document.createElement('h3'); heading.textContent = 'Routine history';
    const list = document.createElement('ul');
    for (const entry of task.completion_history ?? []) {
      const item = document.createElement('li');
      const completed = new Date(entry.completed_at);
      const due = typeof entry.due === 'string' ? formatTaskDue(entry.due) : String(entry.due);
      const time = document.createElement('time'); time.dateTime = entry.completed_at;
      time.textContent = Number.isNaN(completed.valueOf()) ? entry.completed_at : completed.toLocaleString();
      item.append(`Occurrence ${entry.sequence} · due ${due} · completed `, time);
      list.appendChild(item);
    }
    history.append(heading, list); el.detailContent.appendChild(history);
  }

  // ── S6 — Subtasks section (Approach §6 action plan item 6) ───────────────
  // Hidden when `task` is ITSELF a subtask — depth is capped at one, so a
  // subtask can never have children of its own.
  if (!task.parent && detailCallbacks) {
    const hasAnySubtaskAffordance =
      detailCallbacks.onAddSubtask || (detailCallbacks.subtasks ?? []).length > 0;
    if (hasAnySubtaskAffordance) {
      el.detailContent.appendChild(buildSubtasksSection(task, detailCallbacks, onNavigate));
    }
  }

  // ── Backlinks (e.g. derived event "has-event") ────────────────────────────
  if (task.backlinks.length > 0) {
    const backlinksSection = buildTaskBacklinksSection(task.backlinks, templates, onNavigate);
    el.detailContent.appendChild(backlinksSection);
  }

  // Place the already wired controls in reading order. Moving nodes preserves
  // their listeners, pending edits, and the controller's draft ownership.
  const existing = Array.from(el.detailContent.children);
  const layout = document.createElement('div');
  layout.className = 'task-detail__layout';
  const main = document.createElement('div');
  main.className = 'task-detail__main';

  const header = existing.find((node) => node.classList.contains('tasks-detail-pane__header'));
  if (header) main.appendChild(header);

  // The title belongs to the inspector header when it has close/delete actions.
  // Look through that header as well as the legacy direct-child location before
  // assembling the completion/context row; otherwise moving the title into the
  // header silently removes completion from an editable task detail.
  const title = header?.querySelector('.browse-detail__title')
    ?? existing.find((node) => node.classList.contains('browse-detail__title'));
  if (title) {
    const titleRow = document.createElement('div');
    titleRow.className = 'task-detail__title-row';
    if (detailCallbacks?.onSaveStatus) {
      const completion = document.createElement('button');
      configureTaskCompletion(completion, task, (_taskId, currentStatus) => {
        void detailCallbacks.onSaveStatus?.(task.id, currentStatus === 'done' ? 'todo' : 'done');
      });
      titleRow.appendChild(completion);
    }
    const titleCopy = document.createElement('div');
    titleCopy.className = 'task-detail__title-copy';
    titleCopy.appendChild(title);
    const context = document.createElement('p');
    context.className = 'task-detail__context text-footnote';
    context.textContent = `${listNameById(resolverLists, task.list)} · ${taskStatusLabel(task.status)}`;
    titleCopy.appendChild(context);
    titleRow.appendChild(titleCopy);
    if (header) {
      header.insertBefore(titleRow, header.querySelector('.tasks-detail-pane__header-actions'));
    } else {
      main.appendChild(titleRow);
    }
  }

  const appendKind = (kind: string) => {
    const node = existing.find((item) => item.classList.contains(kind));
    if (node) main.appendChild(node);
  };
  appendKind('task-detail__body-section');
  // Children are work, not configuration: keep them next to the note a
  // person is using to plan the task, before timing and organization fields.
  appendKind('task-detail__subtasks');
  const fields = existing.find((node) => node.classList.contains('task-detail__fields'));
  const reminders = existing.find((node) => node.classList.contains('task-detail__reminders'));
  const timing = fields?.querySelector('.task-detail__field-group--timing');
  if (timing && reminders) timing.appendChild(reminders);
  if (fields) main.appendChild(fields);
  else {
    appendKind('browse-detail__meta');
    appendKind('task-detail__due');
    appendKind('task-detail__list');
    if (reminders) main.appendChild(reminders);
  }
  appendKind('browse-detail__backlinks');
  appendKind('browse-detail__actions');
  for (const node of existing) {
    if (node !== title && !main.contains(node)) main.appendChild(node);
  }

  layout.append(main);
  el.detailContent.replaceChildren(layout);
}

// ── S7 — bulk panel (Approach: "With ≥2 selected, the pane switches to a
// bulk panel") ────────────────────────────────────────────────────────────

/**
 * Callbacks for the S7 bulk panel. All optional; a callback's control is
 * simply not rendered when its callback is omitted (same "omit to skip"
 * convention as `TaskDetailCallbacks`).
 */
export interface BulkPanelCallbacks {
  /** Set status for every selected task. Only ever called with a value from `statusOptions` (AC-S7-02's intersection). */
  onSetStatus?: (status: string) => void;
  /** Move every selected task to a different list. */
  onMoveToList?: (listId: string) => void;
  /** Delete every selected task (controller opens its own confirm dialog first). */
  onDelete?: () => void;
  /** Clear the selection entirely (closes the bulk panel). */
  onClearSelection?: () => void;
}

/**
 * renderBulkPanel — populate the detail pane with the bulk-op panel instead
 * of a single task's fields (S7 action plan item 2). `statusOptions` MUST be
 * the INTERSECTION of `legalNextStatuses` across the whole selection
 * (`intersectLegalNextStatuses`, lib/tasks/bulk.ts) — this function does not
 * compute it; it only ever renders whatever it is given, so the honesty
 * guarantee lives entirely in the caller (AC-S7-02).
 *
 * No innerHTML — createElement + textContent only, same convention as the
 * rest of this module.
 */
export function renderBulkPanel(
  el: TasksViewElements,
  count: number,
  statusOptions: string[],
  availableLists: Array<{ id: string; name: string }>,
  callbacks: BulkPanelCallbacks,
): void {
  el.detailContent.innerHTML = '';

  const panel = document.createElement('div');
  panel.className = 'tasks-bulk-panel';
  panel.setAttribute('aria-label', `${count} tasks selected`);

  // ── Header: "N tasks selected" + clear ────────────────────────────────────
  const header = document.createElement('div');
  header.className = 'tasks-bulk-panel__header';

  const heading = document.createElement('h2');
  heading.className = 'tasks-bulk-panel__title text-title2';
  heading.textContent = `${count} tasks selected`;
  header.appendChild(heading);

  if (callbacks.onClearSelection) {
    const onClearSelection = callbacks.onClearSelection;
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'tasks-bulk-panel__clear-btn tap-target';
    clearBtn.setAttribute('aria-label', 'Clear selection');
    const clearIcon = document.createElement('i');
    clearIcon.setAttribute('data-lucide', 'x');
    clearIcon.setAttribute('aria-hidden', 'true');
    clearBtn.appendChild(clearIcon);
    clearBtn.addEventListener('click', () => onClearSelection());
    header.appendChild(clearBtn);
  }
  panel.appendChild(header);

  // ── Set status — offers ONLY the intersection (AC-S7-02) ─────────────────
  if (callbacks.onSetStatus) {
    const onSetStatus = callbacks.onSetStatus;
    const row = buildFieldRow('Set status');
    if (statusOptions.length === 0) {
      const note = document.createElement('p');
      note.className = 'tasks-bulk-panel__note text-footnote';
      note.textContent = 'No status change is valid for every selected task.';
      row.appendChild(note);
    } else {
      const sel = document.createElement('select');
      sel.className = 'tasks-bulk-panel__status-select form-select';
      sel.setAttribute('aria-label', 'Set status for selected tasks');

      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Choose…';
      placeholder.selected = true;
      placeholder.disabled = true;
      sel.appendChild(placeholder);

      for (const status of statusOptions) {
        const opt = document.createElement('option');
        opt.value = status;
        opt.textContent = taskStatusLabel(status);
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        if (sel.value) onSetStatus(sel.value);
      });
      row.appendChild(sel);
    }
    panel.appendChild(row);
  }

  // ── Move to list ───────────────────────────────────────────────────────────
  if (callbacks.onMoveToList && availableLists.length > 0) {
    const onMoveToList = callbacks.onMoveToList;
    const row = buildFieldRow('Move to list');
    const sel = document.createElement('select');
    sel.className = 'tasks-bulk-panel__list-select form-select';
    sel.setAttribute('aria-label', 'Move selected tasks to list');

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose…';
    placeholder.selected = true;
    placeholder.disabled = true;
    sel.appendChild(placeholder);

    for (const l of availableLists) {
      const opt = document.createElement('option');
      opt.value = l.id;
      opt.textContent = l.name;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => {
      if (sel.value) onMoveToList(sel.value);
    });
    row.appendChild(sel);
    panel.appendChild(row);
  }

  // ── Delete ─────────────────────────────────────────────────────────────────
  if (callbacks.onDelete) {
    const onDelete = callbacks.onDelete;
    const actions = document.createElement('div');
    actions.className = 'tasks-bulk-panel__actions';

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'tasks-bulk-panel__delete-btn btn-danger tap-target';
    deleteBtn.setAttribute('aria-label', `Delete ${count} tasks`);
    const deleteIcon = document.createElement('i');
    deleteIcon.setAttribute('data-lucide', 'trash-2');
    deleteIcon.setAttribute('aria-hidden', 'true');
    deleteBtn.appendChild(deleteIcon);
    const deleteLabel = document.createElement('span');
    deleteLabel.textContent = 'Delete';
    deleteBtn.appendChild(deleteLabel);
    deleteBtn.addEventListener('click', () => onDelete());

    actions.appendChild(deleteBtn);
    panel.appendChild(actions);
  }

  el.detailContent.appendChild(panel);
}

/**
 * buildSubtasksSection — S6: the pane's Subtasks section (Approach §6 action
 * plan item 6). Renders each direct child as a compact row (status toggle,
 * title — click selects it in the pane, delete) plus a deliberate inline composer.
 * Not the shared `buildTaskItem` (that renderer is list/board-item shaped;
 * this is a lightweight, pane-scoped list) — no innerHTML, createElement +
 * textContent only.
 */
function buildSubtasksSection(
  task: TaskDto,
  cbs: TaskDetailCallbacks,
  onNavigate: BrowseNavigateCallback,
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'task-detail__subtasks';
  section.setAttribute('aria-label', 'Subtasks');
  section.addEventListener('jin:subtask-draft', (event) => {
    const input = section.querySelector<HTMLInputElement>('.task-detail__subtask-add-input');
    if (!input || input.value) return;
    input.value = (event as CustomEvent<string>).detail;
    const form = section.querySelector<HTMLElement>('.task-detail__subtask-add');
    const trigger = section.querySelector<HTMLElement>('.task-detail__subtask-add-trigger');
    if (form) form.hidden = false;
    if (trigger) trigger.hidden = true;
  });

  const heading = document.createElement('h3');
  heading.className = 'task-detail__subtasks-heading task-detail__section-heading text-subheadline';
  const subtaskIcon = document.createElement('i');
  subtaskIcon.setAttribute('data-lucide', 'list-todo');
  subtaskIcon.setAttribute('aria-hidden', 'true');
  const subtaskCopy = document.createElement('span');
  subtaskCopy.textContent = 'Subtasks';
  heading.append(subtaskIcon, subtaskCopy);
  section.appendChild(heading);

  const subtasks = cbs.subtasks ?? [];
  section.addEventListener('jin:subtask-update', (event) => {
    const detail = (event as CustomEvent<{ task?: TaskDto; id?: string; status?: string; remove?: boolean; replaceId?: string }>).detail;
    const id = detail.task?.id ?? detail.id;
    let list = section.querySelector<HTMLUListElement>('.task-detail__subtasks-list');
    if (detail.task && detail.replaceId) {
      const index = subtasks.findIndex((item) => item.id === detail.replaceId);
      const pending = Array.from(list?.children ?? []).find((node) => (node as HTMLElement).dataset.taskId === detail.replaceId);
      if (index >= 0 && pending) {
        subtasks[index] = detail.task;
        pending.replaceWith(buildSubtaskRow(detail.task, cbs, onNavigate));
        return;
      }
    }
    const row = Array.from(list?.children ?? []).find((node) => (node as HTMLElement).dataset.taskId === id) as HTMLElement | undefined;
    if (detail.remove) {
      row?.remove();
      const index = subtasks.findIndex((item) => item.id === id);
      if (index >= 0) subtasks.splice(index, 1);
      return;
    }
    if (detail.task && !row) {
      if (!list) {
        list = document.createElement('ul');
        list.className = 'task-detail__subtasks-list';
        list.setAttribute('role', 'list');
        section.insertBefore(list, section.querySelector('.task-detail__subtask-add-trigger'));
      }
      subtasks.push(detail.task);
      const added = buildSubtaskRow(detail.task, cbs, onNavigate);
      if (detail.task.id.startsWith('pending-child-')) { added.inert = true; added.setAttribute('aria-busy', 'true'); }
      list.appendChild(added);
    }
    if (row && detail.status) {
      const task = subtasks.find((item) => item.id === id);
      if (task) task.status = detail.status;
      row.dataset.taskStatus = detail.status;
      const button = row.querySelector<HTMLButtonElement>('.task-completion');
      if (button) {
        button.setAttribute('aria-checked', String(detail.status === 'done'));
        button.setAttribute('aria-label', detail.status === 'done' ? `Reopen "${task?.title ?? ''}"` : `Mark "${task?.title ?? ''}" as done`);
      }
    }
  });
  if (subtasks.length > 0) {
    const list = document.createElement('ul');
    list.className = 'task-detail__subtasks-list';
    list.setAttribute('role', 'list');
    for (const sub of subtasks) {
      list.appendChild(buildSubtaskRow(sub, cbs, onNavigate));
    }
    section.appendChild(list);
  }

  if (cbs.onAddSubtask) {
    const onAddSubtask = cbs.onAddSubtask;
    const addTrigger = document.createElement('button');
    addTrigger.type = 'button';
    addTrigger.className = 'task-detail__subtask-add-trigger';
    addTrigger.textContent = 'Add subtask';

    const addRow = document.createElement('form');
    addRow.className = 'task-detail__subtask-add';
    addRow.noValidate = true;
    addRow.hidden = true;

    const error = document.createElement('p');
    error.className = 'task-detail__subtask-add-error';
    error.id = `subtask-add-error-${task.id}`;
    error.setAttribute('role', 'status');
    error.hidden = true;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'task-detail__subtask-add-input form-input';
    input.placeholder = 'Add subtask…';
    input.setAttribute('aria-label', 'New subtask title');
    input.setAttribute('aria-describedby', error.id);

    const actions = document.createElement('div');
    actions.className = 'task-detail__subtask-add-actions';
    const addButton = document.createElement('button');
    addButton.type = 'submit';
    addButton.className = 'task-detail__subtask-add-submit jin-control jin-control--primary';
    addButton.textContent = 'Add';
    const cancelButton = document.createElement('button');
    cancelButton.type = 'button';
    cancelButton.className = 'task-detail__subtask-add-cancel jin-control jin-control--secondary';
    cancelButton.textContent = 'Cancel';

    const collapse = () => {
      if (addButton.disabled) return;
      input.value = '';
      error.hidden = true;
      error.textContent = '';
      addRow.hidden = true;
      addTrigger.hidden = false;
      addTrigger.focus();
    };
    addTrigger.addEventListener('click', () => {
      addTrigger.hidden = true;
      addRow.hidden = false;
      input.focus();
    });
    cancelButton.addEventListener('click', collapse);
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        collapse();
      }
    });
    addRow.appendChild(input);
    actions.append(addButton, cancelButton);
    addRow.append(actions, error);
    addRow.addEventListener('submit', (event) => {
      event.preventDefault();
      if (addButton.disabled) return;
      const title = input.value.trim();
      if (!title) {
        error.textContent = 'Enter a subtask title.';
        error.hidden = false;
        input.focus();
        return;
      }
      input.value = '';
      error.hidden = true;
      input.focus();
      void (async () => {
        let created = false;
        try { created = await onAddSubtask(task.id, title); } catch { /* Show the retry message below. */ }
        if (created) return;
        if (!input.value) input.value = title;
        error.textContent = 'Could not add subtask. Try again.';
        error.hidden = false;
      })();
    });
    section.appendChild(addTrigger);
    section.appendChild(addRow);
  }

  return section;
}

/** buildSubtaskRow — one compact row inside the pane's Subtasks section. */
function buildSubtaskRow(
  subtask: TaskDto,
  cbs: TaskDetailCallbacks,
  onNavigate: BrowseNavigateCallback,
): HTMLElement {
  const row = document.createElement('li');
  row.className = 'task-detail__subtask-row';
  row.dataset.taskId = subtask.id;
  row.dataset.taskStatus = subtask.status.toLowerCase();
  if (subtask.id.startsWith('pending-child-')) {
    row.inert = true;
    row.setAttribute('aria-busy', 'true');
  }

  const statusBtn = document.createElement('button');
  statusBtn.className = 'task-detail__subtask-status tap-target';
  configureTaskCompletion(statusBtn, subtask, cbs.onToggleSubtaskStatus);
  row.appendChild(statusBtn);

  const titleBtn = document.createElement('button');
  titleBtn.type = 'button';
  titleBtn.className = 'task-detail__subtask-title';
  titleBtn.textContent = subtask.title;
  titleBtn.addEventListener('click', () => {
    if (cbs.onSelectSubtask) cbs.onSelectSubtask(subtask.id);
    else onNavigate('tasks', subtask.id);
  });
  row.appendChild(titleBtn);

  if (cbs.onDeleteSubtask) {
    const onDeleteSubtask = cbs.onDeleteSubtask;
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'task-detail__subtask-delete tap-target';
    deleteBtn.setAttribute('aria-label', `Delete subtask "${subtask.title}"`);
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', 'trash-2');
    icon.setAttribute('aria-hidden', 'true');
    deleteBtn.appendChild(icon);
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onDeleteSubtask(subtask.id, subtask.title);
    });
    row.appendChild(deleteBtn);
  }

  return row;
}

// ── ITEM 5: Detail field editor helpers ───────────────────────────────────────

/**
 * buildDetailFields — build the editable metadata panel for the task detail view.
 * Renders: status select, priority select, due date, list, section, tags.
 * Each field saves immediately on change (no Save button).
 */
function buildDetailFields(task: TaskDto, cbs: TaskDetailCallbacks): HTMLElement {
  const fields = document.createElement('div');
  fields.className = 'task-detail__fields';

  // S6 (AC-S6-12): a subtask's list/section selects are disabled — "moves
  // with parent" (the core cascade in ops::tasks keeps them in sync whenever
  // the PARENT's list/section changes; editing them directly on the child
  // would fight that cascade).
  const isSubtask = Boolean(task.parent);
  const workflow = cbs.owningList?.workflow_kind ?? null;

  // ── Status ──────────────────────────────────────────────────────────────────
  if (cbs.onSaveStatus && workflow === null) {
    const row = buildFieldRow('Status');
    const sel = document.createElement('select');
    sel.className = 'task-detail__status-select form-select';
    sel.setAttribute('aria-label', 'Task status');
    // S1 (AC-S1-02/03/04): offer only the current status plus its legal
    // successors per legalNextStatuses (pure mirror of core's FSM) — never the
    // full 4-status vocabulary. A `done` task must see exactly [done, todo].
    const STATUS_OPTIONS = [task.status, ...legalNextStatuses(task.status)];
    for (const s of STATUS_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = taskStatusLabel(s);
      if (s === task.status) opt.selected = true;
      sel.appendChild(opt);
    }
    const onSaveStatus = cbs.onSaveStatus;
    sel.addEventListener('change', () => {
      void onSaveStatus(task.id, sel.value);
    });
    row.appendChild(sel);
    fields.appendChild(row);
  }

  // ── Priority ─────────────────────────────────────────────────────────────────
  if (cbs.onSavePriority) {
    const row = buildFieldRow('Priority');
    const sel = document.createElement('select');
    sel.className = 'task-detail__priority-select form-select';
    sel.setAttribute('aria-label', 'Task priority');
    // S1 (AC-S1-01): the phantom 5th priority value is gone — it existed
    // nowhere in core and hard-errored at parse_priority (commands/tasks.rs:91-107).
    // Core has exactly 4 Priority values; offer only those.
    const PRIORITY_OPTIONS = ['none', 'low', 'medium', 'high'];
    for (const p of PRIORITY_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = p;
      opt.textContent = p === 'none' ? 'None' : `${taskPriorityGlyph(p)}  ${taskPriorityLabel(p)}`;
      if (p === (task.priority ?? 'none')) opt.selected = true;
      sel.appendChild(opt);
    }
    const onSavePriority = cbs.onSavePriority;
    sel.addEventListener('change', () => {
      void onSavePriority(task.id, sel.value);
    });
    row.appendChild(sel);
    fields.appendChild(row);
  }

  // ── Due date ─────────────────────────────────────────────────────────────────
  {
    const row = buildFieldRow('Due');
    const dueSection = document.createElement('span');
    dueSection.className = 'task-detail__due-section';

    const dueBtn = document.createElement('button');
    dueBtn.type = 'button';
    dueBtn.className = 'task-detail__due-btn jin-control jin-control--secondary jin-control--icon-label tap-target';
    dueBtn.setAttribute('aria-label', task.due ? `Due: ${formatTaskDue(task.due)}` : 'Set due date');
    const dueBtnText = document.createElement('span');
    dueBtnText.className = 'jin-control__label';
    dueBtnText.textContent = task.due ? formatTaskDue(task.due) : 'Set due date…';
    let currentDue = task.due;
    const calIcon2 = document.createElement('i');
    calIcon2.setAttribute('data-lucide', 'calendar');
    calIcon2.setAttribute('aria-hidden', 'true');
    dueBtn.appendChild(calIcon2);
    dueBtn.appendChild(dueBtnText);

    dueSection.appendChild(dueBtn);

    if (cbs.onClearDue) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'task-detail__due-clear';
      clearBtn.textContent = 'Clear';
      clearBtn.hidden = !currentDue;
      clearBtn.setAttribute('aria-label', 'Clear due date');
      const onClearDue = cbs.onClearDue;
      clearBtn.addEventListener('click', () => {
        void onClearDue(task.id);
      });
      dueSection.appendChild(clearBtn);
    }
    dueSection.addEventListener('jin:task-due', (event) => {
      currentDue = (event as CustomEvent<string | null>).detail;
      dueBtnText.textContent = currentDue ? formatTaskDue(currentDue) : 'Set due date…';
      dueBtn.setAttribute('aria-label', currentDue ? `Due: ${formatTaskDue(currentDue)}` : 'Set due date');
      const clear = dueSection.querySelector<HTMLButtonElement>('.task-detail__due-clear');
      if (clear) clear.hidden = !currentDue;
    });

    if (cbs.onPickDue) {
      const onPickDue = cbs.onPickDue;
      dueBtn.addEventListener('click', () => {
        onPickDue(currentDue ?? null, (dueString) => {
          currentDue = dueString || null;
          const clear = dueSection.querySelector<HTMLButtonElement>('.task-detail__due-clear');
          if (clear) clear.hidden = !currentDue;
          dueBtnText.textContent = dueString ? formatTaskDue(dueString) : 'Set due date…';
          dueBtn.setAttribute('aria-label', dueString ? `Due: ${formatTaskDue(dueString)}` : 'Set due date');
        });
      });
    }

    row.appendChild(dueSection);
    fields.appendChild(row);
  }

  // ── Repeat ─────────────────────────────────────────────────────────────────
  if (cbs.onSaveRecurrence) {
    const row = buildFieldRow('Repeat');
    const eligibility = recurrenceEligibility(task, cbs.recurrenceOwner);
    const owner = cbs.recurrenceOwner ?? task;
    const draft = cbs.recurrenceDraft ?? savedRepeatDraft(task, owner);
    const canKeepUpcoming = !!owner.recurrence_series?.enabled && (eligibility.canEdit || (owner.id === task.id && eligibility.canStop));
    const hasSeries = !!(task.recurrence_instance || task.recurrence);
    row.classList.add('task-detail__repeat');
    const savedSummary = repeatSummary(task, owner);
    const summary = document.createElement('div'); summary.className = 'task-detail__repeat-summary';
    const summaryCopy = document.createElement('div'); summaryCopy.className = 'task-detail__repeat-summary-copy';
    const summaryTitle = document.createElement('span'); summaryTitle.className = 'task-detail__repeat-summary-title'; summaryTitle.textContent = savedSummary.title;
    const summaryDetail = document.createElement('span'); summaryDetail.className = 'task-detail__repeat-summary-detail'; summaryDetail.textContent = savedSummary.detail;
    summaryDetail.hidden = !savedSummary.detail;
    summaryCopy.append(summaryTitle, summaryDetail);
    const editRepeat = document.createElement('button'); editRepeat.type = 'button';
    editRepeat.className = 'task-detail__repeat-edit'; editRepeat.textContent = savedSummary.detail ? 'Edit' : 'Set up';
    editRepeat.setAttribute('aria-label', savedSummary.detail ? 'Edit repeat' : 'Set up repeat');
    editRepeat.setAttribute('aria-expanded', 'false');
    editRepeat.setAttribute('aria-controls', `task-repeat-editor-${task.id}`);
    editRepeat.hidden = !eligibility.canEdit && !canKeepUpcoming && !eligibility.canStop;
    summary.append(summaryCopy, editRepeat);
    const editor = document.createElement('div'); editor.className = 'task-detail__repeat-editor';
    editor.id = `task-repeat-editor-${task.id}`;
    editor.setAttribute('role', 'group'); editor.setAttribute('aria-label', 'Repeat settings');
    const scopeNote = document.createElement('p'); scopeNote.className = 'task-detail__repeat-scope';
    scopeNote.textContent = hasSeries ? 'Changes apply to this and following occurrences.' : 'Create a routine from this task.';
    const schedule = document.createElement('div'); schedule.className = 'task-detail__repeat-schedule';
    const options = document.createElement('div'); options.className = 'task-detail__repeat-options';
    let isEditing = !!cbs.recurrenceDraft || !!cbs.recurrencePending || !!cbs.recurrenceConflict;
    const stop = document.createElement('button'); stop.type = 'button';
    stop.className = 'task-detail__repeat-stop'; stop.textContent = 'Stop repeating';
    stop.setAttribute('aria-label', 'Stop repeating'); stop.hidden = !eligibility.canStop;
    const stopHelp = document.createElement('p'); stopHelp.className = 'task-detail__repeat-help text-footnote';
    stopHelp.hidden = !eligibility.canStop;
    stopHelp.textContent = 'Stop repeating removes untouched future entries. Completed and edited entries are kept.';

    const select = document.createElement('select');
    select.className = 'task-detail__repeat-select form-select';
    select.setAttribute('aria-label', 'Task repeat');
    const values = ['never', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'];
    const selected = draft.preset;
    for (const value of values) {
      const option = document.createElement('option'); option.value = value;
      option.textContent = value === 'never' ? 'Never' : value[0].toUpperCase() + value.slice(1);
      option.selected = value === selected; select.appendChild(option);
    }
    const mode = document.createElement('select');
    mode.className = 'task-detail__repeat-select form-select';
    mode.setAttribute('aria-label', 'Repeat mode');
    for (const value of ['scheduled', 'completion']) { const option = document.createElement('option'); option.value = value; option.textContent = value === 'scheduled' ? 'On schedule' : 'After completion'; option.selected = draft.mode === value; mode.appendChild(option); }
    const intervalStepper = createCompactNumberStepper({
      value: Number(draft.interval), min: 1, max: 65535,
      inputLabel: 'Repeat interval', decrementLabel: 'Decrease repeat interval', incrementLabel: 'Increase repeat interval',
    });
    const interval = intervalStepper.input; interval.value = draft.interval;
    const end = document.createElement('select'); end.className = 'task-detail__repeat-select form-select'; end.setAttribute('aria-label', 'Repeat end');
    for (const value of ['never', 'count', 'until']) { const option = document.createElement('option'); option.value = value; option.textContent = value === 'never' ? 'Never ends' : value === 'count' ? 'After count' : 'Until date'; option.selected = draft.end === value; end.appendChild(option); }
    const endCountStepper = createCompactNumberStepper({
      value: Number(draft.count), min: 1, max: 65535,
      inputLabel: 'Repeat end value', decrementLabel: 'Decrease repeat count', incrementLabel: 'Increase repeat count',
    });
    const endValue = endCountStepper.input; endValue.value = draft.count;
    let untilDate = draft.until;
    const endDate = document.createElement('button');
    endDate.type = 'button';
    endDate.className = 'task-detail__repeat-date-picker due-picker-trigger';
    endDate.setAttribute('aria-haspopup', 'dialog');
    endDate.setAttribute('aria-controls', 'jin-due-date-dialog');
    const endDateText = document.createElement('span');
    endDateText.className = 'due-picker-trigger__label';
    endDate.appendChild(endDateText);
    const clearEndDate = document.createElement('button');
    clearEndDate.type = 'button';
    clearEndDate.className = 'task-detail__repeat-date-clear jin-control';
    clearEndDate.textContent = 'Clear';
    clearEndDate.setAttribute('aria-label', 'Clear repeat end date');
    const updateUntilDate = () => {
      const label = untilDate ? formatTaskDue(untilDate) : 'Choose date…';
      endDateText.textContent = label;
      endDate.setAttribute('aria-label', untilDate ? `Repeat until ${label}` : 'Choose repeat end date');
      endDate.setAttribute('aria-invalid', 'false');
      clearEndDate.hidden = !untilDate;
    };
    updateUntilDate();
    const label = (text: string, control: HTMLElement) => {
      // A stepper owns buttons as well as its input. A wrapping <label> would
      // associate its caption with the first button in some browsers, so use a
      // neutral field container; each control already has an explicit name.
      const node = document.createElement('div'); node.className = 'task-detail__repeat-control';
      const caption = document.createElement('span'); caption.className = 'task-detail__repeat-caption'; caption.textContent = text;
      node.append(caption, control); return node;
    };
    const intervalControl = label('Every', intervalStepper.element);
    const intervalValueRow = document.createElement('div'); intervalValueRow.className = 'task-detail__repeat-stepper-row';
    const intervalUnit = document.createElement('span'); intervalUnit.className = 'task-detail__repeat-unit';
    intervalValueRow.append(intervalStepper.element, intervalUnit); intervalControl.appendChild(intervalValueRow);
    const endCountControl = label('Count', endCountStepper.element);
    const endCountValueRow = document.createElement('div'); endCountValueRow.className = 'task-detail__repeat-stepper-row';
    const endCountUnit = document.createElement('span'); endCountUnit.className = 'task-detail__repeat-unit';
    endCountValueRow.append(endCountStepper.element, endCountUnit); endCountControl.appendChild(endCountValueRow);
    const endDateValueRow = document.createElement('div'); endDateValueRow.className = 'task-detail__repeat-date-row';
    endDateValueRow.append(endDate, clearEndDate);
    const endDateControl = label('Until', endDateValueRow);
    const upcomingStepper = createCompactNumberStepper({
      value: Number(draft.upcomingCount), min: 1, max: 365,
      inputLabel: 'Keep upcoming entries', decrementLabel: 'Decrease upcoming entries', incrementLabel: 'Increase upcoming entries',
    });
    const upcoming = upcomingStepper.input; upcoming.value = draft.upcomingCount;
    const upcomingRow = document.createElement('div'); upcomingRow.className = 'task-detail__repeat-stepper-row';
    const upcomingUnit = document.createElement('span'); upcomingUnit.className = 'task-detail__repeat-unit'; upcomingUnit.textContent = 'upcoming entries';
    upcomingRow.append(upcomingStepper.element, upcomingUnit);
    const upcomingControl = label('Plan ahead', upcomingRow);
    const save = cbs.onSaveRecurrence;
    const setDueAndSave = cbs.onSetDueAndSaveRecurrence;
    const weekdayValues = new Set(draft.weekdays);
    const weekdays = document.createElement('div'); weekdays.className = 'task-detail__repeat-weekdays'; weekdays.setAttribute('role', 'group'); weekdays.setAttribute('aria-label', 'Repeat weekdays');
    const weekdayButtons: HTMLButtonElement[] = [];
    ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].forEach((dayLabel, index) => {
      const day = index + 1;
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'task-detail__repeat-weekday'; button.textContent = dayLabel;
      button.setAttribute('aria-pressed', String(weekdayValues.has(day)));
      button.addEventListener('click', () => {
        if (button.disabled) return;
        weekdayValues.has(day) ? weekdayValues.delete(day) : weekdayValues.add(day);
        button.setAttribute('aria-pressed', String(weekdayValues.has(day)));
        notifyDraft();
      });
      weekdayButtons.push(button); weekdays.appendChild(button);
    });
    const help = document.createElement('p');
    help.className = 'task-detail__repeat-help text-footnote';
    const reloadRepeat = document.createElement('button'); reloadRepeat.type = 'button';
    reloadRepeat.className = 'jin-control jin-control--secondary'; reloadRepeat.textContent = 'Reload repeat settings';
    reloadRepeat.hidden = !cbs.recurrenceConflict;
    reloadRepeat.addEventListener('click', () => cbs.onResetRecurrenceDraft?.());
    const cancel = document.createElement('button'); cancel.type = 'button';
    cancel.className = 'jin-control jin-control--secondary'; cancel.textContent = 'Cancel'; cancel.setAttribute('aria-label', 'Cancel repeat changes');
    const apply = document.createElement('button');
    apply.type = 'button'; apply.className = 'jin-control jin-control--primary';
    apply.textContent = 'Save repeat'; apply.setAttribute('aria-label', 'Save repeat');
    const notifyDraft = () => cbs.onRecurrenceDraftChange?.({
      preset: select.value as TaskRepeatDraft['preset'], interval: interval.value,
      weekdays: [...weekdayValues].sort(), mode: mode.value as TaskRepeatDraft['mode'],
      end: end.value as TaskRepeatDraft['end'], count: endValue.value, until: untilDate,
      scope: 'this_and_following', upcomingCount: upcoming.value,
    });
    let isSaving = false;
    const repeatControls: Array<HTMLInputElement | HTMLSelectElement | HTMLButtonElement> = [
      select, mode, interval, end, endValue, endDate, clearEndDate, upcoming, ...weekdayButtons, apply, stop,
    ];
    const setPending = (pending: boolean) => {
      isSaving = pending;
      cancel.disabled = pending;
      row.setAttribute('aria-busy', String(pending));
      editor.setAttribute('aria-busy', String(pending));
      if (pending) {
        repeatControls.forEach((control) => { control.disabled = true; });
        intervalStepper.setDisabled(true); endCountStepper.setDisabled(true); upcomingStepper.setDisabled(true);
        help.textContent = 'Saving repeat…';
      } else {
        setEditingState();
      }
    };
    const showConflict = () => {
      if (!cbs.recurrenceConflict) return;
      apply.disabled = true;
      help.textContent = 'Repeat changed elsewhere. Your draft is kept. Reload repeat settings to use the saved rule before applying changes.';
    };
    const setEditingState = () => {
      if (isSaving) return;
      const noDue = !task.due;
      const fixedWeekdays = select.value === 'weekdays';
      const repeatOff = select.value === 'never';
      options.hidden = repeatOff;
      intervalControl.hidden = repeatOff || fixedWeekdays;
      weekdays.hidden = select.value !== 'weekly';
      endCountControl.hidden = end.value !== 'count';
      endDateControl.hidden = end.value !== 'until';
      updateIntervalUnit(); updateCountUnit();
      if (isSubtask || !eligibility.canEdit) {
        repeatControls.forEach((control) => { control.disabled = true; });
        intervalStepper.setDisabled(true); endCountStepper.setDisabled(true); upcomingStepper.setDisabled(!canKeepUpcoming);
        apply.textContent = canKeepUpcoming ? 'Save repeat' : 'Repeat unavailable';
        apply.setAttribute('aria-label', canKeepUpcoming ? 'Save repeat' : isSubtask ? 'Repeat unavailable for subtasks' : 'Repeat unavailable');
        help.textContent = isSubtask ? 'Subtasks cannot repeat. Create the routine on its parent task instead.' : eligibility.reason;
        stop.disabled = !eligibility.canStop;
        apply.disabled = !canKeepUpcoming;
        upcomingControl.hidden = !canKeepUpcoming || mode.value === 'completion';
        showConflict();
        return;
      }
      [select, mode, interval, end, endValue, endDate, clearEndDate].forEach((control) => { control.disabled = false; });
      intervalStepper.setDisabled(fixedWeekdays); endCountStepper.setDisabled(false); upcomingStepper.setDisabled(select.value === 'never');
      upcomingControl.hidden = select.value === 'never' || mode.value === 'completion';
      weekdayButtons.forEach((button) => { button.disabled = fixedWeekdays; });
      apply.textContent = noDue && select.value !== 'never' ? 'Set due date and save' : 'Save repeat';
      apply.setAttribute('aria-label', apply.textContent);
      stop.disabled = !eligibility.canStop;
      apply.disabled = (noDue && select.value !== 'never' && !setDueAndSave) || (hasSeries && select.value === 'never');
      help.textContent = noDue
        ? (setDueAndSave ? 'Choose a due date when you apply this routine.' : 'Set a due date to make this task repeat.')
        : mode.value === 'completion' ? 'Next occurrence is created when this one is completed.'
        : `Keeps ${upcoming.value || '10'} open entries from today onward. Completed and overdue entries stay in your history. Reducing this number keeps entries already saved.`;
      if (owner.recurrence_series && !owner.recurrence_series.enabled && select.value === 'never') help.textContent = 'Repeating stopped. Choose a preset to start again.';
      updateIntervalUnit();
      updateCountUnit();
      endCountControl.hidden = end.value !== 'count';
      endDateControl.hidden = end.value !== 'until';
      endCountStepper.setDisabled(end.value !== 'count');
      endDate.disabled = end.value !== 'until' || !cbs.onPickRecurrenceUntil;
      clearEndDate.disabled = end.value !== 'until' || !untilDate;
      showConflict();
    };
    const updateIntervalUnit = () => {
      const singularUnits: Record<string, string> = { daily: 'day', weekdays: 'week', weekly: 'week', monthly: 'month', yearly: 'year' };
      const unit = singularUnits[select.value] ?? 'day';
      intervalUnit.textContent = Number(interval.value) === 1 ? unit : `${unit}s`;
    };
    const updateCountUnit = () => {
      endCountUnit.textContent = Number(endValue.value) === 1 ? 'occurrence' : 'occurrences';
    };
    const draftChanged = () => { notifyDraft(); setEditingState(); };
    mode.addEventListener('change', draftChanged);
    stop.addEventListener('click', () => {
      if (stop.disabled) return;
      setPending(true);
      void save(task.id, null).finally(() => { setPending(false); });
    });
    select.addEventListener('change', () => { if (select.value === 'weekdays') interval.value = '1'; draftChanged(); });
    end.addEventListener('change', draftChanged);
    interval.addEventListener('input', draftChanged);
    endValue.addEventListener('input', draftChanged);
    upcoming.addEventListener('input', draftChanged);
    endDate.addEventListener('click', () => {
      if (endDate.disabled || !cbs.onPickRecurrenceUntil) return;
      cbs.onPickRecurrenceUntil(untilDate || null, (selectedUntil) => {
        untilDate = selectedUntil ?? '';
        updateUntilDate();
        draftChanged();
      });
    });
    clearEndDate.addEventListener('click', () => {
      if (clearEndDate.disabled) return;
      untilDate = '';
      updateUntilDate();
      draftChanged();
    });
    setEditingState();
    if (cbs.recurrencePending) setPending(true);
    apply.addEventListener('click', () => {
      if (apply.disabled) return;
      notifyDraft();
      const upcomingCount = Number(upcoming.value);
      if (select.value !== 'never' && (!Number.isInteger(upcomingCount) || upcomingCount < 1 || upcomingCount > 365)) {
        upcoming.setCustomValidity('Keep from 1 through 365 upcoming entries.'); upcoming.reportValidity(); return;
      }
      upcoming.setCustomValidity('');
      if (!eligibility.canEdit && canKeepUpcoming) {
        setPending(true); void save(task.id, undefined, upcomingCount).finally(() => { setPending(false); }); return;
      }
      if (select.value === 'never') {
        setPending(true);
        void save(task.id, null).finally(() => { setPending(false); });
        return;
      }
      const parsedInterval = Number(interval.value);
      if (!Number.isInteger(parsedInterval) || parsedInterval < 1 || parsedInterval > 65535) {
        interval.setCustomValidity('Enter an interval of at least 1.'); interval.reportValidity(); return;
      }
      interval.setCustomValidity('');
      let endRule: TaskRecurrence['end'] = { kind: 'never' };
      if (end.value === 'count') {
        const count = Number(endValue.value);
        if (!Number.isInteger(count) || count < 1 || count > 65535) { endValue.setCustomValidity('Enter a count of at least 1.'); endValue.reportValidity(); return; }
        endRule = { kind: 'count', count };
      } else if (end.value === 'until') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(untilDate)) {
          endDate.setAttribute('aria-invalid', 'true'); endDate.focus();
          help.textContent = 'Choose an end date from the calendar.';
          return;
        }
        endRule = { kind: 'until', date: untilDate };
      }
      endValue.setCustomValidity('');
      endDate.setAttribute('aria-invalid', 'false');
      const isWeekdaysPreset = select.value === 'weekdays';
      const recurrence = {
        editor_preset: select.value as NonNullable<TaskRecurrence['editor_preset']>,
        series_id: task.recurrence?.series_id ?? '',
        frequency: (isWeekdaysPreset ? 'weekly' : select.value) as 'daily' | 'weekly' | 'monthly' | 'yearly',
        interval: isWeekdaysPreset ? 1 : parsedInterval,
        weekdays: isWeekdaysPreset ? [1, 2, 3, 4, 5] : select.value === 'weekly' ? [...weekdayValues].sort() : [],
        mode: mode.value as 'scheduled' | 'completion',
        end: endRule,
        // The no-due pathway replaces this placeholder with the date chosen
        // in the shared picker before it crosses the command boundary.
        anchor_due: task.recurrence?.anchor_due ?? task.due ?? '',
        sequence: task.recurrence?.sequence ?? 1,
      };
      const currentRule = owner.recurrence_series?.enabled ? owner.recurrence_series.rule : null;
      const persist = task.due
        ? save(task.id, currentRule && sameRepeatRule(currentRule, recurrence) ? undefined : recurrence, upcomingCount)
        : setDueAndSave?.(task.id, recurrence, upcomingCount);
      // A caller without the due-date flow cannot save a rule without its
      // required anchor. Restore the control instead of leaving a dead button.
      if (!persist) { setEditingState(); return; }
      setPending(true);
      void persist.finally(() => { setPending(false); });
    });
    const footer = document.createElement('div'); footer.className = 'task-detail__repeat-actions'; footer.append(cancel, apply);
    const stopping = document.createElement('div'); stopping.className = 'task-detail__repeat-stopping';
    stopping.hidden = !eligibility.canStop; stopping.append(stop, stopHelp);
    const updateEditorVisibility = () => {
      editor.hidden = !isEditing;
      summary.hidden = isEditing;
      editRepeat.setAttribute('aria-expanded', String(isEditing));
    };
    editRepeat.addEventListener('click', () => {
      isEditing = true;
      if (select.value === 'never') { JinSelectField.setValue(select, 'daily'); setEditingState(); }
      notifyDraft(); updateEditorVisibility();
      (editor.querySelector<HTMLButtonElement>('.jin-select-field__trigger') ?? select).focus();
    });
    cancel.addEventListener('click', () => {
      if (isSaving) return;
      const saved = savedRepeatDraft(task, owner);
      JinSelectField.setValue(select, saved.preset); interval.value = saved.interval;
      JinSelectField.setValue(mode, saved.mode); JinSelectField.setValue(end, saved.end);
      endValue.value = saved.count; untilDate = saved.until; upcoming.value = saved.upcomingCount;
      weekdayValues.clear(); saved.weekdays.forEach(day => weekdayValues.add(day));
      weekdayButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(weekdayValues.has(index + 1))));
      updateUntilDate(); setEditingState();
      isEditing = false; updateEditorVisibility();
      cbs.onResetRecurrenceDraft?.();
      editRepeat.focus();
    });
    schedule.append(label('Frequency', select), intervalControl, weekdays);
    options.append(label('Timing', mode), label('Ends', end), endCountControl, endDateControl, upcomingControl);
    editor.append(scopeNote, schedule, options, help, reloadRepeat, footer, stopping);
    if (!eligibility.canEdit && !canKeepUpcoming && !eligibility.canStop) {
      summaryDetail.textContent = isSubtask ? 'Set the routine on its parent task.' : eligibility.reason;
      summaryDetail.hidden = false;
    }
    updateEditorVisibility();
    row.append(summary, editor); fields.appendChild(row);
  }

  // ── List ─────────────────────────────────────────────────────────────────────
  if (cbs.onSaveList && cbs.availableLists && cbs.availableLists.length > 0) {
    const row = buildFieldRow(workflow === 'board' ? 'Board' : 'List');
    const sel = document.createElement('select');
    sel.className = 'task-detail__list-select form-select';
    sel.setAttribute('aria-label', 'Task list');
    if (isSubtask) {
      sel.disabled = true;
      sel.title = 'Moves with parent';
    }
    for (const l of cbs.availableLists) {
      const opt = document.createElement('option');
      opt.value = l.id;
      opt.textContent = l.name;
      // S6: compare by id (option value is already l.id at the line above).
      // Comparing by name was wrong when id≠name (user lists have a ULID id).
      if (l.id === task.list) opt.selected = true;
      sel.appendChild(opt);
    }
    const onSaveList = cbs.onSaveList;
    sel.addEventListener('change', () => {
      void onSaveList(task.id, sel.value);
    });
    row.appendChild(sel);
    fields.appendChild(row);
  }

  if (workflow === 'board' && cbs.owningList && cbs.onSaveColumn) {
    const row = buildFieldRow('Column');
    const sel = document.createElement('select');
    sel.className = 'task-detail__column-select form-select';
    sel.setAttribute('aria-label', 'Board column');
    const validCurrent = cbs.owningList.columns.some((column) => column.id === task.board_column_id
      && (column.type === 'queue' ? task.status === 'todo' : column.type === 'done' ? task.status === 'done' : column.type === 'none' ? task.status === 'todo' || task.status === 'doing' : task.status === 'doing'));
    if (!validCurrent) {
      const prompt = new Option('Choose a column…', '');
      prompt.disabled = true;
      prompt.selected = true;
      sel.add(prompt);
    }
    for (const column of [...cbs.owningList.columns].sort((a, b) => compareRank(a.position, b.position) || a.id.localeCompare(b.id))) {
      const option = new Option(`${column.name} · ${column.type === 'in_progress' ? 'In Progress' : column.type === 'done' ? 'Done' : column.type === 'none' ? 'No status change' : 'Queue'}`, column.id);
      option.selected = validCurrent && column.id === task.board_column_id;
      sel.add(option);
    }
    if (isSubtask) { sel.disabled = true; sel.title = 'Moves with parent'; }
    sel.addEventListener('change', () => void cbs.onSaveColumn?.(task.id, sel.value));
    row.append(sel); fields.append(row);
  }

  // ── Section ───────────────────────────────────────────────────────────────────
  if (workflow !== 'board' && cbs.onSaveSection && cbs.availableSections) {
    const row = buildFieldRow('Section');
    const sel = document.createElement('select');
    sel.className = 'task-detail__section-select form-select';
    sel.setAttribute('aria-label', 'Task section');
    if (isSubtask) {
      sel.disabled = true;
      sel.title = 'Moves with parent';
    }
    const noSectOpt = document.createElement('option');
    noSectOpt.value = '';
    noSectOpt.textContent = 'No Section';
    if (!task.section_id) noSectOpt.selected = true;
    sel.appendChild(noSectOpt);
    for (const s of cbs.availableSections) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.name;
      if (s.id === task.section_id) opt.selected = true;
      sel.appendChild(opt);
    }
    const onSaveSection = cbs.onSaveSection;
    sel.addEventListener('change', () => {
      void onSaveSection(task.id, sel.value || null);
    });
    row.appendChild(sel);
    fields.appendChild(row);
  }
  if (workflow === 'board' && task.section_id && cbs.availableSections) {
    const group = cbs.availableSections.find((section) => section.id === task.section_id);
    if (group) {
      const row = buildFieldRow('Group');
      const value = document.createElement('span'); value.textContent = group.name;
      row.append(value); fields.append(row);
    }
  }

  // ── Tags ──────────────────────────────────────────────────────────────────────
  if (cbs.onSaveTags) {
    const row = buildFieldRow('Tags');
    row.appendChild(buildDetailTagsEditor(task, cbs));
    fields.appendChild(row);
  }

  const timing = document.createElement('section');
  timing.className = 'task-detail__field-group task-detail__field-group--timing';
  timing.setAttribute('role', 'group');
  const organization = document.createElement('section');
  organization.className = 'task-detail__field-group task-detail__field-group--organization';
  organization.setAttribute('role', 'group');
  const heading = (text: string, iconName: 'clock' | 'folder') => {
    const label = document.createElement('h3');
    label.className = 'task-detail__group-heading text-footnote';
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', iconName);
    icon.setAttribute('aria-hidden', 'true');
    const copy = document.createElement('span');
    copy.textContent = text;
    label.append(icon, copy);
    return label;
  };
  const timingHeading = heading('Timing', 'clock');
  timingHeading.id = `task-timing-${task.id}`;
  timing.setAttribute('aria-labelledby', timingHeading.id);
  timing.appendChild(timingHeading);
  const organizationHeading = heading('Organization', 'folder');
  organizationHeading.id = `task-organization-${task.id}`;
  organization.setAttribute('aria-labelledby', organizationHeading.id);
  organization.appendChild(organizationHeading);
  for (const row of Array.from(fields.children)) {
    (['Due', 'Repeat'].includes(row.querySelector('.task-detail__field-label')?.textContent ?? '') ? timing : organization).appendChild(row);
  }
  fields.replaceChildren(timing, organization);
  return fields;
}

/** Build a single label+content row for the detail fields panel. */
function buildFieldRow(label: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'task-detail__field-row';
  const lbl = document.createElement('span');
  lbl.className = 'task-detail__field-label text-footnote';
  lbl.textContent = label;
  row.appendChild(lbl);
  return row;
}

/**
 * buildDetailTagsEditor — inline chip-based tags editor.
 * Tags are rendered as chips with × remove buttons; an input + datalist allow adding new ones.
 */
function buildDetailTagsEditor(task: TaskDto, cbs: TaskDetailCallbacks): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'task-detail__tags-editor';

  // Mutable copy of current tags
  const currentTags: string[] = [...(task.tags ?? [])];
  const onSaveTags = cbs.onSaveTags!;

  const chipsEl = document.createElement('div');
  chipsEl.className = 'task-detail__tags-chips';
  wrapper.appendChild(chipsEl);

  const renderChips = () => {
    chipsEl.innerHTML = '';
    for (const slug of currentTags) {
      const chip = document.createElement('span');
      chip.className = 'task-detail__tag-chip text-caption2';

      // ── S8 (AC-S8-02): color swatch — opens the tag color picker ────────
      // A slug absent from `cbs.tagColors` (e.g. a brand-new tag not yet
      // round-tripped through listTags()) falls back to 'accent'.
      if (cbs.onPickTagColor) {
        const onPickTagColor = cbs.onPickTagColor;
        const currentColor = cbs.tagColors?.[slug] ?? 'accent';
        const swatchBtn = document.createElement('button');
        swatchBtn.type = 'button';
        swatchBtn.className = 'task-detail__tag-swatch';
        const normalizedColor = applyJinColor(swatchBtn, currentColor);
        swatchBtn.dataset.tagColor = normalizedColor;
        swatchBtn.setAttribute('aria-label', `Change color for tag #${slug}`);
        swatchBtn.addEventListener('click', () => onPickTagColor(slug, currentColor));
        chip.appendChild(swatchBtn);
      }

      const chipText = document.createElement('span');
      chipText.textContent = cbs.tagNames?.[slug] ?? slug;
      chip.appendChild(chipText);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'task-detail__tag-remove';
      removeBtn.setAttribute('aria-label', `Remove tag: ${cbs.tagNames?.[slug] ?? slug}`);
      removeBtn.textContent = '×';
      const capturedSlug = slug;
      removeBtn.addEventListener('click', () => {
        const idx = currentTags.indexOf(capturedSlug);
        if (idx !== -1) currentTags.splice(idx, 1);
        void onSaveTags(task.id, [...currentTags]);
        renderChips();
      });
      chip.appendChild(removeBtn);
      chipsEl.appendChild(chip);
    }
  };

  renderChips();

  // Add-tag input + datalist
  const addRow = document.createElement('div');
  addRow.className = 'task-detail__tag-add';

  const tagInput = document.createElement('input');
  tagInput.type = 'text';
  tagInput.className = 'task-detail__tag-input form-input';
  tagInput.placeholder = 'Add tag…';
  tagInput.setAttribute('aria-label', 'Add tag');

  if (cbs.allTagSlugs && cbs.allTagSlugs.length > 0) {
    const dl = document.createElement('datalist');
    dl.id = `task-tags-dl-${task.id}`;
    for (const slug of cbs.allTagSlugs) {
      const opt = document.createElement('option');
      opt.value = slug;
      dl.appendChild(opt);
    }
    tagInput.setAttribute('list', dl.id);
    wrapper.appendChild(dl);
  }

  const commitTag = () => {
    const slug = tagInput.value.trim().toLowerCase();
    if (slug && !currentTags.includes(slug)) {
      currentTags.push(slug);
      void onSaveTags(task.id, [...currentTags]);
      renderChips();
    }
    tagInput.value = '';
  };

  tagInput.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); commitTag(); }
  });
  tagInput.addEventListener('change', () => {
    // fires when user selects from datalist
    if (tagInput.value.trim()) commitTag();
  });

  addRow.appendChild(tagInput);
  wrapper.appendChild(addRow);

  return wrapper;
}

// ── Internal helpers ──────────────────────────────────────────────────────────
//
// S2: the two per-variant item builders that used to live here are RETIRED
// (AC-S2-01) — buildTaskItem (item.ts) is the only task-item builder now,
// cloning ONE <template id="tmpl-task-item"> for both variants. See item.ts
// for the implementation.

/**
 * buildAddTaskRow — always-visible "+ Add task" row for rapid in-place creation (P1 S1.4).
 * Pressing Enter in the input calls onCreateTask with the trimmed title (+ optional due).
 * ITEM 4: Calendar button opens the shared calendar via onPickDueForCreate.
 */
function buildAddTaskRow(
  onCreateTask: (title: string, due?: string) => void | Promise<boolean>,
  onPickDueForCreate?: (
    currentDue: string | null,
    onSelected: (dueString: string) => void,
  ) => void,
  options?: TaskAddRowOptions,
): HTMLElement {
  const li = document.createElement('li');
  li.className = 'task-add-row';
  if (options?.sectionId !== undefined) {
    li.dataset.sectionId = options.sectionId ?? '__unsectioned__';
    if (options.sectionId === null) li.classList.add('task-add-row--flat');
  }
  // S7: the containing <ul> is role="listbox" (multi-select); this row is an
  // input affordance, not a selectable option — excluded from that role.
  li.setAttribute('role', 'presentation');

  const plusSlot = document.createElement('span');
  plusSlot.className = 'task-add-row__plus';

  const plusIcon = document.createElement('i');
  plusIcon.setAttribute('data-lucide', 'plus');
  plusIcon.setAttribute('aria-hidden', 'true');
  plusSlot.appendChild(plusIcon);
  li.appendChild(plusSlot);

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'task-add-input';
  input.placeholder = 'Add task…';
  input.setAttribute('aria-label', 'New task title');
  input.value = options?.initialDraft?.title ?? '';

  // ITEM 4: track pending due selected via calendar
  let pendingDue = options?.initialDraft?.due;
  if (pendingDue) input.dataset.pendingDue = pendingDue;

  const reportDraft = (): void => options?.onDraftChange?.({ title: input.value, due: pendingDue });
  const updateDue = (): void => {
    if (pendingDue) {
      input.dataset.pendingDue = pendingDue;
      dueLabelEl.textContent = pendingDue;
      dueLabelEl.setAttribute('data-has-due', 'true');
    } else {
      delete input.dataset.pendingDue;
      dueLabelEl.textContent = '';
      dueLabelEl.removeAttribute('data-has-due');
    }
  };

  let submitting = false;
  const submitTask = () => {
    const title = input.value.trim();
    if (!title || submitting || options?.isPending?.({ title, due: pendingDue })) return;
    const submittedDraft = { title: input.value, due: pendingDue };
    if (options?.onSubmit) {
      // Consume this draft immediately so the next task can be entered while
      // the previous one saves. The controller restores it on failure.
      input.value = '';
      pendingDue = undefined;
      updateDue();
      reportDraft();
      void Promise.resolve(options.onSubmit(title, submittedDraft.due, submittedDraft));
      return;
    }
    const result = pendingDue ? onCreateTask(title, pendingDue) : onCreateTask(title);
    if (!(result instanceof Promise)) {
      input.value = '';
      options?.onDraftChange?.({ title: '' });
      pendingDue = undefined;
      updateDue();
      return;
    }
    submitting = true;
    void result.then(() => {
      submitting = false;
    }).catch(() => { submitting = false; });
  };

  input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); submitTask(); }
  });
  input.addEventListener('input', reportDraft);
  li.appendChild(input);

  // ITEM 4: due-date label (shows chosen date, hidden until set)
  const dueLabelEl = document.createElement('span');
  dueLabelEl.className = 'task-add-row__due-label text-caption2';
  if (pendingDue) {
    dueLabelEl.textContent = pendingDue;
    dueLabelEl.setAttribute('data-has-due', 'true');
  }
  li.appendChild(dueLabelEl);

  input.addEventListener('jin:restore-task-draft', (event) => {
    const draft = (event as CustomEvent<TaskAddDraft>).detail;
    if (input.value || pendingDue) return;
    input.value = draft.title;
    pendingDue = draft.due;
    updateDue();
    reportDraft();
  });

  // ITEM 4: calendar button (only when controller provides the handler)
  if (onPickDueForCreate) {
    const calBtn = document.createElement('button');
    calBtn.type = 'button';
    calBtn.className = 'task-add-row__cal-btn tap-target';
    calBtn.setAttribute('aria-label', 'Set due date for new task');

    const calIcon = document.createElement('i');
    calIcon.setAttribute('data-lucide', 'calendar');
    calIcon.setAttribute('aria-hidden', 'true');
    calBtn.appendChild(calIcon);

    calBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onPickDueForCreate(pendingDue ?? null, (dueString) => {
        pendingDue = dueString || undefined;
        updateDue();
        reportDraft();
      });
    });

    li.appendChild(calBtn);
  }

  return li;
}

function buildTaskBacklinksSection(
  backlinks: TaskBacklinkDto[],
  templates: TasksTemplates,
  onNavigate: BrowseNavigateCallback
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'browse-detail__links-section';
  section.setAttribute('aria-label', 'Backlinks');

  const h3 = document.createElement('h3');
  h3.className = 'browse-detail__links-heading text-subheadline';
  h3.textContent = 'Backlinks';
  section.appendChild(h3);

  const ul = document.createElement('ul');
  ul.className = 'browse-detail__links-list';
  ul.setAttribute('role', 'list');

  for (const backlink of backlinks) {
    ul.appendChild(buildTaskBacklinkItem(backlink, templates, onNavigate));
  }

  section.appendChild(ul);
  return section;
}

function buildTaskBacklinkItem(
  backlink: TaskBacklinkDto,
  templates: TasksTemplates,
  onNavigate: BrowseNavigateCallback
): HTMLElement {
  const frag = templates.backlinkRow.content.cloneNode(true) as DocumentFragment;
  const row = frag.firstElementChild as HTMLElement;

  const btnEl = row.querySelector('.browse-link-row__btn') as HTMLElement | null;
  const labelEl = row.querySelector('.browse-link-row__label');
  const idEl = row.querySelector('.browse-link-row__id');

  const displayLabel = backlink.source_title || backlink.label || backlink.source_id;
  const relation = backlink.source_kind.toLowerCase() === 'note' ? 'Source note' : backlink.source_kind.toLowerCase() === 'event' ? 'Calendar event' : 'Task';

  if (btnEl) {
    btnEl.dataset.linkId = backlink.source_id;
    btnEl.dataset.linkKind = backlink.source_kind;
    btnEl.setAttribute('aria-label', `${relation}: ${displayLabel}`);
    btnEl.addEventListener('click', () => {
      const kind = resolveTaskKind(backlink.source_kind);
      onNavigate(kind, backlink.source_id);
    });
  }

  if (labelEl) labelEl.textContent = displayLabel;
  if (idEl) idEl.textContent = relation;

  return row;
}

function resolveTaskKind(sourceKind: string): 'notes' | 'tasks' | 'events' {
  switch (sourceKind.toLowerCase()) {
    case 'event':
      return 'events';
    case 'note':
      return 'notes';
    default:
      return 'tasks';
  }
}

// ── P8 — Due chip with overdue styling + quick reschedule ─────────────────────
//
// S2: buildDueChipGroup (+ its reschedule-row helpers) moved to item.ts — it
// renders a task-item child, not a section/board/detail concern. Re-exported
// above for backward-compat import paths.

// ── P10 — Reminder chip builder ───────────────────────────────────────────────

/**
 * buildReminderChips — render a set of reminder chips for display.
 *
 * Each chip shows a Bell icon + human-readable label from `formatReminderLabel`.
 * If `onRemove` is provided each chip also gets an × button.
 *
 * Returns null when `reminders` is empty so callers can skip appending.
 * No innerHTML — createElement + textContent only.
 */
export function buildReminderChips(
  reminders: ReminderDto[],
  onRemove?: (index: number) => void,
): HTMLElement | null {
  if (reminders.length === 0) return null;

  const chipsEl = document.createElement('div');
  chipsEl.className = 'reminder-chips';
  chipsEl.setAttribute('aria-label', 'Reminders');

  reminders.forEach((r, idx) => {
    const chip = document.createElement('span');
    chip.className = 'reminder-chip text-caption2';

    const bellIcon = document.createElement('i');
    bellIcon.setAttribute('data-lucide', 'bell');
    bellIcon.setAttribute('aria-hidden', 'true');
    chip.appendChild(bellIcon);

    const label = document.createElement('span');
    label.textContent = formatReminderLabel(r);
    chip.appendChild(label);

    if (onRemove) {
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'reminder-chip__remove';
      removeBtn.setAttribute('aria-label', `Remove reminder: ${formatReminderLabel(r)}`);
      removeBtn.textContent = '×';
      const capturedIdx = idx;
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        onRemove(capturedIdx);
      });
      chip.appendChild(removeBtn);
    }

    chipsEl.appendChild(chip);
  });

  return chipsEl;
}

/**
 * buildReminderEditor — inline editor section for P10.
 *
 * Renders:
 *   - Current reminder chips (removable).
 *   - "+ Add reminder" button that reveals a dropdown with preset options.
 *
 * Calls `onSaveReminders(taskId, newList)` whenever the list changes.
 * No innerHTML — createElement + textContent only.
 */
export function buildReminderEditor(
  taskId: string,
  reminders: ReminderDto[],
  onSaveReminders: (taskId: string, reminders: Array<{ kind: string; value: string }>) => void,
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'task-detail__reminders';
  section.setAttribute('aria-label', 'Reminders');

  const heading = document.createElement('h3');
  heading.className = 'task-detail__reminders-heading text-subheadline';
  heading.textContent = 'Reminders';
  section.appendChild(heading);

  // Mutable copy of reminders — keeps local state until save.
  const current: Array<{ kind: string; value: string }> = reminders.map((r) => ({
    kind: r.kind,
    value: r.value,
  }));

  const refreshChips = () => {
    const existing = section.querySelector('.reminder-chips');
    if (existing) existing.remove();
    if (current.length > 0) {
      const chips = buildReminderChips(current as ReminderDto[], (idx) => {
        current.splice(idx, 1);
        refreshChips();
        onSaveReminders(taskId, [...current]);
      });
      if (chips) section.insertBefore(chips, addBtn);
    }
  };

  // Preset relative options.
  const RELATIVE_PRESETS = [
    { label: '30 minutes before', value: '-30m' },
    { label: '1 hour before', value: '-1h' },
    { label: '1 day before', value: '-1d' },
    { label: '2 days before', value: '-2d' },
    { label: '1 week before', value: '-1w' },
  ];

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'reminder-add-btn tap-target';
  addBtn.setAttribute('aria-label', 'Add reminder');
  addBtn.setAttribute('aria-expanded', 'false');
  addBtn.setAttribute('aria-haspopup', 'listbox');

  const bellPlusIcon = document.createElement('i');
  bellPlusIcon.setAttribute('data-lucide', 'bell-plus');
  bellPlusIcon.setAttribute('aria-hidden', 'true');
  addBtn.appendChild(bellPlusIcon);

  const addBtnLabel = document.createElement('span');
  addBtnLabel.textContent = 'Add reminder';
  addBtn.appendChild(addBtnLabel);

  // Dropdown list (hidden until addBtn is clicked).
  const dropdown = document.createElement('ul');
  dropdown.className = 'reminder-add-dropdown hidden';
  dropdown.setAttribute('role', 'listbox');
  dropdown.setAttribute('aria-label', 'Choose reminder time');

  for (const preset of RELATIVE_PRESETS) {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    const optBtn = document.createElement('button');
    optBtn.type = 'button';
    optBtn.className = 'reminder-add-dropdown__option';
    optBtn.textContent = preset.label;
    optBtn.addEventListener('click', () => {
      current.push({ kind: 'relative', value: preset.value });
      dropdown.classList.add('hidden');
      addBtn.setAttribute('aria-expanded', 'false');
      refreshChips();
      onSaveReminders(taskId, [...current]);
    });
    li.appendChild(optBtn);
    dropdown.appendChild(li);
  }

  addBtn.addEventListener('click', () => {
    const expanded = addBtn.getAttribute('aria-expanded') === 'true';
    dropdown.classList.toggle('hidden', expanded);
    addBtn.setAttribute('aria-expanded', String(!expanded));
  });

  // Close dropdown when clicking outside.
  document.addEventListener('click', (e: Event) => {
    if (!section.contains(e.target as Node)) {
      dropdown.classList.add('hidden');
      addBtn.setAttribute('aria-expanded', 'false');
    }
  }, { once: false });

  section.appendChild(addBtn);
  section.appendChild(dropdown);

  // Render initial chips.
  refreshChips();

  return section;
}
