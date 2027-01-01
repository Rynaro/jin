/**
 * ListsController — Stimulus controller for the Lists sidebar rail (P3, S5).
 *
 * Data flow (S5 — Approach §4, the rail is the single source of truth for scope):
 *   loadLists() → listLists() + listTasks() → computeSidebarCounts()
 *     → renderSmartViews() (Smart Views group) + renderListsSidebar() (Lists group)
 *
 * Selecting a scope:
 *   Row click (smart view OR list) → selectScope() → re-renders the rail's
 *   own active-row indicator → dispatches `jin:scope-changed { scope }`
 *   → TasksController#setScope picks it up (data-action on the tasks section).
 *   The OLD mechanism (writing into a shared `<select>` and dispatching a
 *   `change` event) is retired along with `#tasks-list-filter` (AC-S5-07);
 *   this is the one control for scope now (AC-S5-09).
 *
 * Live counts (S5 action plan item 5 — Approach §8 [R1]):
 *   TasksController's `mutate()` chokepoint already dispatches
 *   `jin:tasks-changed` on every successful task mutation. This controller
 *   ADDS THE LISTENER (`jin:tasks-changed@window->lists#handleTasksChanged`)
 *   — it does not, and must not, add a second dispatch anywhere (AC-X-08).
 *   `jin:tasks-changed` originates from the tasks <section> — an ANCESTOR of
 *   this rail's own element — so the listener needs the `@window` global
 *   target (Stimulus): a plain, unscoped `data-action` on a descendant can
 *   never observe an event bubbling from one of its own ancestors.
 *
 * Rail sync for a controller-initiated scope switch (AC-S3-08's deep link):
 *   when TasksController switches scope on its own (the target task lives
 *   outside the active scope), it dispatches `jin:scope-set` — a DIFFERENT
 *   event from `jin:scope-changed` on purpose, so this controller can update
 *   its OWN active-row indicator without re-dispatching `jin:scope-changed`
 *   right back at TasksController (which already reloaded; re-dispatching
 *   would just repeat the same reload for no reason).
 *
 * CRUD (all via native <dialog> — NO window.prompt):
 *   Create: openCreate → createDialog.showModal() → saveCreate → createList → reload
 *   Edit:   openEdit(list) → editDialog.showModal() → saveEdit → editList → reload
 *   Recolor: recolor picker inside edit dialog (palette swatches)
 *   Delete: openDelete(list) → deleteDialog.showModal() → confirmDelete → deleteList → reload
 *
 * Connect pattern: data-controller="lists" on the lists rail <div>.
 *
 * Targets:
 *   smartViewsList    — <ul> for the four smart-view rows (S5)
 *   sidebarList       — <ul> for list rows
 *   createDialog      — <dialog> for new list creation
 *   createNameInput   — <input> for new list name
 *   createColorPicker — container for palette color swatches (create form)
 *   createError       — <p class="form-error"> inside createDialog
 *   editDialog        — <dialog> for editing an existing list
 *   editNameInput     — <input> for edited list name
 *   editColorPicker   — container for palette color swatches (edit form)
 *   editError         — <p class="form-error"> inside editDialog
 *   deleteDialog      — <dialog> for delete confirmation
 *   deleteMessage     — <p> inside deleteDialog (list name / confirm copy)
 *
 * Actions:
 *   lists#openCreate            — new list button click
 *   lists#closeCreate           — cancel inside createDialog
 *   lists#saveCreate            — form submit inside createDialog
 *   lists#closeEdit             — cancel inside editDialog
 *   lists#saveEdit              — form submit inside editDialog
 *   lists#closeDelete           — cancel inside deleteDialog
 *   lists#confirmDelete         — confirm button inside deleteDialog
 *   lists#handleTasksChanged    — jin:tasks-changed@window (S5 live counts)
 *   lists#handleScopeSet        — jin:scope-set@window (S5 rail sync)
 */

import { Controller } from '@hotwired/stimulus';
import { listLists, listTasks, createList, editList, deleteList, reorderList, previewWorkflowSetup, applyWorkflowSetup, type WorkflowSetupPreview } from '../invoke';
import { isJinErrorDto, toSyntheticErrorDto } from '../types/error';
import { renderListsSidebar, renderSmartViews, updateRailCounts } from '../lib/lists/render';
import { defaultListIcon, isListIdentityIcon, LIST_IDENTITY_ICONS, listGlyph } from '../lib/lists/identity';
import { computeSidebarCounts, type SidebarCounts } from '../lib/lists/counts';
import type { TaskScope } from '../lib/tasks/scopes';
import { initIcons } from '../lib/icons';
import type { ListDto, TaskDto } from '../types/dto';
import { JinModal } from '../lib/ui/modal';
import { applyJinColor, createJinColorPicker, type JinColorPicker } from '../lib/ui/color_picker';

const EMPTY_COUNTS: SidebarCounts = { smartViews: { inbox: 0, today: 0, upcoming: 0, flexible: 0 }, lists: {} };

export default class ListsController extends Controller {
  // ── Targets ───────────────────────────────────────────────────────────────
  static targets = [
    'smartViewsList',
    'sidebarList',
    'createDialog',
    'createNameInput',
    'createColorPicker',
    'createIconPicker',
    'createError',
    'editDialog',
    'editNameInput',
    'editColorPicker',
    'editIconPicker',
    'editError',
    'deleteDialog',
    'deleteMessage',
  ];

  declare smartViewsListTarget: HTMLElement;
  declare hasSmartViewsListTarget: boolean;
  declare sidebarListTarget: HTMLElement;
  declare hasSidebarListTarget: boolean;
  declare createDialogTarget: HTMLDialogElement;
  declare hasCreateDialogTarget: boolean;
  declare createNameInputTarget: HTMLInputElement;
  declare createColorPickerTarget: HTMLElement;
  declare createIconPickerTarget: HTMLElement;
  declare createErrorTarget: HTMLElement;
  declare editDialogTarget: HTMLDialogElement;
  declare hasEditDialogTarget: boolean;
  declare editNameInputTarget: HTMLInputElement;
  declare editColorPickerTarget: HTMLElement;
  declare editIconPickerTarget: HTMLElement;
  declare editErrorTarget: HTMLElement;
  declare deleteDialogTarget: HTMLDialogElement;
  declare hasDeleteDialogTarget: boolean;
  declare deleteMessageTarget: HTMLElement;

  // ── State ─────────────────────────────────────────────────────────────────
  private pendingEditId: string | null = null;
  private pendingEditColor: string = 'accent';
  private pendingEditIcon = 'list';
  private pendingDeleteId: string | null = null;
  private pendingDeleteDoing = 0;
  private pendingDeleteReady = false;
  private pendingCreateColor: string = 'accent';
  private pendingCreateIcon = 'list';
  private createIconTouched = false;
  private createSession = 0;
  private createSavingSession: number | null = null;

  // ── S5: scope model (Approach §4) — the rail is the single source of truth
  // for "where the user is". Cached alongside the raw lists + client-side
  // counts so the active-row indicator and the badges can be re-rendered
  // without a network round-trip whenever ONLY the scope changes.
  private lists: ListDto[] = [];
  private loadGeneration = 0;
  private counts: SidebarCounts = EMPTY_COUNTS;
  private activeScope: TaskScope = { kind: 'smart', id: 'inbox' };

  // ── S4: JinModal instances (in-place; dialog elements stay in the lists rail) ──
  /** JinModal wrapper for the New List creation dialog. */
  private _createModal: JinModal | null = null;
  // The create dialog lives in the shared modal root so the workspace's New
  // list or board action works while the navigation drawer is hidden/inert.
  // Keep element references before relocation; Stimulus targets cannot cross
  // the controller's original DOM boundary.
  private createElements: {
    dialog: HTMLDialogElement;
    name: HTMLInputElement;
    colors: HTMLElement;
    icons: HTMLElement;
    error: HTMLElement;
  } | null = null;
  /** JinModal wrapper for the Edit List dialog. */
  private _editModalInstance: JinModal | null = null;
  /** JinModal wrapper for the Delete List confirm dialog. */
  private _deleteModal: JinModal | null = null;
  private readonly _colorPickers = new Map<HTMLElement, JinColorPicker>();
  private _setupModal: JinModal | null = null;
  private setupRequestVersion = 0;
  private setupBusy = false;

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  connect(): void {
    // S4: adopt the three lists dialogs via JinModal.fromElement with host:'in-place'
    // so they stay inside the lists rail section (Stimulus targets like
    // createNameInputTarget remain accessible) while gaining the JinModal lifecycle
    // (header, close button, backdrop/Escape handling) and the action-dialog CSS.
    if (this.hasCreateDialogTarget) {
      const dialog = this.createDialogTarget;
      this.createElements = {
        dialog,
        name: this.createNameInputTarget,
        colors: this.createColorPickerTarget,
        icons: this.createIconPickerTarget,
        error: this.createErrorTarget,
      };
      this._createModal = JinModal.fromElement(dialog, {
        host: 'modal-root',
        onPrimary: () => void this.saveCreate(),
        onSecondary: () => this.closeCreate(),
      });
    }
    if (this.hasEditDialogTarget) {
      this._editModalInstance = JinModal.fromElement(this.editDialogTarget, {
        host: 'in-place',
        onPrimary: () => void this.saveEdit(),
        onSecondary: () => this.closeEdit(),
      });
    }
    if (this.hasDeleteDialogTarget) {
      // The delete button uses .btn-danger (not .btn-primary), so we wire it
      // manually before fromElement strips its data-action attribute.
      const deleteBtn = this.deleteDialogTarget.querySelector<HTMLButtonElement>('.btn-danger');
      if (deleteBtn) {
        deleteBtn.addEventListener('click', () => void this.confirmDelete());
      }
      this._deleteModal = JinModal.fromElement(this.deleteDialogTarget, {
        host: 'in-place',
        onSecondary: () => this.closeDelete(),
      });
    }

    void this.loadLists();
  }

  disconnect(): void {
    this.setupRequestVersion++;
    this._setupModal?.destroy();
    this._setupModal = null;
    this._colorPickers.forEach(picker => picker.destroy());
    this._colorPickers.clear();
    this._createModal?.destroy();
    this._createModal = null;
    this.createElements = null;
    this._editModalInstance?.destroy();
    this._editModalInstance = null;
    this._deleteModal?.destroy();
    this._deleteModal = null;
  }

  // ── S1: guarded() — Approach §8 (ListsController gets guarded(), not
  // mutate(): list CRUD is not one of the six task-mutating calls in AC-X-08,
  // so it does not dispatch jin:tasks-changed). Catches a rejection, wraps a
  // non-JinErrorDto into a synthetic one (types/error.ts#toSyntheticErrorDto
  // — shared with TasksController so a string InvokeError rejection is never
  // discarded), dispatches app:error, and resolves to undefined instead of
  // throwing.

  private async guarded<T>(op: () => Promise<T>, ctx: string): Promise<T | undefined> {
    try {
      return await op();
    } catch (err: unknown) {
      const dto = isJinErrorDto(err) ? err : toSyntheticErrorDto(err, ctx);
      this.dispatch('error', { detail: dto, prefix: 'app', bubbles: true });
      return undefined;
    }
  }

  // ── Load ──────────────────────────────────────────────────────────────────

  /**
   * loadLists — refetch both the lists AND the full task set, recompute
   * client-side counts, and re-render the rail. Runs on connect, after list
   * CRUD, on a drag-reorder, AND (S5) on every `jin:tasks-changed` — the
   * event this controller ADDS THE LISTENER for; the dispatch stays owned
   * entirely by TasksController's `mutate()` chokepoint (AC-X-08).
   */
  async loadLists(): Promise<void> {
    const generation = ++this.loadGeneration;
    const [lists, tasks] = await Promise.all([
      this.guarded(() => listLists(), 'loadLists'),
      this.guarded(() => listTasks(), 'loadLists:listTasks'),
    ]);
    if (generation !== this.loadGeneration || !this.element.isConnected) return;
    if (lists === undefined) return;
    this.applySnapshot(lists, tasks ?? []);
  }

  private applySnapshot(lists: ListDto[], tasks: TaskDto[]): void {

    // S5 (AC-S5-03/05): counts are computed CLIENT-SIDE from the fetched
    // task set — never from `ListDto.task_count`, which counts `done` tasks
    // too and would make the badge lie again the moment a task completes.
    // A `listTasks()` failure is non-fatal: the rail still renders, just
    // with zeroed counts rather than stale ones.
    const counts = computeSidebarCounts(tasks, lists);
    // Task counts and section membership can change without changing any
    // navigation row. Keep the latest DTOs for actions while retaining those
    // controls and their focus when only the badges have changed.
    const navigationFields = (items: typeof lists) => items.map((list) => ({
      id: list.id, name: list.name, color: list.color, icon: list.icon,
      position: list.position, workflow_kind: list.workflow_kind, is_default: list.is_default,
    }));
    const sameNavigation = JSON.stringify(navigationFields(lists)) === JSON.stringify(navigationFields(this.lists));
    const sameCounts = JSON.stringify(counts) === JSON.stringify(this.counts);
    this.lists = lists;
    this.counts = counts;
    if (!sameNavigation) {
      this.renderRail();
      initIcons();
    } else if (!sameCounts) {
      updateRailCounts(this.hasSidebarListTarget ? this.sidebarListTarget : null,
        this.hasSmartViewsListTarget ? this.smartViewsListTarget : null, counts);
    }
  }

  /** renderRail — repaint the Smart Views + Lists groups from cached state. */
  private renderRail(): void {
    if (this.hasSmartViewsListTarget) {
      renderSmartViews(this.smartViewsListTarget, this.counts, this.activeScope, {
        onSelect: (id) => this.selectScope({ kind: 'smart', id }),
      });
    }

    if (this.hasSidebarListTarget) {
      renderListsSidebar(this.sidebarListTarget, this.lists, {
        counts: this.counts.lists,
        activeScope: this.activeScope,
        onSelect: (listId) => this.selectScope({ kind: 'list', id: listId }),
        onEditRequest: (list) => this.openEditDialog(this.lists.find((item) => item.id === list.id) ?? list),
        onDeleteRequest: (list) => this.openDeleteDialog(this.lists.find((item) => item.id === list.id) ?? list),
        onSetupRequest: (list) => this.openSetupDialog(this.lists.find((item) => item.id === list.id) ?? list),
        onReorder: (listId, position) => void this.handleReorder(listId, position),
      });
    }
  }

  // ── Select a scope (S5 — the rail owns scope) ─────────────────────────────

  /**
   * selectScope — a rail click (smart view or list row). Updates the active-
   * row indicator immediately (no round-trip needed for that), then
   * dispatches `jin:scope-changed` so TasksController reloads for the new
   * scope. One control, one concept — replaces the old
   * write-into-a-shared-select-and-fire-a-change-event mechanism entirely
   * (AC-S5-07/09).
   */
  private selectScope(scope: TaskScope): void {
    this.activeScope = scope;
    this.renderRail();
    this.dispatch('scope-changed', { detail: { scope }, prefix: 'jin', bubbles: true });
  }

  /**
   * handleTasksChanged — S5 live counts (action plan item 5). Listens for
   * the `jin:tasks-changed` event TasksController's `mutate()` chokepoint
   * already dispatches on every successful task mutation (Approach §8
   * [R1]) — this is the ADDED listener, never a second dispatch. Wired via
   * `jin:tasks-changed@window->lists#handleTasksChanged` because the event
   * originates on the tasks <section>, an ANCESTOR of this rail's own
   * element — a plain data-action here could never observe it.
   */
  handleTasksChanged(event?: Event): void {
    if ((event as CustomEvent<{ refreshOwner?: string }> | undefined)?.detail?.refreshOwner === 'tasks') {
      ++this.loadGeneration;
      return;
    }
    void this.loadLists();
  }

  handleTasksSnapshot(event: Event): void {
    const snapshot = (event as CustomEvent<{ lists: ListDto[]; tasks: TaskDto[] } | { failed: true } | null>).detail;
    if (!snapshot || 'failed' in snapshot) {
      void this.loadLists();
      return;
    }
    const { lists, tasks } = snapshot;
    ++this.loadGeneration;
    if (this.element.isConnected) this.applySnapshot(lists, tasks);
  }

  /**
   * handleScopeSet — S5 rail sync for a scope switch TasksController makes
   * on its OWN initiative (AC-S3-08's deep link: the target task lives
   * outside the active scope). Updates only this controller's active-row
   * indicator; it must NOT re-dispatch `jin:scope-changed` — TasksController
   * already reloaded for the new scope, so re-dispatching would just repeat
   * that reload for nothing. A distinct event name from `jin:scope-changed`
   * on purpose (see the class doc comment).
   */
  handleScopeSet(event: Event): void {
    const ce = event as CustomEvent<{ scope: TaskScope }>;
    if (!ce.detail?.scope) return;
    this.activeScope = ce.detail.scope;
    this.renderRail();
  }

  /**
   * handleReorder — AC-S5-08: wire the previously-dead `reorderList(id,
   * position)` bridge call. `position` is already a fresh rank key computed
   * by the render layer's `between()` call (lib/lists/render.ts) — this is
   * a thin guarded() pass-through (list CRUD, not one of the six
   * task-mutating calls in AC-X-08, so guarded() not mutate()).
   */
  private async handleReorder(listId: string, position: string): Promise<void> {
    const result = await this.guarded(() => reorderList(listId, position), 'handleReorder');
    if (result === undefined) return;
    void this.loadLists();
  }

  private openSetupDialog(list: ListDto): void {
    if (list.workflow_kind) return;
    this.setupRequestVersion++;
    this._setupModal?.destroy();
    this.setupBusy = false;
    const modal = new JinModal({ title: `Set up ${list.name}`, ariaLabel: `Set up ${list.name}` });
    this._setupModal = modal;
    const body = document.createElement('div');
    body.className = 'tasks-workflow-setup';
    const intro = document.createElement('p');
    intro.textContent = 'Choose how this existing work should be organized. Your tasks and groups are kept.';
    body.append(intro);
    const choices = document.createElement('fieldset');
    choices.className = 'tasks-workflow-choices';
    const legend = document.createElement('legend');
    legend.textContent = 'Workflow';
    choices.append(legend);
    const radioName = `setup-kind-${list.id}`;
    for (const [value, title, description] of [
      ['checklist', 'List', 'A simple unchecked and completed list. In Progress tasks become unchecked.'],
      ['board', 'Board', 'Queue, In Progress, and Done columns. Task statuses stay where they are.'],
    ] as const) {
      if (list.id === 'inbox' && value === 'board') continue;
      const label = document.createElement('label');
      label.className = 'tasks-workflow-choice';
      const input = document.createElement('input');
      input.type = 'radio'; input.name = radioName; input.value = value;
      input.checked = value === 'checklist';
      const copy = document.createElement('span');
      const strong = document.createElement('strong'); strong.textContent = title;
      const detail = document.createElement('small'); detail.textContent = description;
      copy.append(strong, detail); label.append(input, copy); choices.append(label);
    }
    body.append(choices);
    const summary = document.createElement('p');
    summary.className = 'tasks-workflow-setup__summary';
    summary.setAttribute('aria-live', 'polite');
    body.append(summary);
    const error = document.createElement('p');
    error.className = 'form-error';
    error.setAttribute('role', 'alert');
    body.append(error);
    modal.setBody(body);
    const footer = document.createElement('div');
    footer.className = 'tasks-workflow-setup__actions';
    const cancel = document.createElement('button');
    cancel.type = 'button'; cancel.className = 'btn-secondary'; cancel.textContent = 'Cancel';
    const apply = document.createElement('button');
    apply.type = 'button'; apply.className = 'btn-primary'; apply.textContent = 'Set up'; apply.disabled = true;
    footer.append(cancel, apply); modal.setFooter(footer);
    cancel.addEventListener('click', () => { this.setupRequestVersion++; modal.close(); });
    let preview: WorkflowSetupPreview | null = null;
    const refresh = async (preserveApplyError = false): Promise<void> => {
      const version = ++this.setupRequestVersion;
      const target = choices.querySelector<HTMLInputElement>('input:checked')?.value === 'board' ? 'board' : 'checklist';
      apply.disabled = true; preview = null;
      if (!preserveApplyError) error.textContent = '';
      summary.textContent = 'Checking existing tasks…';
      try {
        const next = await previewWorkflowSetup(list.id, target);
        if (version !== this.setupRequestVersion || this._setupModal !== modal) return;
        preview = next;
        const mapping = target === 'checklist' && next.doing ? ` ${next.doing} In Progress task${next.doing === 1 ? '' : 's'} will become unchecked.` : '';
        summary.textContent = `${next.todo} unchecked · ${next.doing} in progress · ${next.done} done · ${next.cancelled} cancelled · ${next.subtasks} subtasks.${mapping}`;
        apply.disabled = false;
      } catch (cause) {
        if (version !== this.setupRequestVersion || this._setupModal !== modal) return;
        summary.textContent = '';
        error.textContent = isJinErrorDto(cause) ? cause.message
          : toSyntheticErrorDto(cause, 'Could not inspect this list.').message;
      }
    };
    choices.addEventListener('change', () => void refresh());
    apply.addEventListener('click', () => void (async () => {
      if (!preview || this.setupBusy) return;
      const selected = preview;
      const version = this.setupRequestVersion;
      this.setupBusy = true; apply.disabled = true; cancel.disabled = true;
      error.textContent = ''; summary.textContent = 'Setting up your workflow…';
      try {
        await applyWorkflowSetup(list.id, selected.target, selected.snapshot, crypto.randomUUID());
        if (version !== this.setupRequestVersion || this._setupModal !== modal) return;
        modal.close(); this._setupModal = null; modal.destroy();
        await this.loadLists();
        this.dispatch('tasks-changed', { prefix: 'jin', bubbles: true });
      } catch (cause) {
        if (version !== this.setupRequestVersion || this._setupModal !== modal) return;
        error.textContent = isJinErrorDto(cause) ? cause.message
          : toSyntheticErrorDto(cause, 'Could not set up this workflow. Try again.').message;
        await refresh(true);
      } finally {
        if (this._setupModal === modal) {
          this.setupBusy = false; cancel.disabled = false;
          apply.disabled = preview === null;
        }
      }
    })());
    modal.open();
    void refresh();
  }

  // ── Create ────────────────────────────────────────────────────────────────

  openCreate(): void {
    // S4: use _createModal instead of createDialogTarget.showModal()
    if (!this._createModal || !this.createElements) return;
    ++this.createSession;
    const { dialog, name, colors, icons, error } = this.createElements;
    this.pendingCreateColor = 'accent';
    this.pendingCreateIcon = defaultListIcon('checklist');
    this.createIconTouched = false;
    name.value = '';
    dialog.querySelector<HTMLInputElement>('input[name="lists-create-kind"][value="checklist"]')!.checked = true;
    error.textContent = '';
    error.classList.add('hidden');
    this.renderColorPicker(colors, this.pendingCreateColor, (color) => {
      this.pendingCreateColor = color;
      this.renderIconPicker(icons, this.pendingCreateIcon, color, 'checklist', icon => {
        this.pendingCreateIcon = icon;
        this.createIconTouched = true;
      });
    });
    this.renderIconPicker(icons, this.pendingCreateIcon, this.pendingCreateColor, 'checklist', icon => {
      this.pendingCreateIcon = icon;
      this.createIconTouched = true;
    });
    dialog.removeEventListener('change', this.handleCreateWorkflowChange);
    dialog.addEventListener('change', this.handleCreateWorkflowChange);
    this._createModal.open();
  }

  closeCreate(): void {
    ++this.createSession;
    this._createModal?.close();
  }

  async saveCreate(event?: Event): Promise<void> {
    event?.preventDefault();
    if (!this.createElements) return;
    const { dialog, error } = this.createElements;
    const name = this.createElements.name.value.trim();
    if (!name) {
      error.textContent = 'List name cannot be empty.';
      error.classList.remove('hidden');
      return;
    }

    const session = this.createSession;
    if (this.createSavingSession === session) return;
    this.createSavingSession = session;
    const createButton = dialog.querySelector<HTMLButtonElement>('.btn-primary');
    if (createButton) createButton.disabled = true;

    try {
      const kind = dialog.querySelector<HTMLInputElement>('input[name="lists-create-kind"]:checked')?.value === 'board' ? 'board' : 'checklist';
      const created = await createList({ name, color: this.pendingCreateColor, icon: this.pendingCreateIcon, workflow_kind: kind });
      const stillCurrent = this.createSession === session && dialog.open;
      if (stillCurrent) this.closeCreate();
      await this.loadLists();
      if (stillCurrent && this.createSession === session + 1 && created?.id) {
        this.selectScope({ kind: 'list', id: created.id });
      }
    } catch (err: unknown) {
      // Inline form error (JinErrorDto) beats a generic toast — the user is
      // mid-form. The non-JinErrorDto branch still must not swallow silently.
      if (this.createSession === session && isJinErrorDto(err)) {
        error.textContent = err.message;
        error.classList.remove('hidden');
      } else if (this.createSession === session) {
        this.dispatch('error', { detail: toSyntheticErrorDto(err, 'saveCreate'), prefix: 'app', bubbles: true });
      }
    } finally {
      if (this.createSavingSession === session) this.createSavingSession = null;
      if (createButton) createButton.disabled = false;
    }
  }

  // ── Edit ──────────────────────────────────────────────────────────────────

  private openEditDialog(list: ListDto): void {
    // S4: use _editModalInstance instead of editDialogTarget.showModal()
    if (!this._editModalInstance) return;
    this.pendingEditId = list.id;
    this.pendingEditColor = list.color;
    this.pendingEditIcon = list.icon;
    this.editNameInputTarget.value = list.name;
    this.editErrorTarget.textContent = '';
    this.editErrorTarget.classList.add('hidden');
    this.renderColorPicker(this.editColorPickerTarget, list.color, (color) => {
      this.pendingEditColor = color;
      this.renderIconPicker(this.editIconPickerTarget, this.pendingEditIcon, color, list.workflow_kind, icon => {
        this.pendingEditIcon = icon;
      });
    });
    this.renderIconPicker(this.editIconPickerTarget, list.icon, list.color, list.workflow_kind, icon => {
      this.pendingEditIcon = icon;
    });
    this._editModalInstance.open();
  }

  closeEdit(): void {
    this.pendingEditId = null;
    this._editModalInstance?.close();
  }

  async saveEdit(event?: Event): Promise<void> {
    event?.preventDefault();
    if (!this.pendingEditId) return;

    const name = this.editNameInputTarget.value.trim();
    if (!name) {
      this.editErrorTarget.textContent = 'List name cannot be empty.';
      this.editErrorTarget.classList.remove('hidden');
      return;
    }

    const id = this.pendingEditId;
    try {
      const updated = await editList(id, { name, color: this.pendingEditColor, icon: this.pendingEditIcon });
      this.closeEdit();
      await this.loadLists();
      this.dispatch('list-updated', { detail: { list: updated }, prefix: 'jin', bubbles: true });
    } catch (err: unknown) {
      // Inline form error (JinErrorDto) beats a generic toast — the user is
      // mid-form. The non-JinErrorDto branch still must not swallow silently.
      if (isJinErrorDto(err)) {
        this.editErrorTarget.textContent = err.message;
        this.editErrorTarget.classList.remove('hidden');
      } else {
        this.dispatch('error', { detail: toSyntheticErrorDto(err, 'saveEdit'), prefix: 'app', bubbles: true });
      }
    }
  }

  // ── Delete ────────────────────────────────────────────────────────────────

  private async openDeleteDialog(list: ListDto): Promise<void> {
    // S4: use _deleteModal instead of deleteDialogTarget.showModal()
    if (!this._deleteModal) return;
    this.pendingDeleteId = list.id;
    this.pendingDeleteDoing = 0;
    this.pendingDeleteReady = false;
    const deleteButton = this.deleteDialogTarget.querySelector<HTMLButtonElement>('.btn-danger');
    if (deleteButton) deleteButton.disabled = true;
    this.deleteMessageTarget.textContent = `Checking tasks in "${list.name}"…`;
    this._deleteModal.open();
    try {
      const members = await listTasks({ list: list.id });
      if (this.pendingDeleteId !== list.id) return;
      this.pendingDeleteDoing = members.filter((task) => task.status === 'doing').length;
      this.deleteMessageTarget.textContent = `Delete "${list.name}"? Tasks in this list will be moved to Inbox.`;
      if (this.pendingDeleteDoing) this.deleteMessageTarget.textContent += ` ${this.pendingDeleteDoing} In Progress task${this.pendingDeleteDoing === 1 ? '' : 's'} will become unchecked.`;
      this.pendingDeleteReady = true;
      if (deleteButton) deleteButton.disabled = false;
    } catch (cause) {
      if (this.pendingDeleteId === list.id) this.deleteMessageTarget.textContent = cause instanceof Error ? cause.message : 'Could not inspect tasks. Try again.';
    }
  }

  closeDelete(): void {
    this.pendingDeleteId = null;
    this.pendingDeleteReady = false;
    this._deleteModal?.close();
  }

  async confirmDelete(): Promise<void> {
    if (!this.pendingDeleteId || !this.pendingDeleteReady) return;
    const id = this.pendingDeleteId;
    this.closeDelete();

    const result = await this.guarded(() => deleteList(id, this.pendingDeleteDoing > 0), 'confirmDelete');
    if (result === undefined) return;
    void this.loadLists();
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  /**
   * renderColorPicker — render a palette swatch grid into a container.
   * Each swatch is a <button> with data-color; clicking it updates pendingColor
   * and highlights the active swatch.
   */
  private renderColorPicker(
    container: HTMLElement,
    activeColor: string,
    onPick: (color: string) => void
  ): void {
    this._colorPickers.get(container)?.destroy();
    const picker = createJinColorPicker({ value: activeColor, label: 'Choose a list color', onPick });
    this._colorPickers.set(container, picker);
    container.className = 'lists-color-picker';
    container.replaceChildren(picker.element);
  }

  private readonly handleCreateWorkflowChange = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    if (input.name !== 'lists-create-kind' || !input.checked || this.createIconTouched) return;
    const kind = input.value === 'board' ? 'board' : 'checklist';
    this.pendingCreateIcon = defaultListIcon(kind);
    if (!this.createElements) return;
    this.renderIconPicker(this.createElements.icons, this.pendingCreateIcon, this.pendingCreateColor, kind, icon => {
      this.pendingCreateIcon = icon;
      this.createIconTouched = true;
    });
  };

  /** A concise, named Lucide set keeps a list recognisable without turning its identity into decoration. */
  private renderIconPicker(
    container: HTMLElement,
    activeIcon: string,
    color: string,
    workflow: ListDto['workflow_kind'],
    onPick: (icon: string) => void,
  ): void {
    const picker = document.createElement('div');
    picker.className = 'lists-icon-picker';
    applyJinColor(picker, color);
    picker.setAttribute('role', 'group');
    picker.setAttribute('aria-label', 'Choose a list symbol');

    const choices = isListIdentityIcon(activeIcon)
      ? LIST_IDENTITY_ICONS
      : [{ name: activeIcon, label: 'Current symbol' } as const, ...LIST_IDENTITY_ICONS];
    const buttons: Array<{ choice: typeof choices[number]; button: HTMLButtonElement }> = [];
    for (const choice of choices) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'lists-icon-picker__choice';
      button.setAttribute('aria-label', choice.label);
      button.setAttribute('aria-pressed', String(choice.name === activeIcon));
      button.dataset.icon = choice.name;
      const glyph = document.createElement('i');
      glyph.setAttribute('data-lucide', listGlyph(choice.name, workflow));
      glyph.setAttribute('aria-hidden', 'true');
      button.appendChild(glyph);
      picker.appendChild(button);
      buttons.push({ choice, button });
    }
    const preview = document.createElement('span');
    preview.className = 'lists-icon-picker__preview';
    preview.setAttribute('aria-hidden', 'true');
    const previewGlyph = document.createElement('i');
    previewGlyph.setAttribute('data-lucide', listGlyph(activeIcon, workflow));
    preview.appendChild(previewGlyph);
    picker.appendChild(preview);
    for (const { choice, button } of buttons) {
      button.addEventListener('click', () => {
        onPick(choice.name);
        buttons.forEach(candidate => candidate.button.setAttribute('aria-pressed', String(candidate.choice.name === choice.name)));
        const replacement = document.createElement('i');
        replacement.setAttribute('data-lucide', listGlyph(choice.name, workflow));
        replacement.setAttribute('aria-hidden', 'true');
        preview.replaceChildren(replacement);
        initIcons(preview);
      });
    }
    container.replaceChildren(picker);
    initIcons(container);
  }
}
