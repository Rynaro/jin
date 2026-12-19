/**
 * render.ts — DOM rendering functions for the Today/Agenda view.
 *
 * Extracted from the controller so they can be unit-tested directly in jsdom
 * without starting a Stimulus application. All rendering uses <template>
 * cloning (HTML-first Stimulus pattern). No raw innerHTML string injection —
 * only template cloning + textContent/attribute assignment.
 *
 * The controller (TodayController) calls these functions as a thin adapter.
 *
 * Tested by: src/__tests__/today_controller.test.ts
 */

import type { AgendaEventDto, AgendaTaskDto, TodayFocusEventDto } from '../../types/dto';
import type { AgendaRowPresentation, GroupedAgenda } from './transform';
import { applyCalendarColor, calendarMembershipIdentity } from '../calendar/colors';
import { eventMessage } from '../events/locale';
import { sourceBadgeLabel, sourceBadgeIcon, isRecurring } from './transform';
import { formatTaskDueCompact } from '../tasks/transform';

// ── Interface types ───────────────────────────────────────────────────────────

/** References to the named target elements managed by TodayController. */
export interface TodayViewElements {
  allDaySection: HTMLElement;
  allDayList: HTMLElement;
  timedSection: HTMLElement;
  timedList: HTMLElement;
  emptyState: HTMLElement;
  loadingState: HTMLElement;
  focusSection?: HTMLElement;
  focusList?: HTMLElement;
  attentionSection?: HTMLElement;
  attentionList?: HTMLElement;
  dueSection?: HTMLElement;
  dueList?: HTMLElement;
  flexibleSection?: HTMLElement;
  flexibleList?: HTMLElement;
  contextSection?: HTMLElement;
  contextList?: HTMLElement;
  scheduleClear?: HTMLElement;
}

/** References to the <template> elements used for dynamic rows. */
export interface TodayTemplates {
  eventRow: HTMLTemplateElement;
  prepNote: HTMLTemplateElement;
}

/**
 * NavigateCallback — fired when the user activates a task or note link.
 * section: 'tasks' | 'notes'
 * id: the Jin object id to navigate to
 */
export type NavigateCallback = (section: 'events' | 'tasks' | 'notes', id: string) => void;

/** The controller owns persistence; the renderer supplies the affected row. */
export type CompleteTaskCallback = (
  task: AgendaTaskDto,
  controls: { row: HTMLElement; button: HTMLButtonElement; feedback: HTMLElement; status: HTMLElement },
) => void;

// ── Lifecycle helpers ─────────────────────────────────────────────────────────

/**
 * showLoading — show the loading spinner, hide content and empty-state.
 * Called before the today_agenda invoke resolves.
 */
export function showLoading(el: TodayViewElements): void {
  el.loadingState.classList.remove('hidden');
  el.allDaySection.classList.add('hidden');
  el.timedSection.classList.add('hidden');
  el.focusSection?.classList.add('hidden');
  el.attentionSection?.classList.add('hidden');
  el.dueSection?.classList.add('hidden');
  el.flexibleSection?.classList.add('hidden');
  el.contextSection?.classList.add('hidden');
  el.scheduleClear?.classList.add('hidden');
  el.emptyState.classList.add('hidden');
}

/**
 * hideLoading — hide the loading spinner.
 * Called once today_agenda resolves (success or error).
 */
export function hideLoading(el: TodayViewElements): void {
  el.loadingState.classList.add('hidden');
}

/**
 * showEmptyState — show the "nothing scheduled" empty state.
 * Called when isEmpty is true.
 */
export function showEmptyState(el: TodayViewElements): void {
  el.allDaySection.classList.add('hidden');
  el.timedSection.classList.add('hidden');
  el.focusSection?.classList.add('hidden');
  el.attentionSection?.classList.add('hidden');
  el.dueSection?.classList.add('hidden');
  el.flexibleSection?.classList.add('hidden');
  el.contextSection?.classList.add('hidden');
  el.scheduleClear?.classList.add('hidden');
  el.emptyState.classList.remove('hidden');
}

// ── Main render ───────────────────────────────────────────────────────────────

/**
 * renderTodayView — populate the Today view with a GroupedAgenda.
 *
 * - Clears existing event rows in both buckets.
 * - Clones the event-row <template> for each event.
 * - Renders all-day bucket, then timed schedule.
 * - Handles originating_task, prep_notes, source badge, and recurring flag.
 * - Shows the empty state when both buckets are empty.
 * - Fires onNavigate when task or note links are activated.
 */
export function renderTodayView(
  el: TodayViewElements,
  templates: TodayTemplates,
  grouped: GroupedAgenda,
  onNavigate: NavigateCallback,
  onCompleteTask?: CompleteTaskCallback,
): void {
  // Clear stale rows
  el.allDayList.replaceChildren();
  el.timedList.replaceChildren();
  el.focusList?.replaceChildren();
  el.attentionList?.replaceChildren();
  el.dueList?.replaceChildren();
  el.flexibleList?.replaceChildren();
  el.contextList?.replaceChildren();

  if (grouped.isEmpty) {
    showEmptyState(el);
    return;
  }

  // ── All-day bucket ──────────────────────────────────────────────────────────
  const focusStates = focusStateByEventId(grouped);
  if (grouped.allDay.length > 0) {
    for (const event of grouped.allDay) {
      el.allDayList.appendChild(buildEventRow(templates, event, onNavigate, undefined, focusStates.get(event.id)));
    }
    el.allDaySection.classList.remove('hidden');
  } else {
    el.allDaySection.classList.add('hidden');
  }

  // ── Timed schedule ──────────────────────────────────────────────────────────
  if (grouped.timed.length > 0) {
    for (const event of grouped.timed) {
      el.timedList.appendChild(
        buildEventRow(templates, event, onNavigate, grouped.presentationById?.get(event.id), focusStates.get(event.id)),
      );
    }
    el.timedSection.classList.remove('hidden');
  } else {
    el.timedSection.classList.add('hidden');
  }

  renderFocus(el, grouped, onNavigate);
  if (el.attentionSection && el.attentionList) renderTaskLane(el.attentionSection, el.attentionList, grouped.attentionTasks ?? [], 'attention', grouped, onNavigate, onCompleteTask);
  if (el.dueSection && el.dueList) renderTaskLane(el.dueSection, el.dueList, grouped.dueTasks ?? [], 'due', grouped, onNavigate, onCompleteTask);
  if (el.flexibleSection && el.flexibleList) renderTaskLane(el.flexibleSection, el.flexibleList, grouped.flexibleTasks ?? [], 'flexible', grouped, onNavigate, onCompleteTask);
  renderConnectedWork(el, grouped, onNavigate);
  const hasScheduledEvents = grouped.allDay.length + grouped.timed.length > 0;
  const hasTasks = (grouped.attentionTasks?.length ?? 0) + (grouped.dueTasks?.length ?? 0) + (grouped.flexibleTasks?.length ?? 0) > 0;
  if (!hasScheduledEvents && hasTasks && el.scheduleClear) {
    el.scheduleClear.textContent = 'No events on the calendar.';
    el.scheduleClear.classList.remove('hidden');
  } else {
    el.scheduleClear?.classList.add('hidden');
  }

  // Make sure empty-state is hidden when content rendered
  el.emptyState.classList.add('hidden');
}

function renderFocus(el: TodayViewElements, grouped: GroupedAgenda, onNavigate: NavigateCallback): void {
  if (!el.focusSection || !el.focusList) return;
  // Focus references are authoritative projection data. Resolve against every
  // agenda lane so a valid reference is never lost if its event is all-day.
  const byId = new Map([...grouped.allDay, ...grouped.timed].map((event) => [event.id, event]));
  const focusItems: Array<{ focus: TodayFocusEventDto; phase: 'Now' | 'Up next' }> = [
    ...(grouped.activeFocus ?? []).map((focus) => ({ focus, phase: 'Now' as const })),
    ...(grouped.nextFocus ? [{ focus: grouped.nextFocus, phase: 'Up next' as const }] : []),
  ];
  const timedIds = new Set(grouped.timed.map((event) => event.id));
  for (const { focus, phase } of focusItems) {
    const event = byId.get(focus.event_id);
    // A timed focus item is already the schedule row that carries its real
    // time, title, action, and live focus state. Render this compact fallback
    // only for non-timed events, so Today never repeats a populated agenda.
    if (!event || timedIds.has(event.id)) continue;
    const item = document.createElement('li');
    item.className = 'today-focus-item';
    const label = document.createElement('span');
    label.className = 'today-focus-item__phase';
    label.textContent = phase;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'today-focus-item__event';
    button.textContent = event.title;
    button.dataset.todayPreviewKind = 'events';
    button.dataset.todayPreviewId = event.id;
    button.setAttribute('aria-label', `${phase}: ${event.title}`);
    button.addEventListener('click', () => onNavigate('events', event.id));
    const minutes = document.createElement('span');
    minutes.className = 'today-focus-item__minutes';
    minutes.textContent = phase === 'Now' ? `${focus.minutes} min left` : `Starts in ${focus.minutes} min`;
    const range = document.createElement('span');
    range.className = 'today-focus-item__range';
    range.textContent = grouped.presentationById?.get(event.id)?.timeRange ?? event.display_start;
    range.setAttribute('aria-label', `Time: ${range.textContent}`);
    const metadata = document.createElement('div');
    metadata.className = 'today-focus-item__meta';
    metadata.append(range, minutes);
    item.append(label, button, metadata);
    el.focusList.appendChild(item);
  }
  el.focusSection.classList.toggle('hidden', el.focusList.childElementCount === 0);
}

type FocusState = {
  phase: 'now' | 'next';
  minutes: number;
};

function focusStateByEventId(grouped: GroupedAgenda): ReadonlyMap<string, FocusState> {
  const state = new Map<string, FocusState>();
  for (const focus of grouped.activeFocus ?? []) {
    state.set(focus.event_id, { phase: 'now', minutes: focus.minutes });
  }
  // Active state wins if an imperfect upstream projection names the same
  // event in both fields. This is projection identity, never row position.
  if (grouped.nextFocus && !state.has(grouped.nextFocus.event_id)) {
    state.set(grouped.nextFocus.event_id, { phase: 'next', minutes: grouped.nextFocus.minutes });
  }
  return state;
}

function renderTaskLane(
  section: HTMLElement,
  list: HTMLElement,
  tasks: AgendaTaskDto[],
  lane: 'attention' | 'due' | 'flexible',
  grouped: GroupedAgenda,
  onNavigate: NavigateCallback,
  onCompleteTask?: CompleteTaskCallback,
): void {
  for (const task of tasks) {
    const item = document.createElement('li');
    item.className = 'today-task-row';
    const status = document.createElement('span');
    status.className = 'today-task-row__status';
    status.textContent = task.status === 'doing' ? 'In progress' : task.status === 'done' ? 'Complete' : 'Open';
    const body = document.createElement('div');
    body.className = 'today-task-row__body';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'today-task-row__title';
    button.textContent = task.title;
    button.dataset.todayPreviewKind = 'tasks';
    button.dataset.todayPreviewId = task.id;
    button.setAttribute('aria-label', `Open task: ${task.title}`);
    button.addEventListener('click', () => onNavigate('tasks', task.id));
    const meta = document.createElement('span');
    meta.className = 'today-task-row__meta';
    meta.textContent = taskDueMetadata(task, lane, grouped);
    body.append(button, status, meta);
    const complete = document.createElement('button');
    complete.type = 'button';
    complete.className = 'today-task-row__complete';
    const completeIcon = document.createElement('i');
    completeIcon.setAttribute('data-lucide', 'check');
    completeIcon.setAttribute('aria-hidden', 'true');
    const completeLabel = document.createElement('span');
    completeLabel.className = 'visually-hidden';
    completeLabel.textContent = task.status === 'done' ? 'Completed' : 'Complete';
    complete.append(completeIcon, completeLabel);
    complete.setAttribute('aria-label', task.status === 'done' ? `${task.title} is complete` : `Mark ${task.title} complete`);
    const feedback = document.createElement('span');
    feedback.className = 'today-task-row__feedback jin-status-message';
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    if (task.status === 'done') {
      item.dataset.state = 'complete';
      complete.disabled = true;
    } else if (onCompleteTask) {
      complete.addEventListener('click', () => onCompleteTask(task, { row: item, button: complete, feedback, status }));
    } else {
      complete.disabled = true;
    }
    item.append(complete, body, feedback);
    list.appendChild(item);
  }
  section.classList.toggle('hidden', tasks.length === 0);
}

function taskDueMetadata(
  task: AgendaTaskDto,
  lane: 'attention' | 'due' | 'flexible',
  grouped: GroupedAgenda,
): string {
  if (!task.due) return task.list.trim() || 'No due date';
  const dueDate = task.due.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  // The UI can call a task overdue only when Today is the actual current-day
  // projection, the task arrived in the attention lane, and its stored due day is past.
  const overdue = lane === 'attention' && grouped.isCurrentDate === true && dueDate != null && dueDate < grouped.date;
  const [year, month, day] = grouped.date.split('-').map(Number);
  const selectedDate = new Date(year, month - 1, day, 12);
  return `${overdue ? 'Overdue' : 'Due'} ${formatTaskDueCompact(task.due, selectedDate)}`;
}

function renderConnectedWork(el: TodayViewElements, grouped: GroupedAgenda, onNavigate: NavigateCallback): void {
  if (!el.contextSection || !el.contextList) return;
  const entities = new Map<string, { kind: 'tasks' | 'notes'; id: string; title: string; events: Array<{ id: string; title: string }> }>();
  for (const event of [...grouped.allDay, ...grouped.timed]) {
    if (event.originating_task) addContextEntity(entities, 'tasks', event.originating_task.id, event.originating_task.title, event.id, event.title);
    for (const note of event.prep_notes) addContextEntity(entities, 'notes', note.id, note.title, event.id, event.title);
  }
  for (const entity of entities.values()) {
    const item = document.createElement('li');
    item.className = 'today-context-item';
    // Keep the complete relationship graph available on the deduplicated
    // entity without turning one linked task or note into duplicate rail rows.
    item.dataset.eventIds = entity.events.map((event) => event.id).join(' ');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'today-context-item__link';
    button.textContent = entity.title;
    if (entity.kind === 'tasks') {
      button.dataset.todayPreviewKind = 'tasks';
      button.dataset.todayPreviewId = entity.id;
    }
    button.setAttribute('aria-label', `Open ${entity.kind === 'tasks' ? 'task' : 'note'}: ${entity.title}`);
    button.addEventListener('click', () => onNavigate(entity.kind, entity.id));
    const events = document.createElement('span');
    events.className = 'today-context-item__events';
    events.textContent = entity.events.map((event) => event.title).join(', ');
    item.append(button, events);
    el.contextList.appendChild(item);
  }
  el.contextSection.classList.toggle('hidden', entities.size === 0);
}

function addContextEntity(
  entities: Map<string, { kind: 'tasks' | 'notes'; id: string; title: string; events: Array<{ id: string; title: string }> }>,
  kind: 'tasks' | 'notes', id: string, title: string, eventId: string, eventTitle: string,
): void {
  const key = `${kind}:${id}`;
  const entity = entities.get(key) ?? { kind, id, title, events: [] };
  if (!entity.events.some((event) => event.id === eventId)) entity.events.push({ id: eventId, title: eventTitle });
  entities.set(key, entity);
}

// ── Internal ──────────────────────────────────────────────────────────────────

/**
 * buildEventRow — clone the event-row <template> and fill it with event data.
 *
 * Fills:
 *   - display_start (time label)
 *   - title
 *   - source badge: icon + text label (NOT color-only — WCAG 1.4.1)
 *   - recurring badge (when recurrence_unexpanded)
 *   - originating_task block (when non-null) — id + title, navigable
 *   - prep_notes list (when non-empty) — each note id + title, navigable
 *
 * Returns the populated <li> element ready to append.
 */
function buildEventRow(
  templates: TodayTemplates,
  event: AgendaEventDto,
  onNavigate: NavigateCallback,
  presentation?: AgendaRowPresentation,
  focusState?: FocusState,
): HTMLElement {
  const frag = templates.eventRow.content.cloneNode(true) as DocumentFragment;
  // Template has a single root <li class="today-event-row">
  const row = frag.firstElementChild as HTMLElement;

  row.dataset.eventId = event.id;
  if (focusState) row.dataset.focusState = focusState.phase;
  row.setAttribute('aria-label', event.title);

  // ── Time range ────────────────────────────────────────────────────────────
  const timeEl = row.querySelector('.today-event-row__display-start');
  if (timeEl) {
    const timeRange = presentation?.timeRange ?? event.display_start;
    timeEl.textContent = timeRange;
    timeEl.setAttribute('aria-label', `Time: ${timeRange}`);
  }

  if (presentation?.overlaps) {
    row.classList.add('today-event-row--overlap');
    const overlapEl = row.querySelector('.today-event-row__overlap') as HTMLElement | null;
    if (overlapEl) {
      overlapEl.classList.remove('hidden');
      overlapEl.setAttribute('aria-label', 'Overlaps another scheduled event');
    }
  }

  const focusStatusEl = row.querySelector('.today-event-row__focus-status') as HTMLElement | null;
  if (focusState && focusStatusEl) {
    const label = focusState.phase === 'now'
      ? `Now · ${focusState.minutes} min left`
      : `Up next · Starts in ${focusState.minutes} min`;
    focusStatusEl.textContent = label;
    focusStatusEl.setAttribute('aria-label', label);
    focusStatusEl.classList.remove('hidden');
  }

  // ── Title ─────────────────────────────────────────────────────────────────
  const titleEl = row.querySelector('.today-event-row__title') as HTMLButtonElement | null;
  if (titleEl) {
    titleEl.textContent = event.title;
    titleEl.dataset.todayPreviewKind = 'events';
    titleEl.dataset.todayPreviewId = event.id;
    titleEl.setAttribute('aria-label', `Open event: ${event.title}`);
    titleEl.addEventListener('click', () => onNavigate('events', event.id));
  }
  const typeEl = row.querySelector('.today-event-row__type');
  if (typeEl) {
    const kind = event.originating_task ? 'Task time block' : '';
    typeEl.textContent = kind;
    typeEl.classList.toggle('hidden', !kind);
  }

  // ── Source badge — text label + icon (NEVER color-only) ───────────────────
  const badgeEl = row.querySelector('.today-event-row__source-badge') as HTMLElement | null;
  const badgeLabelEl = row.querySelector('.today-event-row__source-label');
  const badgeIconEl = row.querySelector('.today-event-row__source-icon');
  const badgeSwatchEl = row.querySelector('.today-event-row__calendar-swatch') as HTMLElement | null;
  if (badgeEl && badgeLabelEl && badgeIconEl) {
    const membership = calendarMembershipIdentity(event, eventMessage('jinCalendarName'));
    const route = event.sync_context?.provider === 'google' ? event.sync_context : null;
    const hasNamedCalendar = route !== null || membership.provider !== 'google';
    const label = hasNamedCalendar ? membership.label : sourceBadgeLabel(event.source);
    const provenance = route
      ? `Google calendar · ${route.account_alias} · ${membership.label}`
      : `Source: ${label}`;
    badgeLabelEl.textContent = label;
    badgeIconEl.classList.toggle('hidden', hasNamedCalendar);
    badgeIconEl.setAttribute('data-lucide', sourceBadgeIcon(membership.provider));
    badgeEl.setAttribute('aria-label', provenance);
    badgeEl.title = provenance;
    // data-source is a supplementary CSS hook for colour (NOT the primary identifier)
    badgeEl.dataset.source = membership.provider;
    if (badgeSwatchEl) {
      badgeSwatchEl.classList.toggle('hidden', !hasNamedCalendar);
      if (hasNamedCalendar) applyCalendarColor(badgeSwatchEl, membership.color);
    }
  }

  // ── Recurring flag ────────────────────────────────────────────────────────
  if (isRecurring(event)) {
    const recurEl = row.querySelector('.today-event-row__recurring-badge') as HTMLElement | null;
    if (recurEl) {
      recurEl.classList.remove('hidden');
      // aria-label already set in the template; re-affirm for clarity
      recurEl.setAttribute('aria-label', 'Recurring event (not expanded)');
    }
  }

  // ── Originating task ──────────────────────────────────────────────────────
  if (event.originating_task != null) {
    const task = event.originating_task;
    const taskContainerEl = row.querySelector('.today-event-row__task') as HTMLElement | null;
    const taskLinkEl = row.querySelector('.today-event-row__task-link') as HTMLAnchorElement | null;
    const taskTitleEl = row.querySelector('.today-event-row__task-title');
    const taskIdEl = row.querySelector('.today-event-row__task-id');

    if (taskContainerEl && taskLinkEl && taskTitleEl && taskIdEl) {
      taskContainerEl.classList.remove('hidden');
      taskLinkEl.dataset.taskId = task.id;
      taskLinkEl.dataset.todayPreviewKind = 'tasks';
      taskLinkEl.dataset.todayPreviewId = task.id;
      taskLinkEl.setAttribute('aria-label', `Task: ${task.title}`);
      taskTitleEl.textContent = task.title;
      taskIdEl.textContent = task.id;

      taskLinkEl.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onNavigate('tasks', task.id);
      });
    }
  }

  // ── Prep notes ────────────────────────────────────────────────────────────
  if (event.prep_notes.length > 0) {
    const notesContainerEl = row.querySelector('.today-event-row__notes') as HTMLElement | null;
    const notesListEl = row.querySelector('.today-event-row__notes-list');

    if (notesContainerEl && notesListEl) {
      notesContainerEl.classList.remove('hidden');

      for (const note of event.prep_notes) {
        const noteFrag = templates.prepNote.content.cloneNode(true) as DocumentFragment;
        // Template has single root <li class="today-prep-note">
        const noteItem = noteFrag.firstElementChild as HTMLElement;
        const noteLinkEl = noteItem.querySelector('.today-prep-note__link') as HTMLAnchorElement | null;
        const noteTitleEl = noteItem.querySelector('.today-prep-note__title');
        const noteIdEl = noteItem.querySelector('.today-prep-note__id');

        if (noteLinkEl && noteTitleEl && noteIdEl) {
          noteLinkEl.dataset.noteId = note.id;
          noteLinkEl.setAttribute('aria-label', `Note: ${note.title}`);
          noteTitleEl.textContent = note.title;
          noteIdEl.textContent = note.id;

          noteLinkEl.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            onNavigate('notes', note.id);
          });
        }

        notesListEl.appendChild(noteItem);
      }
    }
  }

  return row;
}
