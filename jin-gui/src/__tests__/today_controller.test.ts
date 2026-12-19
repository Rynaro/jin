// @vitest-environment jsdom
/**
 * today_controller.test.ts — headless unit tests for the Today/Agenda hero view.
 *
 * Tests two layers:
 *   1. Pure logic from lib/agenda/transform.ts (no DOM, no mocking needed)
 *   2. DOM rendering from lib/agenda/render.ts (jsdom, no Stimulus runtime)
 *
 * The invoke function is NOT called in these tests — rendering is exercised
 * by calling renderTodayView() directly with injected fixture data.
 *
 * Headless gates verified here (spec §7.1 + GUI-S3 AC):
 *   ✓ Agenda grouping: all-day bucket vs timed schedule
 *   ✓ Time order: the core's timezone-aware agenda order is preserved
 *   ✓ Promoted event: originating_task rendered with id + title (reachable)
 *   ✓ Prep notes: each note rendered with id + title (reachable)
 *   ✓ Source badge: carries non-color text label (color-independence)
 *   ✓ Recurring flag: shown for recurrence_unexpanded events
 *   ✓ Empty state: renders when both buckets are empty
 *
 * Visual correctness (glass rendering, layout, motion) is owner-verified
 * via `cargo tauri dev` — never claimed by this test suite.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Application } from '@hotwired/stimulus';
import TodayController from '../controllers/today_controller';
import type { AgendaDto, AgendaEventDto, AgendaTaskDto, EventDetailDto, TaskDto, TodayProjectionDto } from '../types/dto';
import {
  groupAgenda,
  groupTodayProjection,
  sourceBadgeLabel,
  sourceBadgeIcon,
  isRecurring,
  projectTimedAgenda,
  prevDay,
  nextDay,
  formatDisplayDate,
  todayIsoDate,
  type GroupedAgenda,
} from '../lib/agenda/transform';
import {
  renderTodayView,
  showLoading,
  hideLoading,
  showEmptyState,
  type TodayViewElements,
  type TodayTemplates,
} from '../lib/agenda/render';

const invokeMocks = vi.hoisted(() => ({
  todayProjection: vi.fn(), getTaskById: vi.fn(), setTaskStatus: vi.fn(), editTask: vi.fn(),
  getEventDetailById: vi.fn(), editEvent: vi.fn(), editRoutedEvent: vi.fn(), editEventDelta: vi.fn(), editRoutedEventDelta: vi.fn(),
  newOperationId: vi.fn(() => 'preview-operation'),
}));
vi.mock('../invoke', () => ({
  todayProjection: invokeMocks.todayProjection, getTaskById: invokeMocks.getTaskById,
  setTaskStatus: invokeMocks.setTaskStatus, editTask: invokeMocks.editTask,
  getEventDetailById: invokeMocks.getEventDetailById, editEvent: invokeMocks.editEvent, editEventDelta: invokeMocks.editEventDelta, editRoutedEventDelta: invokeMocks.editRoutedEventDelta,
  editRoutedEvent: invokeMocks.editRoutedEvent, newOperationId: invokeMocks.newOperationId,
}));
vi.mock('../lib/icons', () => ({ initIcons: vi.fn() }));

// ── Fixture factories ─────────────────────────────────────────────────────────

function makeAgendaEvent(overrides: Partial<AgendaEventDto> = {}): AgendaEventDto {
  return {
    id: 'evt-001',
    title: 'Test Event',
    start: '2026-06-27T09:00:00Z',
    end: '2026-06-27T10:00:00Z',
    is_all_day: false,
    start_tzid: 'UTC',
    floating: false,
    status: 'confirmed',
    source: 'jin',
    authority: 'jin',
    ical_uid: null,
    derived_from: null,
    recurrence_unexpanded: false,
    created: '2026-06-01T00:00:00Z',
    updated: '2026-06-01T00:00:00Z',
    display_start: '09:00',
    originating_task: null,
    prep_notes: [],
    ...overrides,
  };
}

function makeAllDayEvent(overrides: Partial<AgendaEventDto> = {}): AgendaEventDto {
  return makeAgendaEvent({
    id: 'evt-allday',
    title: 'All Day Event',
    is_all_day: true,
    display_start: 'all-day',
    start: '2026-06-27T00:00:00Z',
    end: '2026-06-28T00:00:00Z',
    ...overrides,
  });
}

function makeAgendaDto(overrides: Partial<AgendaDto> = {}): AgendaDto {
  return {
    date: '2026-06-27',
    display_tz: 'UTC',
    all_day_events: [],
    timed_events: [],
    ...overrides,
  };
}

// ── jsdom DOM helpers ─────────────────────────────────────────────────────────

/** Build the TodayViewElements object using jsdom elements */
function makeTodayViewElements(): TodayViewElements {
  const allDaySection = document.createElement('section');
  allDaySection.classList.add('hidden');
  const allDayList = document.createElement('ul');
  allDaySection.appendChild(allDayList);

  const timedSection = document.createElement('section');
  timedSection.classList.add('hidden');
  const timedList = document.createElement('ul');
  timedSection.appendChild(timedList);

  const emptyState = document.createElement('div');
  emptyState.classList.add('hidden');

  const loadingState = document.createElement('div');
  loadingState.classList.add('hidden');

  document.body.appendChild(allDaySection);
  document.body.appendChild(timedSection);
  document.body.appendChild(emptyState);
  document.body.appendChild(loadingState);

  return { allDaySection, allDayList, timedSection, timedList, emptyState, loadingState };
}

function makeConnectedTodayViewElements(): TodayViewElements {
  const base = makeTodayViewElements();
  const add = (tagName: string, className: string) => {
    const node = document.createElement(tagName);
    node.className = `${className} hidden`;
    document.body.appendChild(node);
    return node;
  };
  const focusSection = add('section', 'today-focus');
  const focusList = document.createElement('ul'); focusSection.appendChild(focusList);
  const attentionSection = add('section', 'today-section');
  const attentionList = document.createElement('ul'); attentionSection.appendChild(attentionList);
  const dueSection = add('section', 'today-section');
  const dueList = document.createElement('ul'); dueSection.appendChild(dueList);
  const flexibleSection = add('section', 'today-section');
  const flexibleList = document.createElement('ul'); flexibleSection.appendChild(flexibleList);
  const contextSection = add('aside', 'today-context');
  const contextList = document.createElement('ul'); contextSection.appendChild(contextList);
  const scheduleClear = add('p', 'today-schedule-clear');
  return {
    ...base, focusSection, focusList, attentionSection, attentionList, dueSection, dueList,
    flexibleSection, flexibleList, contextSection, contextList, scheduleClear,
  };
}

/** Build minimal TodayTemplates matching the structure in index.html */
function makeTodayTemplates(): TodayTemplates {
  const eventRowTmpl = document.createElement('template');
  eventRowTmpl.innerHTML = `
    <li class="today-event-row">
      <div class="today-event-row__time">
        <span class="today-event-row__display-start" aria-label=""></span>
      </div>
      <div class="today-event-row__body">
        <div class="today-event-row__header">
          <button type="button" class="today-event-row__title"></button>
          <span class="today-event-row__type hidden"></span>
          <span class="today-event-row__overlap hidden" role="status" aria-label="">
            <span>Overlaps schedule</span>
          </span>
          <span class="today-event-row__focus-status hidden" aria-label=""></span>
          <span class="today-event-row__source-badge" role="img" aria-label="">
            <span class="today-event-row__calendar-swatch" aria-hidden="true"></span>
            <i class="today-event-row__source-icon" aria-hidden="true"></i>
            <span class="today-event-row__source-label"></span>
          </span>
          <span class="today-event-row__recurring-badge hidden" aria-label="Recurring event (not expanded)">
            <span>Recurring</span>
          </span>
        </div>
        <div class="today-event-row__task hidden">
          <a href="#tasks" class="today-event-row__task-link" data-task-id="" aria-label="">
            <span class="today-event-row__task-title"></span>
            <span class="today-event-row__task-id"></span>
          </a>
        </div>
        <div class="today-event-row__notes hidden">
          <span class="today-event-row__notes-label">Prep notes:</span>
          <ul class="today-event-row__notes-list" role="list" aria-label="Prep notes"></ul>
        </div>
      </div>
    </li>
  `.trim();

  const prepNoteTmpl = document.createElement('template');
  prepNoteTmpl.innerHTML = `
    <li class="today-prep-note">
      <a href="#notes" class="today-prep-note__link" data-note-id="" aria-label="">
        <span class="today-prep-note__title"></span>
        <span class="today-prep-note__id"></span>
      </a>
    </li>
  `.trim();

  return { eventRow: eventRowTmpl, prepNote: prepNoteTmpl };
}

// ── Shared render setup ───────────────────────────────────────────────────────

let el: TodayViewElements;
let templates: TodayTemplates;
const noopNavigate = vi.fn();

beforeEach(() => {
  document.body.innerHTML = '';
  noopNavigate.mockReset();
  el = makeTodayViewElements();
  templates = makeTodayTemplates();
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. groupAgenda — separation of all-day vs timed buckets
// ─────────────────────────────────────────────────────────────────────────────

describe('groupAgenda', () => {
  it('separates all_day_events into the allDay bucket', () => {
    const dto = makeAgendaDto({ all_day_events: [makeAllDayEvent()] });
    const grouped = groupAgenda(dto);
    expect(grouped.allDay).toHaveLength(1);
    expect(grouped.allDay[0].is_all_day).toBe(true);
    expect(grouped.timed).toHaveLength(0);
  });

  it('separates timed_events into the timed bucket', () => {
    const dto = makeAgendaDto({ timed_events: [makeAgendaEvent()] });
    const grouped = groupAgenda(dto);
    expect(grouped.timed).toHaveLength(1);
    expect(grouped.allDay).toHaveLength(0);
  });

  it('correctly splits mixed all-day + timed events', () => {
    const dto = makeAgendaDto({
      all_day_events: [makeAllDayEvent()],
      timed_events: [makeAgendaEvent({ id: 'e1' }), makeAgendaEvent({ id: 'e2' })],
    });
    const grouped = groupAgenda(dto);
    expect(grouped.allDay).toHaveLength(1);
    expect(grouped.timed).toHaveLength(2);
  });

  it('isEmpty is true when both buckets are empty', () => {
    const grouped = groupAgenda(makeAgendaDto());
    expect(grouped.isEmpty).toBe(true);
  });

  it('isEmpty is false when allDay has events', () => {
    const grouped = groupAgenda(makeAgendaDto({ all_day_events: [makeAllDayEvent()] }));
    expect(grouped.isEmpty).toBe(false);
  });

  it('isEmpty is false when timed has events', () => {
    const grouped = groupAgenda(makeAgendaDto({ timed_events: [makeAgendaEvent()] }));
    expect(grouped.isEmpty).toBe(false);
  });

  it('carries date and displayTz from the DTO', () => {
    const dto = makeAgendaDto({ date: '2026-06-28', display_tz: 'America/New_York' });
    const grouped = groupAgenda(dto);
    expect(grouped.date).toBe('2026-06-28');
    expect(grouped.displayTz).toBe('America/New_York');
  });

  it('does not mutate the input DTO arrays', () => {
    const events = [makeAgendaEvent()];
    const dto = makeAgendaDto({ timed_events: events });
    const grouped = groupAgenda(dto);
    // Push to the grouped array; original must be unchanged
    grouped.timed.push(makeAgendaEvent({ id: 'injected' }));
    expect(dto.timed_events).toHaveLength(1);
  });

  it('retains the core agenda order for source wall times in different zones', () => {
    const engineeringDaily = makeAgendaEvent({
      id: 'engineering-daily',
      start: '2026-01-15T13:15:00',
      end: '2026-01-15T13:30:00',
      start_tzid: 'America/Sao_Paulo',
      start_utc: Date.parse('2026-01-15T16:15:00Z') / 1000,
      end_utc: Date.parse('2026-01-15T16:30:00Z') / 1000,
    });
    const focusPrep = makeAgendaEvent({
      id: 'focus-prep',
      start: '2026-01-15T14:00:00',
      end: '2026-01-15T14:15:00',
      start_tzid: 'America/Sao_Paulo',
      start_utc: Date.parse('2026-01-15T17:00:00Z') / 1000,
      end_utc: Date.parse('2026-01-15T17:15:00Z') / 1000,
    });
    const teamMeeting = makeAgendaEvent({
      id: 'team-meeting',
      start: '2026-01-15T12:00:00',
      end: '2026-01-15T13:00:00',
      start_tzid: 'America/Edmonton',
      start_utc: Date.parse('2026-01-15T19:00:00Z') / 1000,
      end_utc: Date.parse('2026-01-15T20:00:00Z') / 1000,
    });

    expect(groupAgenda(makeAgendaDto({ timed_events: [engineeringDaily, focusPrep, teamMeeting] }))
      .timed
      .map((event) => event.id))
      .toEqual(['engineering-daily', 'focus-prep', 'team-meeting']);
  });

  it('retains the floating and tied-start order chosen by the core', () => {
    const floating = makeAgendaEvent({
      id: 'floating',
      floating: true,
      start: '2026-06-27T08:00:00',
      start_utc: null,
    });
    const tied = makeAgendaEvent({
      id: 'tied',
      start: '2026-06-27T08:00:00Z',
      start_utc: Date.parse('2026-06-27T08:00:00Z') / 1000,
    });
    expect(groupAgenda(makeAgendaDto({ timed_events: [floating, tied] }))
      .timed.map((event) => event.id))
      .toEqual(['floating', 'tied']);
  });
});

describe('projectTimedAgenda — display ranges and honest overlap groups', () => {
  it('uses the display timezone for anchored event ranges', () => {
    const projection = projectTimedAgenda(
      [makeAgendaEvent({ start: '2026-06-27T14:00:00Z', end: '2026-06-27T15:00:00Z' })],
      'America/New_York',
    );
    expect(projection.get('evt-001')?.timeRange).toContain('10:00');
  });

  it('uses core-resolved instants for zone-less imported anchored ranges and overlaps', () => {
    const projection = projectTimedAgenda([
      makeAgendaEvent({
        id: 'edmonton',
        start: '2026-01-15T12:00:00',
        end: '2026-01-15T13:00:00',
        start_tzid: 'America/Edmonton',
        start_utc: Date.parse('2026-01-15T19:00:00Z') / 1000,
        end_utc: Date.parse('2026-01-15T20:00:00Z') / 1000,
      }),
      makeAgendaEvent({
        id: 'overlap',
        start: '2026-01-15T13:30:00',
        end: '2026-01-15T14:30:00',
        start_tzid: 'America/Edmonton',
        start_utc: Date.parse('2026-01-15T19:30:00Z') / 1000,
        end_utc: Date.parse('2026-01-15T20:30:00Z') / 1000,
      }),
    ], 'America/Sao_Paulo');

    expect(projection.get('edmonton')?.timeRange).toContain('04:00');
    expect(projection.get('edmonton')?.overlaps).toBe(true);
    expect(projection.get('overlap')?.overlaps).toBe(true);
  });

  it('marks both valid anchored intervals when they overlap', () => {
    const projection = projectTimedAgenda([
      makeAgendaEvent({ id: 'one', start: '2026-06-27T09:00:00Z', end: '2026-06-27T10:30:00Z' }),
      makeAgendaEvent({ id: 'two', start: '2026-06-27T10:00:00Z', end: '2026-06-27T11:00:00Z' }),
    ], 'UTC');
    expect(projection.get('one')?.overlaps).toBe(true);
    expect(projection.get('two')?.overlaps).toBe(true);
  });

  it('uses a max-end sweep so transitive overlap groups are all marked', () => {
    const projection = projectTimedAgenda([
      makeAgendaEvent({ id: 'one', start: '2026-06-27T09:00:00Z', end: '2026-06-27T11:00:00Z' }),
      makeAgendaEvent({ id: 'two', start: '2026-06-27T10:00:00Z', end: '2026-06-27T10:30:00Z' }),
      makeAgendaEvent({ id: 'three', start: '2026-06-27T10:45:00Z', end: '2026-06-27T12:00:00Z' }),
    ], 'UTC');
    expect([...projection.values()].every((row) => row.overlaps)).toBe(true);
  });

  it('does not claim a conflict for touching, all-day, invalid, or mixed-domain values', () => {
    const projection = projectTimedAgenda([
      makeAgendaEvent({ id: 'touch-a', start: '2026-06-27T09:00:00Z', end: '2026-06-27T10:00:00Z' }),
      makeAgendaEvent({ id: 'touch-b', start: '2026-06-27T10:00:00Z', end: '2026-06-27T11:00:00Z' }),
      makeAgendaEvent({ id: 'mixed', floating: true, start: '2026-06-27T09:30:00', end: '2026-06-27T10:30:00' }),
      makeAgendaEvent({ id: 'invalid', start: '2026-06-27T14:00:00Z', end: '2026-06-27T14:00:00Z' }),
      makeAllDayEvent({ id: 'all-day' }),
    ], 'UTC');
    expect([...projection.values()].every((row) => !row.overlaps)).toBe(true);
  });

  it('compares floating entries by their literal wall times', () => {
    const projection = projectTimedAgenda([
      makeAgendaEvent({ id: 'one', floating: true, start: '2026-06-27T09:00:00', end: '2026-06-27T10:30:00' }),
      makeAgendaEvent({ id: 'two', floating: true, start: '2026-06-27T10:00:00', end: '2026-06-27T11:00:00' }),
    ], 'UTC');
    expect(projection.get('one')?.overlaps).toBe(true);
    expect(projection.get('two')?.overlaps).toBe(true);
  });

  it('excludes zone-less anchored values from comparison', () => {
    const projection = projectTimedAgenda([
      makeAgendaEvent({ id: 'one', start: '2026-06-27T09:00:00', end: '2026-06-27T10:30:00' }),
      makeAgendaEvent({ id: 'two', start: '2026-06-27T10:00:00', end: '2026-06-27T11:00:00' }),
    ], 'UTC');
    expect(projection.get('one')?.overlaps).toBe(false);
    expect(projection.get('two')?.overlaps).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. sourceBadgeLabel — non-color text label (color-independence gate)
// ─────────────────────────────────────────────────────────────────────────────

describe('sourceBadgeLabel', () => {
  it('returns "Jin" for source "jin"', () => {
    expect(sourceBadgeLabel('jin')).toBe('Jin');
  });

  it('returns "Jin" for source "JIN" (case-insensitive)', () => {
    expect(sourceBadgeLabel('JIN')).toBe('Jin');
  });

  it('returns "Google" for source "google"', () => {
    expect(sourceBadgeLabel('google')).toBe('Google');
  });

  it('returns "Google" for source "Google" (mixed case)', () => {
    expect(sourceBadgeLabel('Google')).toBe('Google');
  });

  it('capitalizes unknown sources', () => {
    expect(sourceBadgeLabel('caldav')).toBe('Caldav');
  });

  it('never returns an empty string (color-independence: always has text)', () => {
    expect(sourceBadgeLabel('')).toBe('Unknown');
    expect(sourceBadgeLabel('   ')).not.toBe('');
  });
});

describe('sourceBadgeIcon', () => {
  it('returns "database" for jin', () => {
    expect(sourceBadgeIcon('jin')).toBe('database');
  });

  it('returns "cloud" for google', () => {
    expect(sourceBadgeIcon('google')).toBe('cloud');
  });

  it('returns "circle" for unknown source', () => {
    expect(sourceBadgeIcon('unknown')).toBe('circle');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. isRecurring
// ─────────────────────────────────────────────────────────────────────────────

describe('isRecurring', () => {
  it('returns true when recurrence_unexpanded is true', () => {
    expect(isRecurring(makeAgendaEvent({ recurrence_unexpanded: true }))).toBe(true);
  });

  it('returns false when recurrence_unexpanded is false', () => {
    expect(isRecurring(makeAgendaEvent({ recurrence_unexpanded: false }))).toBe(false);
  });

  it('returns false for a normal event', () => {
    expect(isRecurring(makeAgendaEvent())).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. prevDay / nextDay
// ─────────────────────────────────────────────────────────────────────────────

describe('prevDay', () => {
  it('returns the previous calendar day', () => {
    expect(prevDay('2026-06-27')).toBe('2026-06-26');
  });

  it('correctly wraps across month boundary', () => {
    expect(prevDay('2026-07-01')).toBe('2026-06-30');
  });

  it('correctly wraps across year boundary', () => {
    expect(prevDay('2026-01-01')).toBe('2025-12-31');
  });

  it('output is in YYYY-MM-DD format', () => {
    const result = prevDay('2026-06-10');
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result).toBe('2026-06-09');
  });
});

describe('nextDay', () => {
  it('returns the next calendar day', () => {
    expect(nextDay('2026-06-27')).toBe('2026-06-28');
  });

  it('correctly wraps across month boundary', () => {
    expect(nextDay('2026-06-30')).toBe('2026-07-01');
  });

  it('correctly wraps across year boundary', () => {
    expect(nextDay('2025-12-31')).toBe('2026-01-01');
  });

  it('output is in YYYY-MM-DD format', () => {
    const result = nextDay('2026-06-27');
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result).toBe('2026-06-28');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. formatDisplayDate
// ─────────────────────────────────────────────────────────────────────────────

describe('formatDisplayDate', () => {
  it('returns "Today" when the date matches referenceToday', () => {
    expect(formatDisplayDate('2026-06-27', '2026-06-27')).toBe('Today');
  });

  it('returns a locale string for a different date', () => {
    const result = formatDisplayDate('2026-06-26', '2026-06-27');
    // Should be a non-empty string that is NOT "Today"
    expect(result).not.toBe('Today');
    expect(result.length).toBeGreaterThan(0);
  });

  it('returns "Today" using the live clock when referenceToday is omitted', () => {
    const live = todayIsoDate();
    expect(formatDisplayDate(live)).toBe('Today');
  });

  it('returns a non-empty string for yesterday', () => {
    const result = formatDisplayDate('2026-06-26', '2026-06-27');
    expect(result).toBeTruthy();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. showLoading / hideLoading / showEmptyState lifecycle helpers
// ─────────────────────────────────────────────────────────────────────────────

describe('showLoading', () => {
  it('removes "hidden" from loadingState', () => {
    showLoading(el);
    expect(el.loadingState.classList.contains('hidden')).toBe(false);
  });

  it('adds "hidden" to allDaySection and timedSection', () => {
    el.allDaySection.classList.remove('hidden');
    el.timedSection.classList.remove('hidden');
    showLoading(el);
    expect(el.allDaySection.classList.contains('hidden')).toBe(true);
    expect(el.timedSection.classList.contains('hidden')).toBe(true);
  });

  it('adds "hidden" to emptyState', () => {
    el.emptyState.classList.remove('hidden');
    showLoading(el);
    expect(el.emptyState.classList.contains('hidden')).toBe(true);
  });
});

describe('hideLoading', () => {
  it('adds "hidden" to loadingState', () => {
    el.loadingState.classList.remove('hidden');
    hideLoading(el);
    expect(el.loadingState.classList.contains('hidden')).toBe(true);
  });
});

describe('showEmptyState', () => {
  it('removes "hidden" from emptyState', () => {
    showEmptyState(el);
    expect(el.emptyState.classList.contains('hidden')).toBe(false);
  });

  it('adds "hidden" to allDaySection and timedSection', () => {
    el.allDaySection.classList.remove('hidden');
    el.timedSection.classList.remove('hidden');
    showEmptyState(el);
    expect(el.allDaySection.classList.contains('hidden')).toBe(true);
    expect(el.timedSection.classList.contains('hidden')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. renderTodayView — DOM rendering gate (the critical hero-flow assertions)
// ─────────────────────────────────────────────────────────────────────────────

describe('renderTodayView — empty state', () => {
  it('shows the empty state when both buckets are empty', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [],
      isEmpty: true,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    expect(el.emptyState.classList.contains('hidden')).toBe(false);
  });

  it('hides allDaySection and timedSection when empty', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [],
      isEmpty: true,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    expect(el.allDaySection.classList.contains('hidden')).toBe(true);
    expect(el.timedSection.classList.contains('hidden')).toBe(true);
  });
});

describe('renderTodayView — all-day events', () => {
  it('renders all-day events into the allDayList', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [makeAllDayEvent({ id: 'ad-1', title: 'All Day Meeting' })],
      timed: [],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    expect(el.allDayList.querySelectorAll('.today-event-row')).toHaveLength(1);
  });

  it('shows allDaySection and hides emptyState when all-day events present', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [makeAllDayEvent()],
      timed: [],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    expect(el.allDaySection.classList.contains('hidden')).toBe(false);
    expect(el.emptyState.classList.contains('hidden')).toBe(true);
  });

  it('renders the event title in the row', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [makeAllDayEvent({ title: 'Company All Hands' })],
      timed: [],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const titleEl = el.allDayList.querySelector('.today-event-row__title');
    expect(titleEl?.textContent).toBe('Company All Hands');
  });
});

describe('renderTodayView — timed events', () => {
  it('renders timed events into the timedList', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [
        makeAgendaEvent({ id: 'e1', title: 'Standup' }),
        makeAgendaEvent({ id: 'e2', title: 'Retrospective' }),
      ],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    expect(el.timedList.querySelectorAll('.today-event-row')).toHaveLength(2);
  });

  it('renders display_start in the time column', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ display_start: '09:00' })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const timeEl = el.timedList.querySelector('.today-event-row__display-start');
    expect(timeEl?.textContent).toBe('09:00');
  });

  it('sets data-event-id on the row', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ id: 'evt-xyz' })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const row = el.timedList.querySelector('.today-event-row') as HTMLElement;
    expect(row.dataset.eventId).toBe('evt-xyz');
  });

  it('renders a visible and accessible overlap cue from the projection', () => {
    const event = makeAgendaEvent({ id: 'overlap-event' });
    const grouped: GroupedAgenda = {
      date: '2026-06-27', displayTz: 'UTC', allDay: [], timed: [event], isEmpty: false,
      presentationById: new Map([['overlap-event', { timeRange: '09:00 – 10:00', overlaps: true }]]),
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const row = el.timedList.querySelector('.today-event-row') as HTMLElement;
    const cue = row.querySelector('.today-event-row__overlap') as HTMLElement;
    expect(row.classList.contains('today-event-row--overlap')).toBe(true);
    expect(cue.classList.contains('hidden')).toBe(false);
    expect(cue.getAttribute('aria-label')).toBe('Overlaps another scheduled event');
    expect(row.querySelector('.today-event-row__display-start')?.textContent).toBe('09:00 – 10:00');
  });
});

describe('renderTodayView — source badge (color-independence gate)', () => {
  it('renders a non-empty text label on the source badge for "jin"', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ source: 'jin' })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const labelEl = el.timedList.querySelector('.today-event-row__source-label');
    expect(labelEl?.textContent?.trim()).toBe('Jin');
  });

  it('renders a non-empty text label on the source badge for "google"', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ source: 'google' })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const labelEl = el.timedList.querySelector('.today-event-row__source-label');
    expect(labelEl?.textContent?.trim()).toBe('Google');
  });

  it('sets aria-label on the source badge (not color-only: has accessible label)', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ source: 'jin' })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const badgeEl = el.timedList.querySelector('.today-event-row__source-badge');
    expect(badgeEl?.getAttribute('aria-label')).toBe('Source: Jin');
  });

  it('sets data-source on the badge element for supplementary CSS', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ source: 'google' })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const badgeEl = el.timedList.querySelector('.today-event-row__source-badge') as HTMLElement;
    expect(badgeEl?.dataset.source).toBe('google');
  });

  it('uses a named calendar as the visible badge and keeps provider context accessible', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({
        source: 'google',
        sync_context: {
          provider: 'google', account_id: 'work', account_alias: 'Work',
          calendar_id: 'team', calendar_name: 'Team calendar', access_role: 'reader',
          allowed_conference_solution_types: [], writable: false, state: 'active',
        },
      })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const badgeEl = el.timedList.querySelector('.today-event-row__source-badge');
    const swatchEl = el.timedList.querySelector('.today-event-row__calendar-swatch') as HTMLElement;
    expect(badgeEl?.textContent?.trim()).toBe('Team calendar');
    expect(badgeEl?.getAttribute('aria-label')).toBe('Google calendar · Work · Team calendar');
    expect(badgeEl?.getAttribute('title')).toBe('Google calendar · Work · Team calendar');
    expect(swatchEl.dataset.calendarColor).toBeTruthy();
    expect(el.timedList.querySelector('.today-event-row__source-icon')?.classList.contains('hidden')).toBe(true);
  });

  it('omits the generic Event label while retaining the task time-block cue', () => {
    const ordinary: GroupedAgenda = {
      date: '2026-06-27', displayTz: 'UTC', allDay: [], timed: [makeAgendaEvent()], isEmpty: false,
    };
    renderTodayView(el, templates, ordinary, noopNavigate);
    const ordinaryType = el.timedList.querySelector('.today-event-row__type') as HTMLElement;
    expect(ordinaryType.classList.contains('hidden')).toBe(true);
    expect(ordinaryType.textContent).toBe('');

    const taskBlock: GroupedAgenda = {
      date: '2026-06-27', displayTz: 'UTC', allDay: [],
      timed: [makeAgendaEvent({ originating_task: { id: 'task-1', title: 'Plan' } })], isEmpty: false,
    };
    renderTodayView(el, templates, taskBlock, noopNavigate);
    const taskType = el.timedList.querySelector('.today-event-row__type') as HTMLElement;
    expect(taskType.classList.contains('hidden')).toBe(false);
    expect(taskType.textContent).toBe('Task time block');
  });
});

describe('renderTodayView — recurring flag', () => {
  it('hides the recurring badge for non-recurring events', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ recurrence_unexpanded: false })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const recurEl = el.timedList.querySelector('.today-event-row__recurring-badge');
    expect(recurEl?.classList.contains('hidden')).toBe(true);
  });

  it('shows the recurring badge for recurrence_unexpanded events', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ recurrence_unexpanded: true })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const recurEl = el.timedList.querySelector('.today-event-row__recurring-badge');
    expect(recurEl?.classList.contains('hidden')).toBe(false);
  });

  it('recurring badge has an accessible label', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ recurrence_unexpanded: true })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const recurEl = el.timedList.querySelector('.today-event-row__recurring-badge');
    expect(recurEl?.getAttribute('aria-label')).toBeTruthy();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. originating_task — THE hero-flow assertion (GUI-S3 AC)
// ─────────────────────────────────────────────────────────────────────────────

describe('renderTodayView — originating_task (hero-flow reachability)', () => {
  const TASK_ID = 'task-abc-123';
  const TASK_TITLE = 'Prepare Q3 Review';

  function makePromotedEvent(): AgendaEventDto {
    return makeAgendaEvent({
      id: 'evt-promoted',
      originating_task: { id: TASK_ID, title: TASK_TITLE },
    });
  }

  it('hides the task block when originating_task is null', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ originating_task: null })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const taskEl = el.timedList.querySelector('.today-event-row__task');
    expect(taskEl?.classList.contains('hidden')).toBe(true);
  });

  it('shows the task block when originating_task is present', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makePromotedEvent()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const taskEl = el.timedList.querySelector('.today-event-row__task');
    expect(taskEl?.classList.contains('hidden')).toBe(false);
  });

  it('renders the originating task TITLE in the DOM (title reachable)', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makePromotedEvent()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const taskTitleEl = el.timedList.querySelector('.today-event-row__task-title');
    expect(taskTitleEl?.textContent).toBe(TASK_TITLE);
  });

  it('renders the originating task ID in the DOM (id reachable)', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makePromotedEvent()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const taskIdEl = el.timedList.querySelector('.today-event-row__task-id');
    expect(taskIdEl?.textContent).toBe(TASK_ID);
  });

  it('sets data-task-id on the task link (machine-readable id)', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makePromotedEvent()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const taskLinkEl = el.timedList.querySelector('.today-event-row__task-link') as HTMLElement;
    expect(taskLinkEl?.dataset.taskId).toBe(TASK_ID);
  });

  it('task link has aria-label that includes the task title', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makePromotedEvent()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const taskLinkEl = el.timedList.querySelector('.today-event-row__task-link');
    const ariaLabel = taskLinkEl?.getAttribute('aria-label') ?? '';
    expect(ariaLabel).toContain(TASK_TITLE);
  });

  it('clicking the task link fires onNavigate with section="tasks" and the task id', () => {
    const navigate = vi.fn();
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makePromotedEvent()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, navigate);
    const taskLinkEl = el.timedList.querySelector('.today-event-row__task-link') as HTMLAnchorElement;
    taskLinkEl.click();
    expect(navigate).toHaveBeenCalledWith('tasks', TASK_ID);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. prep_notes — THE hero-flow assertion (GUI-S3 AC)
// ─────────────────────────────────────────────────────────────────────────────

describe('renderTodayView — prep_notes (hero-flow reachability)', () => {
  const NOTE1_ID = 'note-aaa-111';
  const NOTE1_TITLE = 'Q3 Review Brief';
  const NOTE2_ID = 'note-bbb-222';
  const NOTE2_TITLE = 'Stakeholder List';

  function makeEventWithNotes(): AgendaEventDto {
    return makeAgendaEvent({
      id: 'evt-with-notes',
      prep_notes: [
        { id: NOTE1_ID, title: NOTE1_TITLE },
        { id: NOTE2_ID, title: NOTE2_TITLE },
      ],
    });
  }

  it('keeps long relationship titles and their exact task/note routes intact', () => {
    const longTask = 'Prepare a detailed cross-functional review with every decision and open question';
    const longNote = 'Stakeholder context and the complete preparation checklist for the planning conversation';
    const event = makeAgendaEvent({
      originating_task: { id: 'task-long', title: longTask },
      prep_notes: [{ id: 'note-long', title: longNote }],
    });
    const grouped: GroupedAgenda = {
      date: '2026-06-27', displayTz: 'UTC', allDay: [], timed: [event], isEmpty: false,
    };
    const navigate = vi.fn();
    renderTodayView(el, templates, grouped, navigate);
    expect(el.timedList.querySelector('.today-event-row__task-title')?.textContent).toBe(longTask);
    expect(el.timedList.querySelector('.today-prep-note__title')?.textContent).toBe(longNote);
    (el.timedList.querySelector('.today-event-row__task-link') as HTMLAnchorElement).click();
    (el.timedList.querySelector('.today-prep-note__link') as HTMLAnchorElement).click();
    expect(navigate).toHaveBeenNthCalledWith(1, 'tasks', 'task-long');
    expect(navigate).toHaveBeenNthCalledWith(2, 'notes', 'note-long');
  });

  it('hides the notes block when prep_notes is empty', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ prep_notes: [] })],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const notesEl = el.timedList.querySelector('.today-event-row__notes');
    expect(notesEl?.classList.contains('hidden')).toBe(true);
  });

  it('shows the notes block when prep_notes is non-empty', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeEventWithNotes()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const notesEl = el.timedList.querySelector('.today-event-row__notes');
    expect(notesEl?.classList.contains('hidden')).toBe(false);
  });

  it('renders the correct number of prep-note items', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeEventWithNotes()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const noteItems = el.timedList.querySelectorAll('.today-prep-note');
    expect(noteItems).toHaveLength(2);
  });

  it('renders note TITLES in the DOM (titles reachable)', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeEventWithNotes()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const noteTitles = Array.from(
      el.timedList.querySelectorAll('.today-prep-note__title')
    ).map((el) => el.textContent);
    expect(noteTitles).toContain(NOTE1_TITLE);
    expect(noteTitles).toContain(NOTE2_TITLE);
  });

  it('renders note IDs in the DOM (ids reachable)', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeEventWithNotes()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const noteIds = Array.from(
      el.timedList.querySelectorAll('.today-prep-note__id')
    ).map((el) => el.textContent);
    expect(noteIds).toContain(NOTE1_ID);
    expect(noteIds).toContain(NOTE2_ID);
  });

  it('sets data-note-id on each note link (machine-readable id)', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeEventWithNotes()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const noteLinks = Array.from(
      el.timedList.querySelectorAll('.today-prep-note__link')
    ) as HTMLElement[];
    const noteIdData = noteLinks.map((a) => a.dataset.noteId);
    expect(noteIdData).toContain(NOTE1_ID);
    expect(noteIdData).toContain(NOTE2_ID);
  });

  it('note links have aria-labels that include note titles', () => {
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeEventWithNotes()],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, noopNavigate);
    const noteLinks = el.timedList.querySelectorAll('.today-prep-note__link');
    noteLinks.forEach((link) => {
      expect(link.getAttribute('aria-label')).toBeTruthy();
    });
  });

  it('clicking a note link fires onNavigate with section="notes" and the note id', () => {
    const navigate = vi.fn();
    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [
        makeAgendaEvent({
          prep_notes: [{ id: NOTE1_ID, title: NOTE1_TITLE }],
        }),
      ],
      isEmpty: false,
    };
    renderTodayView(el, templates, grouped, navigate);
    const noteLink = el.timedList.querySelector('.today-prep-note__link') as HTMLAnchorElement;
    noteLink.click();
    expect(navigate).toHaveBeenCalledWith('notes', NOTE1_ID);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 11. Combined: promoted event WITH originating_task AND prep_notes
// ─────────────────────────────────────────────────────────────────────────────

describe('renderTodayView — combined: promoted event with task + notes', () => {
  it('renders both the originating task AND prep notes for the same event', () => {
    const TASK_ID = 'task-combined';
    const NOTE_ID = 'note-combined';

    const event = makeAgendaEvent({
      originating_task: { id: TASK_ID, title: 'Combined Task' },
      prep_notes: [{ id: NOTE_ID, title: 'Combined Note' }],
    });

    const grouped: GroupedAgenda = {
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [event],
      isEmpty: false,
    };

    renderTodayView(el, templates, grouped, noopNavigate);

    // Task block visible + ids present
    const taskEl = el.timedList.querySelector('.today-event-row__task');
    expect(taskEl?.classList.contains('hidden')).toBe(false);
    const taskIdEl = el.timedList.querySelector('.today-event-row__task-id');
    expect(taskIdEl?.textContent).toBe(TASK_ID);

    // Notes block visible + ids present
    const notesEl = el.timedList.querySelector('.today-event-row__notes');
    expect(notesEl?.classList.contains('hidden')).toBe(false);
    const noteIdEl = el.timedList.querySelector('.today-prep-note__id');
    expect(noteIdEl?.textContent).toBe(NOTE_ID);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 12. renderTodayView — clears stale rows on re-render
// ─────────────────────────────────────────────────────────────────────────────

describe('renderTodayView — re-render / stale-row clearing', () => {
  it('replaces previous rows when called a second time', () => {
    const makeGrouped = (title: string): GroupedAgenda => ({
      date: '2026-06-27',
      displayTz: 'UTC',
      allDay: [],
      timed: [makeAgendaEvent({ id: 'e1', title })],
      isEmpty: false,
    });

    renderTodayView(el, templates, makeGrouped('First Render'), noopNavigate);
    renderTodayView(el, templates, makeGrouped('Second Render'), noopNavigate);

    const rows = el.timedList.querySelectorAll('.today-event-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector('.today-event-row__title')?.textContent).toBe('Second Render');
  });
});

describe('renderTodayView — connected projection regions', () => {
  const agendaTask = (id: string, title: string): AgendaTaskDto => ({
    id, title, status: 'todo', priority: 'none', due: null, list: 'inbox', position: '', parent: null, agenda_bucket: null,
  });

  const projection = (overrides: Partial<TodayProjectionDto> = {}): TodayProjectionDto => ({
    agenda: makeAgendaDto(), current_date: '2026-06-27', is_current_date: true,
    attention_tasks: [], due_tasks: [], flexible_tasks: [], active_events: [], next_event: null,
    generated_at_utc: '2026-06-27T10:00:00Z', ...overrides,
  });

  it('embeds every timed focus item in its matching schedule row without duplication', () => {
    const connected = makeConnectedTodayViewElements();
    const first = makeAgendaEvent({ id: 'active-one', title: 'First active event' });
    const second = makeAgendaEvent({ id: 'active-two', title: 'Second active event' });
    const grouped = groupTodayProjection(projection({
      agenda: makeAgendaDto({ timed_events: [first, second] }),
      active_events: [
        { event_id: first.id, start_utc: 1, end_utc: 2, minutes: 20 },
        { event_id: second.id, start_utc: 1, end_utc: 3, minutes: 35 },
      ],
    }));
    renderTodayView(connected, templates, grouped, noopNavigate);
    expect(connected.focusList?.childElementCount).toBe(0);
    expect(connected.focusSection?.classList.contains('hidden')).toBe(true);
    expect(Array.from(connected.timedList.querySelectorAll<HTMLElement>('.today-event-row'))
      .map((row) => [row.querySelector('.today-event-row__title')?.textContent, row.dataset.focusState]))
      .toEqual([['First active event', 'now'], ['Second active event', 'now']]);
    expect(Array.from(connected.timedList.querySelectorAll('.today-event-row__focus-status'))
      .map((status) => status.textContent))
      .toEqual(['Now · 20 min left', 'Now · 35 min left']);
  });

  it('marks the next timed row from the projection id instead of its row position', () => {
    const connected = makeConnectedTodayViewElements();
    const first = makeAgendaEvent({ id: 'ordinary', title: 'Ordinary first event' });
    const next = makeAgendaEvent({ id: 'up-next', title: 'Real next event' });
    const grouped = groupTodayProjection(projection({
      agenda: makeAgendaDto({ timed_events: [first, next] }),
      next_event: { event_id: next.id, start_utc: 3, end_utc: 4, minutes: 15 },
    }));
    renderTodayView(connected, templates, grouped, noopNavigate);
    const rows = Array.from(connected.timedList.querySelectorAll<HTMLElement>('.today-event-row'));
    expect(rows.map((row) => row.dataset.focusState ?? null)).toEqual([null, 'next']);
    expect(rows[1].querySelector('.today-event-row__focus-status')?.textContent)
      .toBe('Up next · Starts in 15 min');
    expect(connected.focusSection?.classList.contains('hidden')).toBe(true);
  });

  it('keeps a valid all-day focus reference reachable without inventing a timed row', () => {
    const connected = makeConnectedTodayViewElements();
    const allDay = makeAllDayEvent({ id: 'all-day-focus', title: 'All-day availability' });
    const grouped = groupTodayProjection(projection({
      agenda: makeAgendaDto({ all_day_events: [allDay] }),
      active_events: [{ event_id: allDay.id, start_utc: 1, end_utc: 2, minutes: 20 }],
    }));
    renderTodayView(connected, templates, grouped, noopNavigate);
    expect(connected.focusList?.querySelector('.today-focus-item__event')?.textContent)
      .toBe('All-day availability');
    expect(connected.timedList.childElementCount).toBe(0);
  });

  it('renders task-only work with a schedule-only clear state', () => {
    const connected = makeConnectedTodayViewElements();
    const grouped = groupTodayProjection(projection({ due_tasks: [agendaTask('task-only', 'Only real work')] }));
    renderTodayView(connected, templates, grouped, noopNavigate);
    expect(connected.emptyState.classList.contains('hidden')).toBe(true);
    expect(connected.dueSection?.classList.contains('hidden')).toBe(false);
    expect(connected.dueList?.textContent).toContain('Only real work');
    expect(connected.contextSection?.classList.contains('hidden')).toBe(true);
    expect(connected.scheduleClear?.classList.contains('hidden')).toBe(false);
    expect(connected.scheduleClear?.textContent).toBe('No events on the calendar.');
  });

  it('renders localized due context and a keyboard-reachable completion control', () => {
    const connected = makeConnectedTodayViewElements();
    const complete = vi.fn();
    const grouped = groupTodayProjection(projection({
      attention_tasks: [{ ...agendaTask('late-task', 'Pay supplier'), due: '2026-06-26' }],
    }));
    renderTodayView(connected, templates, grouped, noopNavigate, complete);

    const row = connected.attentionList!.querySelector<HTMLElement>('.today-task-row')!;
    const action = row.querySelector<HTMLButtonElement>('.today-task-row__complete')!;
    expect(row.querySelector('.today-task-row__meta')?.textContent).toMatch(/^Overdue /);
    expect(action.type).toBe('button');
    expect(action.getAttribute('aria-label')).toContain('Pay supplier');
    expect(action.querySelector('[data-lucide="check"]')).not.toBeNull();
    expect(action.querySelector('.visually-hidden')?.textContent).toBe('Complete');
    action.click();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][0]).toMatchObject({ id: 'late-task' });
  });

  it('does not infer overdue copy for a noncurrent selected day', () => {
    const connected = makeConnectedTodayViewElements();
    const grouped = groupTodayProjection(projection({
      agenda: makeAgendaDto({ date: '2026-06-27' }),
      current_date: '2026-06-28',
      is_current_date: false,
      attention_tasks: [{ ...agendaTask('older-task', 'File paperwork'), due: '2026-06-26' }],
    }));
    renderTodayView(connected, templates, grouped, noopNavigate, vi.fn());
    expect(connected.attentionList?.querySelector('.today-task-row__meta')?.textContent).toMatch(/^Due /);
  });

  it('deduplicates connected work by entity and hides the rail when relationships are absent', () => {
    const connected = makeConnectedTodayViewElements();
    const linkedTask = { id: 'task-linked', title: 'Shared task' };
    const linkedNote = { id: 'note-linked', title: 'Prep note' };
    const first = makeAgendaEvent({ id: 'one', title: 'First event', originating_task: linkedTask, prep_notes: [linkedNote] });
    const second = makeAgendaEvent({ id: 'two', title: 'Second event', originating_task: linkedTask });
    renderTodayView(connected, templates, groupTodayProjection(projection({ agenda: makeAgendaDto({ timed_events: [first, second] }) })), noopNavigate);
    expect(connected.contextList?.querySelectorAll('.today-context-item')).toHaveLength(2);
    expect(connected.contextList?.textContent).toContain('First event, Second event');
    expect(connected.contextList?.querySelector('.today-context-item[data-event-ids="one two"]')).not.toBeNull();

    renderTodayView(connected, templates, groupTodayProjection(projection({ agenda: makeAgendaDto({ timed_events: [makeAgendaEvent()] }) })), noopNavigate);
    expect(connected.contextSection?.classList.contains('hidden')).toBe(true);
  });
});

describe('TodayController — mutation refresh wiring', () => {
  let app: Application;

  beforeEach(async () => {
    const controllerTemplates = makeTodayTemplates();
    controllerTemplates.eventRow.id = 'tmpl-event-row';
    controllerTemplates.prepNote.id = 'tmpl-prep-note';
    document.body.append(controllerTemplates.eventRow, controllerTemplates.prepNote);
    document.body.insertAdjacentHTML('beforeend', `
      <section
        data-controller="today"
        data-action="jin:refresh-today@window->today#refreshAgenda jin:tasks-changed@window->today#refreshAgenda jin:events-mutated@window->today#refreshAgenda"
        data-today-date-value="2026-06-27"
      >
        <input data-today-target="dateInput" type="date">
        <output data-today-target="dateLabel"></output>
        <p data-today-target="dateEyebrow"></p>
        <section data-today-target="allDaySection"><ul data-today-target="allDayList"></ul></section>
        <section data-today-target="timedSection"><ul data-today-target="timedList"></ul></section>
        <div data-today-target="emptyState"></div>
        <div data-today-target="loadingState"></div>
      </section>
    `);
    invokeMocks.todayProjection.mockReset().mockResolvedValue({
      agenda: makeAgendaDto(), current_date: '2026-06-27', is_current_date: true,
      attention_tasks: [], due_tasks: [], flexible_tasks: [], active_events: [], next_event: null,
      generated_at_utc: '2026-06-27T00:00:00Z',
    });
    app = Application.start();
    app.register('today', TodayController);
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  afterEach(() => app.stop());

  it('reloads the current date once when the real window mutation event fires', async () => {
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(1);
    invokeMocks.todayProjection.mockClear();

    window.dispatchEvent(new CustomEvent('jin:refresh-today'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(1);
    expect(invokeMocks.todayProjection).toHaveBeenCalledWith('2026-06-27');
    expect(invokeMocks.todayProjection.mock.calls[0][0]).not.toBeInstanceOf(Event);
  });

  it('reloads through the same projection path when tasks change', async () => {
    invokeMocks.todayProjection.mockClear();

    window.dispatchEvent(new CustomEvent('jin:tasks-changed'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(1);
    expect(invokeMocks.todayProjection).toHaveBeenCalledWith('2026-06-27');
  });

  it('reloads through the same projection path when synced events mutate', async () => {
    invokeMocks.todayProjection.mockClear();

    window.dispatchEvent(new CustomEvent('jin:events-mutated'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(1);
    expect(invokeMocks.todayProjection).toHaveBeenCalledWith('2026-06-27');
  });
});

function makeProjection(date: string, title = 'Projection event') {
  return {
    agenda: makeAgendaDto({ date, timed_events: [makeAgendaEvent({ id: `evt-${date}`, title })] }),
    current_date: '2026-06-27',
    is_current_date: date === '2026-06-27',
    attention_tasks: [], due_tasks: [], flexible_tasks: [], active_events: [], next_event: null,
    generated_at_utc: '2026-06-27T10:00:00Z',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function flushController(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function mountLifecycleController(startDate = '2026-06-27'): Promise<{ app: Application; section: HTMLElement; controller: TodayController }> {
  const controllerTemplates = makeTodayTemplates();
  controllerTemplates.eventRow.id = 'tmpl-event-row';
  controllerTemplates.prepNote.id = 'tmpl-prep-note';
  document.body.append(controllerTemplates.eventRow, controllerTemplates.prepNote);
  document.body.insertAdjacentHTML('beforeend', `
    <section data-controller="today" data-section-name="today"
      data-action="jin:section-activated->today#activateSection jin:refresh-today@window->today#refreshAgenda jin:tasks-changed@window->today#refreshAgenda jin:events-mutated@window->today#refreshAgenda"
      data-today-date-value="${startDate}">
      <input data-today-target="dateInput" data-action="change->today#dateChanged" type="date"><output data-today-target="dateLabel"></output>
      <p data-today-target="dateEyebrow"></p>
      <p data-today-target="summary"></p>
      <button type="button" data-action="click->today#openCalendar">Open Calendar</button>
      <section data-today-target="allDaySection"><ul data-today-target="allDayList"></ul></section>
      <section data-today-target="timedSection"><ul data-today-target="timedList"></ul></section>
      <section data-today-target="attentionSection" class="hidden"><ul data-today-target="attentionList"></ul></section>
      <section data-today-target="dueSection" class="hidden"><ul data-today-target="dueList"></ul></section>
      <section data-today-target="flexibleSection" class="hidden"><ul data-today-target="flexibleList"></ul></section>
      <aside data-today-target="contextSection" class="hidden"><ul data-today-target="contextList"></ul></aside>
      <div data-today-target="emptyState"></div><div data-today-target="loadingState"></div>
      <section data-today-target="errorState" class="hidden"><p data-today-target="errorMessage"></p><button type="button" data-action="click->today#retryAgenda">Try again</button></section>
      <p data-today-target="refreshState" class="hidden"></p>
    </section>
  `);
  const section = document.querySelector('[data-controller="today"]') as HTMLElement;
  const app = Application.start();
  app.register('today', TodayController);
  await flushController();
  const controller = app.getControllerForElementAndIdentifier(section, 'today') as TodayController;
  return { app, section, controller };
}

describe('TodayController — active-section freshness lifecycle', () => {
  let app: Application | undefined;

  beforeEach(() => {
    document.body.innerHTML = '';
    invokeMocks.todayProjection.mockReset().mockResolvedValue(makeProjection('2026-06-27'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-27T10:00:00Z'));
  });

  afterEach(() => {
    app?.stop();
    app = undefined;
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  });

  it('refreshes on minute boundaries, pauses hidden, and resumes immediately when visible', async () => {
    ({ app } = await mountLifecycleController(''));
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_025);
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await flushController();
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(3);
  });

  it('asks core to resolve the next current day after the midnight minute boundary', async () => {
    const currentProjection = (date: string) => ({ ...makeProjection(date), current_date: date, is_current_date: true });
    vi.setSystemTime(new Date('2026-06-27T23:59:50Z'));
    invokeMocks.todayProjection.mockReset()
      .mockResolvedValueOnce(currentProjection('2026-06-27'))
      .mockResolvedValueOnce(currentProjection('2026-06-28'));
    const mounted = await mountLifecycleController('');
    app = mounted.app;
    await flushController();
    expect(invokeMocks.todayProjection).toHaveBeenCalledWith(undefined);

    await vi.advanceTimersByTimeAsync(10_025);

    expect(invokeMocks.todayProjection).toHaveBeenLastCalledWith(undefined);
    expect((mounted.section.querySelector('[data-today-target="dateInput"]') as HTMLInputElement).value).toBe('2026-06-28');
  });

  it('uses core current-day resolution when visibility resumes after a date rollover', async () => {
    const currentProjection = (date: string) => ({ ...makeProjection(date), current_date: date, is_current_date: true });
    invokeMocks.todayProjection.mockReset()
      .mockResolvedValueOnce(currentProjection('2026-06-27'))
      .mockResolvedValueOnce(currentProjection('2026-06-28'));
    const mounted = await mountLifecycleController('');
    app = mounted.app;
    await flushController();

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.setSystemTime(new Date('2026-06-28T00:00:05Z'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await flushController();

    expect(invokeMocks.todayProjection).toHaveBeenLastCalledWith(undefined);
    expect((mounted.section.querySelector('[data-today-target="dateInput"]') as HTMLInputElement).value).toBe('2026-06-28');
  });

  it('cancels on route leave and reloads only after the router activates Today again', async () => {
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();
    mounted.section.classList.add('hidden');
    await flushController();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(1);

    mounted.section.classList.remove('hidden');
    await flushController();
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(1);
    // Router detail carries an object id only; Today uses its visible section state.
    mounted.section.dispatchEvent(new CustomEvent('jin:section-activated', { detail: { id: 'task-42' } }));
    await flushController();
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(2);
  });

  it('does not let a disconnected deferred request render or restart a timer', async () => {
    const pending = deferred<ReturnType<typeof makeProjection>>();
    invokeMocks.todayProjection.mockReset().mockReturnValue(pending.promise);
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(1);

    mounted.section.remove();
    await flushController();
    pending.resolve(makeProjection('2026-06-27', 'Late response'));
    await flushController();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mounted.section.querySelector('.today-event-row')).toBeNull();
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(1);
  });

  it('keeps the newest successful projection and its date controls after a stale response and failed date refresh', async () => {
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();
    const old = deferred<ReturnType<typeof makeProjection>>();
    const newest = deferred<ReturnType<typeof makeProjection>>();
    invokeMocks.todayProjection.mockReset()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(newest.promise)
      .mockRejectedValueOnce(new Error('temporary outage'));

    void mounted.controller.loadAgenda('2026-06-28');
    void mounted.controller.loadAgenda('2026-06-29');
    newest.resolve(makeProjection('2026-06-29', 'Newest content'));
    await flushController();
    old.resolve(makeProjection('2026-06-28', 'Stale content'));
    await flushController();
    expect(mounted.section.querySelector('.today-event-row__title')?.textContent).toBe('Newest content');
    expect((mounted.section.querySelector('[data-today-target="dateInput"]') as HTMLInputElement).value).toBe('2026-06-29');

    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await mounted.controller.loadAgenda('2026-06-30');
    expect(mounted.section.querySelector('.today-event-row__title')?.textContent).toBe('Newest content');
    expect((mounted.section.querySelector('[data-today-target="dateInput"]') as HTMLInputElement).value).toBe('2026-06-29');
    expect(mounted.section.querySelector('[data-today-target="refreshState"]')?.textContent)
      .toContain('Showing your last loaded plan');
    error.mockRestore();
  });

  it('restores the native date input to the rendered day when a date change fails', async () => {
    const mounted = await mountLifecycleController();
    app = mounted.app;
    const input = mounted.section.querySelector('[data-today-target="dateInput"]') as HTMLInputElement;
    await vi.advanceTimersByTimeAsync(0);
    expect(input.value).toBe('2026-06-27');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    invokeMocks.todayProjection.mockReset().mockRejectedValue(new Error('temporary outage'));

    input.value = '2026-06-30';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect(input.value).toBe('2026-06-27');
    expect(mounted.section.querySelector('[data-today-target="dateLabel"]')?.textContent).not.toBe('');
    error.mockRestore();
  });

  it('shows an initial load failure in Today and retries the requested day', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const recovered = deferred<ReturnType<typeof makeProjection>>();
    invokeMocks.todayProjection.mockReset()
      .mockRejectedValueOnce(new Error('temporary outage'))
      .mockReturnValueOnce(recovered.promise);
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();

    const errorState = mounted.section.querySelector('[data-today-target="errorState"]') as HTMLElement;
    const retry = errorState.querySelector('button') as HTMLButtonElement;
    expect(errorState.classList.contains('hidden')).toBe(false);
    expect(errorState.textContent).toContain('Couldn’t load this day');
    retry.click();
    retry.click();
    await flushController();

    expect(invokeMocks.todayProjection).toHaveBeenLastCalledWith('2026-06-27');
    expect(invokeMocks.todayProjection).toHaveBeenCalledTimes(2);
    expect(errorState.classList.contains('hidden')).toBe(true);
    expect(retry.disabled).toBe(true);
    recovered.resolve(makeProjection('2026-06-27', 'Recovered agenda'));
    await flushController();
    expect(errorState.classList.contains('hidden')).toBe(true);
    expect(retry.disabled).toBe(false);
    expect(mounted.section.querySelector('.today-event-row__title')?.textContent).toBe('Recovered agenda');
    expect(mounted.section.getAttribute('aria-busy')).toBe('false');
    error.mockRestore();
  });
});

function makePreviewTask(overrides: Partial<TaskDto> = {}): TaskDto {
  return {
    id: 'task-preview', title: 'Preview task', status: 'todo', priority: 'medium', due: '2026-06-27', list: 'Work',
    completed_at: null, deleted_at: null, created: '2026-06-01T00:00:00Z', updated: '2026-06-01T00:00:00Z', backlinks: [],
    ...overrides,
  };
}

function makePreviewDetail(overrides: Partial<EventDetailDto['event']> = {}, canEdit = true): EventDetailDto {
  return {
    event: {
      ...makeAgendaEvent({ id: 'event-preview', title: 'Preview event' }),
      location: 'Studio', description: 'Keep this description', recurrence: [], sequence: 1,
      ...overrides,
    } as EventDetailDto['event'],
    edit_token: 'event-preview:1',
    capabilities: {
      display_kind: 'event', can_edit: canEdit, can_delete: canEdit, read_only_reason: canEdit ? null : 'external_authority_or_source',
      can_return_task_to_flexible: false, originating_task: null,
    },
  };
}

describe('TodayController — task and event previews', () => {
  let app: Application | undefined;

  beforeEach(() => {
    document.body.innerHTML = '';
    Object.values(invokeMocks).forEach(mock => { if (typeof mock === 'function') mock.mockReset?.(); });
    invokeMocks.newOperationId.mockReturnValue('preview-operation');
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: function show(this: HTMLDialogElement) { this.setAttribute('open', ''); },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value: function close(this: HTMLDialogElement) { this.removeAttribute('open'); },
    });
  });

  afterEach(() => {
    app?.stop();
    app = undefined;
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
  });

  async function openEventPreview(detail: EventDetailDto): Promise<{ section: HTMLElement; controller: TodayController }> {
    const projection = makeProjection('2026-06-27', detail.event.title);
    projection.agenda.timed_events[0].id = detail.event.id;
    invokeMocks.todayProjection.mockResolvedValue(projection);
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();
    (mounted.section.querySelector('.today-event-row__title') as HTMLButtonElement).click();
    await flushController();
    await new Promise(resolve => setTimeout(resolve, 0));
    return { section: mounted.section, controller: mounted.controller };
  }

  it('uses the current Today projection as the viewer-clock primary in event preview', async () => {
    const detail = makePreviewDetail({
      id: 'viewer-clock', start: '2026-01-15T12:00:00', end: '2026-01-15T13:00:00',
      start_tzid: 'America/Edmonton', end_tzid: 'America/Edmonton',
    });
    const projection = makeProjection('2026-06-27', detail.event.title);
    projection.agenda.display_tz = 'America/Sao_Paulo';
    projection.agenda.timed_events = [makeAgendaEvent({
      id: detail.event.id, start: detail.event.start, end: detail.event.end,
      start_tzid: detail.event.start_tzid,
      start_utc: Date.parse('2026-01-15T19:00:00Z') / 1000,
      end_utc: Date.parse('2026-01-15T20:00:00Z') / 1000,
    })];
    invokeMocks.todayProjection.mockResolvedValue(projection);
    invokeMocks.getEventDetailById.mockResolvedValue(detail);
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();

    (mounted.section.querySelector('.today-event-row__title') as HTMLButtonElement).click();
    await flushController();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(document.querySelector('.event-preview__time')?.textContent).toContain('04:00');
    const zones = document.querySelectorAll<HTMLElement>('.event-preview__zone');
    expect(zones[0].getAttribute('aria-label')).toBe('Your time: America/Sao_Paulo');
    expect(zones[1].getAttribute('aria-label')).toBe('Event time: America/Edmonton');
  });

  it('completes an inline task once, refreshes through the shared signal, and reports failure on its own row', async () => {
    const dueTask: AgendaTaskDto = {
      id: 'inline-task', title: 'Send invoice', status: 'todo', priority: 'medium', due: '2026-06-27',
      list: 'Work', position: '', parent: null, agenda_bucket: 'due',
    };
    const initial = { ...makeProjection('2026-06-27'), due_tasks: [dueTask] };
    const refreshed = { ...makeProjection('2026-06-27'), due_tasks: [] };
    const pending = deferred<TaskDto>();
    const signals = vi.fn();
    invokeMocks.todayProjection.mockResolvedValue(initial);
    invokeMocks.setTaskStatus.mockReturnValue(pending.promise);
    const mounted = await mountLifecycleController();
    app = mounted.app;
    mounted.section.addEventListener('jin:tasks-changed', signals);
    await flushController();

    expect(mounted.section.querySelector('[data-today-target="summary"]')?.textContent).toBe('1 event · 1 task due');
    const complete = mounted.section.querySelector<HTMLButtonElement>('.today-task-row__complete')!;
    complete.focus();
    complete.click();
    complete.click();
    expect(invokeMocks.setTaskStatus).toHaveBeenCalledTimes(1);
    expect(invokeMocks.setTaskStatus).toHaveBeenCalledWith('inline-task', 'done');
    expect(complete.closest('.today-task-row')?.getAttribute('data-state')).toBe('pending');
    expect(complete.closest('.today-task-row')?.querySelector('.today-task-row__feedback')?.textContent).toBe('Marking complete…');

    // An unrelated refresh may replace the row while the save remains in flight.
    // The new row stays pending and cannot issue a second save.
    await mounted.controller.loadAgenda('2026-06-27');
    const replacement = mounted.section.querySelector<HTMLButtonElement>('.today-task-row__complete')!;
    expect(replacement.closest('.today-task-row')?.getAttribute('data-state')).toBe('pending');
    expect(replacement.disabled).toBe(true);
    expect(replacement.closest('.today-task-row')?.querySelector('.today-task-row__feedback')?.textContent).toBe('Marking complete…');

    invokeMocks.todayProjection.mockResolvedValueOnce(refreshed);
    pending.resolve(makePreviewTask({ id: 'inline-task', status: 'done' }));
    await flushController();

    expect(signals).toHaveBeenCalledTimes(1);
    expect(mounted.section.querySelector('.today-task-row')).toBeNull();
    expect(document.activeElement).toBe(mounted.section.querySelector('[data-today-target="dateLabel"]'));

    const failedProjection = { ...makeProjection('2026-06-27'), due_tasks: [dueTask] };
    invokeMocks.todayProjection.mockResolvedValue(failedProjection);
    invokeMocks.setTaskStatus.mockRejectedValueOnce(new Error('offline'));
    await mounted.controller.loadAgenda('2026-06-27');
    const retry = mounted.section.querySelector<HTMLButtonElement>('.today-task-row__complete')!;
    retry.click();
    await flushController();
    const failedRow = mounted.section.querySelector('.today-task-row')!;
    expect(failedRow.getAttribute('data-state')).toBe('failed');
    expect(retry.disabled).toBe(false);
    expect(failedRow.querySelector('.today-task-row__feedback')?.textContent).toContain('Could not mark complete');
  });

  it('keeps the original occurrence complete and reports a distinct persisted successor', async () => {
    const dueTask: AgendaTaskDto = {
      id: 'routine-inline', title: 'Morning review', status: 'todo', priority: 'none', due: '2026-06-27',
      list: 'Work', position: '', parent: null, agenda_bucket: 'due',
    };
    invokeMocks.todayProjection
      .mockResolvedValueOnce({ ...makeProjection('2026-06-27'), due_tasks: [dueTask] })
      // The post-mutation projection can fail independently. The existing row
      // must still keep the returned original complete.
      .mockRejectedValueOnce(new Error('projection temporarily unavailable'));
    invokeMocks.setTaskStatus.mockResolvedValue(makePreviewTask({
      id: 'routine-inline', status: 'done', due: '2026-06-27',
      recurrence_effect: { created_ids: ['routine-next'], next_occurrence_id: 'routine-next', next_due: '2026-06-28', preserved_exception_count: 0, retired_count: 0 },
    }));
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();
    const complete = mounted.section.querySelector<HTMLButtonElement>('.today-task-row__complete')!;
    complete.click();
    await flushController();

    const row = mounted.section.querySelector('.today-task-row')!;
    expect(row.dataset.state).toBe('complete');
    expect(complete.disabled).toBe(true);
    expect(complete.getAttribute('aria-label')).toBe('Task is complete');
    expect(invokeMocks.setTaskStatus).toHaveBeenCalledWith('routine-inline', 'done');
    expect(row.querySelector('.today-task-row__feedback')?.textContent).toContain('Next:');
  });

  it('opens Calendar through the existing router navigation event', async () => {
    invokeMocks.todayProjection.mockResolvedValue(makeProjection('2026-06-27'));
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();
    const navigate = vi.fn();
    mounted.section.addEventListener('jin:navigate', navigate);

    (mounted.section.querySelector('[data-action="click->today#openCalendar"]') as HTMLButtonElement).click();

    expect(navigate).toHaveBeenCalledTimes(1);
    expect((navigate.mock.calls[0][0] as CustomEvent).detail).toEqual({ kind: 'events' });
  });

  it('always renders the selected calendar date in the masthead regardless of current-day status', async () => {
    const coreCurrent = { ...makeProjection('2026-06-27'), current_date: '2032-01-04', is_current_date: true };
    const selectedPast = { ...makeProjection('2026-06-27'), current_date: '2026-06-28', is_current_date: false };
    invokeMocks.todayProjection.mockResolvedValueOnce(coreCurrent).mockResolvedValueOnce(selectedPast);
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();
    const label = mounted.section.querySelector<HTMLOutputElement>('[data-today-target="dateLabel"]')!;
    const expectedDate = formatDisplayDate('2026-06-27', '');
    expect(label.textContent).toBe(expectedDate);
    expect(label.textContent).not.toBe('Today');

    await mounted.controller.loadAgenda('2026-06-27');
    expect(label.textContent).toBe(expectedDate);
  });

  it('shared_event_companion: opens shared Preview and keeps Today lanes after mutation (AC-CALX-048)', async () => {
    const first = makeProjection('2026-06-27', 'Preview event');
    const refreshed = makeProjection('2026-06-27', 'Renamed event');
    const detail = makePreviewDetail();
    const canonical = makePreviewDetail({ title: 'Renamed event', location: 'Library' });
    invokeMocks.todayProjection.mockResolvedValueOnce(first).mockResolvedValue(refreshed);
    invokeMocks.getEventDetailById.mockResolvedValueOnce(detail).mockResolvedValue(canonical);
    invokeMocks.editEventDelta.mockResolvedValue({ event: canonical.event, no_op: false });
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();

    (mounted.section.querySelector('.today-event-row__title') as HTMLButtonElement).click();
    await flushController();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.querySelector('.event-preview, .event-companion')).toBeTruthy();
    expect(mounted.section.classList.contains('hidden')).toBe(false);

    document.querySelector<HTMLButtonElement>('.event-preview__edit')?.click();
    await flushController();
    const title = document.querySelector<HTMLInputElement>('#event-composer-title')!;
    title.value = 'Renamed event';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector<HTMLButtonElement>('.event-composer__save')!.click();
    await flushController();
    await flushController();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(invokeMocks.editEventDelta).toHaveBeenCalled();
    const payload = invokeMocks.editEventDelta.mock.calls[0][0];
    expect(payload.delta).toMatchObject({ title: 'Renamed event' });
    expect(payload.delta.temporal).toBeUndefined();
    expect(mounted.section.querySelector('.today-event-row__title')?.textContent).toBe('Renamed event');
    expect(mounted.section.classList.contains('hidden')).toBe(false);
    // Companion stays open on Preview after save (AC-048).
    expect(document.querySelector('.event-preview, .event-companion')).toBeTruthy();
  });

  it('hides a previewed event as a personal schedule choice and refreshes Today', async () => {
    const detail = makePreviewDetail({ id: 'company-appointment', title: 'Team appointment' });
    const visible = makeProjection('2026-06-27', detail.event.title);
    visible.agenda.timed_events[0].id = detail.event.id;
    const hidden = makeProjection('2026-06-27');
    hidden.agenda.timed_events = [];
    invokeMocks.todayProjection.mockResolvedValueOnce(visible).mockResolvedValueOnce(hidden);
    invokeMocks.getEventDetailById.mockResolvedValue(detail);
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();

    (mounted.section.querySelector('.today-event-row__title') as HTMLButtonElement).click();
    await flushController();
    await new Promise(resolve => setTimeout(resolve, 0));
    document.querySelector<HTMLButtonElement>('.event-preview__hide-event')!.click();
    await flushController();

    expect(document.querySelector('.event-preview, .event-companion')).toBeNull();
    expect(invokeMocks.todayProjection).toHaveBeenLastCalledWith('2026-06-27', {
      hidden_event_ids: ['company-appointment'],
      hidden_calendars: [],
    });
    expect(document.activeElement).toBe(mounted.section.querySelector('[data-today-target="dateLabel"]'));
  });

  it('returns Escape to the exact timed event opener when focus repeats the same event', async () => {
    const detail = makePreviewDetail();
    const projection = makeProjection('2026-06-27', detail.event.title);
    projection.agenda.timed_events[0].id = detail.event.id;
    projection.active_events = [{ event_id: detail.event.id, start_utc: 1, end_utc: 2, minutes: 20 }];
    invokeMocks.todayProjection.mockResolvedValue(projection);
    invokeMocks.getEventDetailById.mockResolvedValue(detail);
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();

    const focusCopy = mounted.section.querySelector<HTMLButtonElement>('.today-focus-item__event')!;
    const timedOpener = mounted.section.querySelector<HTMLButtonElement>('.today-event-row__title')!;
    timedOpener.focus();
    timedOpener.click();
    await flushController();
    await new Promise(resolve => setTimeout(resolve, 0));

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushController();

    expect(document.activeElement).toBe(timedOpener);
    expect(document.activeElement).not.toBe(focusCopy);
  });

  it('keeps the original event opener through an event preview retry', async () => {
    const detail = makePreviewDetail();
    const projection = makeProjection('2026-06-27', detail.event.title);
    projection.agenda.timed_events[0].id = detail.event.id;
    projection.active_events = [{ event_id: detail.event.id, start_utc: 1, end_utc: 2, minutes: 20 }];
    invokeMocks.todayProjection.mockResolvedValue(projection);
    invokeMocks.getEventDetailById
      .mockRejectedValueOnce(new Error('temporary outage'))
      .mockResolvedValueOnce(detail);
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();

    const focusCopy = mounted.section.querySelector<HTMLButtonElement>('.today-focus-item__event')!;
    const timedOpener = mounted.section.querySelector<HTMLButtonElement>('.today-event-row__title')!;
    timedOpener.focus();
    timedOpener.click();
    await flushController();
    (document.querySelector('.today-preview__retry') as HTMLButtonElement).click();
    await flushController();
    await new Promise(resolve => setTimeout(resolve, 0));

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushController();

    expect(document.activeElement).toBe(timedOpener);
    expect(document.activeElement).not.toBe(focusCopy);
  });

  it('opens a task preview and keeps a failed task mutation visible for retry', async () => {
    const projection = makeProjection('2026-06-27', 'Event with task');
    projection.agenda.timed_events[0].originating_task = { id: 'task-preview', title: 'Preview task' };
    invokeMocks.todayProjection.mockResolvedValue(projection);
    invokeMocks.getTaskById.mockResolvedValue(makePreviewTask());
    invokeMocks.setTaskStatus.mockRejectedValue(new Error('offline'));
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();

    (mounted.section.querySelector('.today-event-row__task-link') as HTMLAnchorElement).click();
    await flushController();
    expect(document.querySelector('.today-preview__go')?.textContent).toBe('Go to task');
    expect(document.querySelector('.today-preview__body')).toBeNull();
    expect(document.querySelector('.today-preview__tags')).toBeNull();
    (document.querySelector('.today-preview__controls .btn-secondary') as HTMLButtonElement).click();
    await flushController();

    expect(invokeMocks.setTaskStatus).toHaveBeenCalledWith('task-preview', 'done');
    expect(document.querySelector('.today-preview__message')?.textContent).toContain('Could not update');
    expect(document.querySelector('#jin-modal-root dialog')).not.toBeNull();
  });

  it('keeps task context readable before offering the full-task exit', async () => {
    const projection = makeProjection('2026-06-27', 'Event with task');
    projection.agenda.timed_events[0].originating_task = { id: 'task-preview', title: 'Preview task' };
    invokeMocks.todayProjection.mockResolvedValue(projection);
    invokeMocks.getTaskById.mockResolvedValue(makePreviewTask({ body: 'Real task context' }));
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();

    (mounted.section.querySelector('.today-event-row__task-link') as HTMLAnchorElement).click();
    await flushController();

    const controls = document.querySelector('.today-preview__controls')!;
    const goToTask = document.querySelector('.today-preview__go')!;
    expect(controls.compareDocumentPosition(goToTask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders only usable get_task detail fields and retries a failed preview fetch', async () => {
    const projection = makeProjection('2026-06-27', 'Event with task');
    projection.agenda.timed_events[0].originating_task = { id: 'task-preview', title: 'Preview task' };
    invokeMocks.todayProjection.mockResolvedValue(projection);
    invokeMocks.getTaskById
      .mockRejectedValueOnce(new Error('temporary outage'))
      .mockResolvedValueOnce(makePreviewTask({ body: 'Real task context', tags: ['home', ''], list: 'Personal' }));
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();

    (mounted.section.querySelector('.today-event-row__task-link') as HTMLAnchorElement).click();
    await flushController();
    expect(document.querySelector('.today-preview__retry')?.textContent).toBe('Try again');
    (document.querySelector('.today-preview__retry') as HTMLButtonElement).click();
    await flushController();

    expect(document.querySelector('.today-preview__list')?.textContent).toBe('Personal');
    expect(document.querySelector('.today-preview__body')?.textContent).toBe('Real task context');
    expect(document.querySelector('.today-preview__tags')?.textContent).toBe('home');
  });

  it('publishes a successful task mutation after its preview has closed', async () => {
    const projection = makeProjection('2026-06-27', 'Event with task');
    projection.agenda.timed_events[0].originating_task = { id: 'task-preview', title: 'Preview task' };
    const pending = deferred<TaskDto>();
    const mutationSignals = vi.fn();
    invokeMocks.todayProjection.mockResolvedValue(projection);
    invokeMocks.getTaskById.mockResolvedValue(makePreviewTask());
    invokeMocks.setTaskStatus.mockReturnValue(pending.promise);
    const mounted = await mountLifecycleController();
    app = mounted.app;
    mounted.section.addEventListener('jin:tasks-changed', mutationSignals);
    await flushController();

    (mounted.section.querySelector('.today-event-row__task-link') as HTMLAnchorElement).click();
    await flushController();
    (document.querySelector('.today-preview__controls .btn-secondary') as HTMLButtonElement).click();
    document.querySelector<HTMLDialogElement>('#jin-modal-root dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
    pending.resolve(makePreviewTask({ status: 'done' }));
    await flushController();

    expect(mutationSignals).toHaveBeenCalledTimes(1);
    expect(document.querySelector('#jin-modal-root dialog')).toBeNull();
  });

  it('returns task preview to its connected-work opener, then the same task when that opener is gone', async () => {
    const projection = makeProjection('2026-06-27', 'Event with task');
    projection.agenda.timed_events[0].originating_task = { id: 'task-preview', title: 'Preview task' };
    invokeMocks.todayProjection.mockResolvedValue(projection);
    invokeMocks.getTaskById.mockResolvedValue(makePreviewTask());
    const mounted = await mountLifecycleController();
    app = mounted.app;
    await flushController();

    const connectedOpener = mounted.section.querySelector<HTMLButtonElement>('.today-context-item__link')!;
    const sameTaskElsewhere = mounted.section.querySelector<HTMLElement>('.today-event-row__task-link')!;
    connectedOpener.focus();
    connectedOpener.click();
    await flushController();
    document.querySelector<HTMLDialogElement>('#jin-modal-root dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
    await flushController();
    expect(document.activeElement).toBe(connectedOpener);

    connectedOpener.focus();
    connectedOpener.click();
    await flushController();
    connectedOpener.remove();
    document.querySelector<HTMLDialogElement>('#jin-modal-root dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
    await flushController();
    expect(document.activeElement).toBe(sameTaskElsewhere);
  });




});
