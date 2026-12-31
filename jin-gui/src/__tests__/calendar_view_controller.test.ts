// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Application } from '@hotwired/stimulus';
import { listen } from '@tauri-apps/api/event';
import CalendarViewController, { eventIntersectsDate } from '../controllers/calendar_view_controller';
import CalendarController from '../controllers/calendar_controller';
import { initIcons } from '../lib/icons';
import { googleCalendarKey, saveCalendarColor } from '../lib/calendar/colors';
import type { EventDto } from '../types/dto';

const mocks = vi.hoisted(() => ({
  listEvents: vi.fn(), createEvent: vi.fn(), createRoutedEvent: vi.fn(), listGoogleAccounts: vi.fn(),
  newOperationId: vi.fn(() => 'create-test-operation'),
  deleteEvent: vi.fn(), promoteTask: vi.fn(), listTasks: vi.fn(),
  previewRecurrence: vi.fn(),
  syncCalendarEvent: vi.fn(),
  calendarRangeProjection: vi.fn(),
  getEventDetailById: vi.fn(),
  appConfig: vi.fn(), calendarSyncActivity: vi.fn().mockResolvedValue({ running: false, revision: 0, kind: null }),
}));

vi.mock('../invoke', () => mocks);
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('../lib/icons', () => ({ initIcons: vi.fn() }));

function makeEvent(overrides: Partial<EventDto> = {}): EventDto {
  return {
    id: 'event-1', title: 'Overnight workshop', description: 'Keep this description',
    location: 'Studio 4', start: '2026-08-20T23:30:00', end: '2026-08-22T01:15:00',
    is_all_day: false, start_tzid: 'America/Sao_Paulo', end_tzid: 'America/Sao_Paulo',
    floating: false, status: 'confirmed', source: 'jin', authority: 'jin', ical_uid: 'event-1@jin',
    derived_from: null, recurrence: [], recurring_event_id: null, original_start: null,
    master_id: null, recurrence_unexpanded: false, sequence: 3,
    created: '2026-08-01T10:00:00-03:00', updated: '2026-08-01T10:00:00-03:00', backlinks: [],
    ...overrides,
  };
}


function toProjectionEntry(event: EventDto) {
  const isAllDay = event.is_all_day;
  const startDate = event.start.slice(0, 10);
  let endDate = event.end.slice(0, 10);
  if (isAllDay) {
    const end = new Date(`${endDate}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() - 1);
    endDate = end.toISOString().slice(0, 10);
  } else if (event.end.includes('T') && event.end.slice(11, 19) === '00:00:00') {
    const end = new Date(`${endDate}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() - 1);
    endDate = end.toISOString().slice(0, 10);
  }
  return {
    event_id: event.id,
    title: event.title,
    slot_state: isAllDay ? 'all_day' as const : event.floating ? 'floating' as const : 'anchored' as const,
    start_date: startDate,
    end_date: endDate,
    start_display: isAllDay ? startDate : event.start.slice(0, 19),
    end_display: isAllDay ? endDate : event.end.slice(0, 19),
    start_utc: null,
    end_utc: null,
    continuation_dates: [] as string[],
    elapsed_minutes: 60,
    start_tzid: event.start_tzid,
    end_tzid: event.end_tzid,
    is_all_day: isAllDay,
    floating: event.floating,
    start_resolution: 'exact' as const,
    end_resolution: 'exact' as const,
    temporal_editable: true,
    temporal_disabled_reason: null,
  };
}

function mockProjectionFromListEvents(): void {
  mocks.calendarRangeProjection.mockImplementation(async (input: { from: string; to: string }) => {
    const events = await mocks.listEvents() as EventDto[];
    return {
      from: input.from,
      to: input.to,
      display_tz: 'UTC',
      entries: events.map(toProjectionEntry),
    };
  });
}

function fixture(): string {
  return `
    <section data-controller="calendar-view" data-action="jin:events-mutated@window->calendar-view#handleMutation" aria-label="Calendar">
      <aside data-sidebar-context="events"><div data-calendar-view-target="filterHost"></div><button data-calendar-view-target="notificationsLink"><span>Notifications</span></button><button data-calendar-view-target="manageCalendarsLink"><span>Calendar connections</span></button></aside>
      <div data-calendar-view-target="workspace" class="calendar-workspace">
        <div data-calendar-view-target="field" class="calendar-field">
          <div data-calendar-view-target="monthView"><div data-calendar-view-target="monthViewContent"></div></div>
          <div data-calendar-view-target="dayView" class="hidden"><div data-calendar-view-target="dayViewContent"></div></div>
        </div>
      </div>
      <div data-events-target="detailPanel" class="hidden"></div>
      <button class="calendar-global-add" data-calendar-view-target="createEventBtn"></button>
    </section>
    <template id="tmpl-calendar">
      <div class="calendar-widget">
        <div class="calendar-widget__header">
          <button class="calendar-widget__year-prev"></button><button class="calendar-widget__month-prev"></button>
          <span class="calendar-widget__month-label"></span>
          <button class="calendar-widget__month-next"></button><button class="calendar-widget__year-next"></button>
        </div>
        <div class="calendar-widget__weekdays">${Array.from({ length: 7 }, () => '<abbr class="calendar-widget__weekday"></abbr>').join('')}</div>
        <div class="calendar-widget__grid" role="grid"></div>
        <div class="calendar-widget__footer"><button class="calendar-widget__today-btn">Today</button><button class="calendar-widget__clear-btn">Clear</button><button class="calendar-widget__commit-btn" hidden>Use dates</button></div>
      </div>
    </template>`;
}


async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('CalendarViewController safety and mode invariants', () => {
  let app: Application;
  let controller: CalendarViewController;

  beforeEach(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-08-20T12:00:00'));
    localStorage.clear();
    document.body.innerHTML = fixture();
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true, value() { this.setAttribute('open', ''); },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true, value() { this.removeAttribute('open'); },
    });
    const event = makeEvent();
    mocks.listEvents.mockReset().mockResolvedValue([event]);
    mockProjectionFromListEvents();
    mocks.getEventDetailById.mockReset().mockImplementation(async (id: string) => {
      const events = await mocks.listEvents() as EventDto[];
      const found = events.find(item => item.id === id) ?? event;
      return {
        event: found,
        edit_token: 'tok',
        capabilities: {
          display_kind: 'event',
          can_edit: true,
          can_delete: true,
          read_only_reason: null,
          can_return_task_to_flexible: false,
          originating_task: null,
          recurrence_scopes: ['this_occurrence', 'entire_series'],
        },
      };
    });
    mocks.listTasks.mockReset().mockResolvedValue([]);
    mocks.createEvent.mockReset().mockResolvedValue(event);
    mocks.createRoutedEvent.mockReset().mockResolvedValue(event);
    mocks.syncCalendarEvent.mockReset().mockResolvedValue(1);
    mocks.listGoogleAccounts.mockReset().mockResolvedValue([]);
    mocks.appConfig.mockReset().mockResolvedValue({ display_tz: 'UTC', comparison_tzs: [] });
    mocks.deleteEvent.mockReset().mockResolvedValue(event);
    mocks.promoteTask.mockReset().mockResolvedValue(event);
    mocks.previewRecurrence.mockReset().mockResolvedValue({
      recurrence: ['RRULE:FREQ=WEEKLY'],
      occurrences: ['2026-08-20T12:00:00-03:00', '2026-08-27T12:00:00-03:00', '2026-09-03T12:00:00-03:00'],
    });
    app = Application.start();
    app.register('calendar', CalendarController);
    app.register('calendar-view', CalendarViewController);
    await flush();
    const host = document.querySelector<HTMLElement>('[data-controller="calendar-view"]')!;
    controller = app.getControllerForElementAndIdentifier(host, 'calendar-view') as CalendarViewController;
    vi.mocked(initIcons).mockClear();
  });

  afterEach(() => {
    controller.disconnect();
    app.stop();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('day rows route to authoritative detail without GUI-local mutation affordances', async () => {
    controller.selectDate('2026-08-20');
    const detail = document.querySelector<HTMLButtonElement>('.calendar-timegrid__event')!;

    expect(detail.dataset.eventId).toBe('event-1');
    expect(detail.querySelector('.calendar-event-actions')).toBeNull();
    expect(document.querySelector('[aria-label^="Edit "]')).toBeNull();
    expect(document.querySelector('[aria-label^="Delete "]')).toBeNull();
  });

  it('anchors Agenda activation to its matching grid occurrence and restores the exact Agenda focus', async () => {
    controller.selectDate('2026-08-20');
    const agenda = document.querySelector<HTMLButtonElement>('.calendar-timegrid__agenda-item')!;
    const grid = document.querySelector<HTMLButtonElement>('.calendar-timegrid__event')!;
    const openDetail = vi.spyOn(
      controller as unknown as { openEventDetail: (id: string, anchor: HTMLElement) => void },
      'openEventDetail',
    );

    agenda.click();
    expect(openDetail).toHaveBeenCalledWith(agenda.dataset.eventId, grid, agenda);
    expect(document.activeElement).toBe(agenda);
    await flush();
    await flush();

    const companion = (controller as unknown as { companion?: { close: () => void; invoker?: HTMLElement | null } }).companion;
    expect(companion).toBeTruthy();
    expect(companion?.invoker).toBe(agenda);
    // The companion restores this connected invoker on close. jsdom resets
    // focus to body when its dialog host is removed, so assert the stored
    // platform-facing restore target rather than that harness artefact.
  });

  it('uses the clicked Agenda row when its matching grid occurrence is outside the timeline viewport', () => {
    controller.selectDate('2026-08-20');
    const agenda = document.querySelector<HTMLButtonElement>('.calendar-timegrid__agenda-item')!;
    const grid = document.querySelector<HTMLButtonElement>('.calendar-timegrid__event')!;
    const scroller = document.querySelector<HTMLElement>('.calendar-timegrid__scroller')!;
    vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue(new DOMRect(400, -80, 120, 44));
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(200, 100, 900, 600));
    const openDetail = vi.spyOn(
      controller as unknown as { openEventDetail: (id: string, anchor: HTMLElement, returnFocus: HTMLElement) => void },
      'openEventDetail',
    );

    agenda.click();
    expect(openDetail).toHaveBeenCalledWith(agenda.dataset.eventId, agenda, agenda);
  });

  it('reloads an initially empty calendar when sync announces imported events', async () => {
    mocks.listEvents.mockResolvedValue([]);
    await controller.loadCalendar();
    expect(document.querySelector('[data-event-id="imported-google-event"]')).toBeNull();

    mocks.listEvents.mockResolvedValue([
      makeEvent({
        id: 'imported-google-event',
        title: 'Imported from Google',
        source: 'google',
        authority: 'google',
        start: '2026-08-20T14:00:00',
        end: '2026-08-20T15:00:00',
      }),
    ]);
    window.dispatchEvent(new CustomEvent('jin:events-mutated'));
    await flush();

    controller.selectDate('2026-08-20');
    expect(document.querySelector('[data-event-id="imported-google-event"]')?.textContent)
      .toContain('Imported from Google');
  });

  it('shows newly discovered empty Google calendars without waiting for an event', async () => {
    mocks.listGoogleAccounts.mockResolvedValue([]);
    await controller.loadCalendar();
    expect(document.querySelectorAll('.calendar-filter input[data-calendar-key^="google:"]')).toHaveLength(0);

    window.dispatchEvent(new CustomEvent('jin:google-accounts-loaded', {
      detail: [{
        id: 'account-work', alias: 'Work', principal: null, state: 'connected', auth_generation: 1,
        calendars: [{
          account_id: 'account-work', calendar_id: 'team', name: 'Team', primary: false,
          access_role: 'writer', writable: true, enabled: true, available: true, route_generation: 1,
          allowed_conference_solution_types: [],
        }],
      }],
    }));
    await flush();

    const key = googleCalendarKey('account-work', 'team');
    const row = document.querySelector<HTMLInputElement>(`.calendar-filter input[data-calendar-key="${key}"]`);
    expect(row?.checked).toBe(true);
    expect(row?.getAttribute('aria-label')).toBe('Team Work');
    expect(row?.parentElement?.querySelector('.calendar-filter__name')?.textContent).toBe('Team');
    expect(row?.parentElement?.querySelector('.calendar-filter__account')?.textContent).toBe('Work');
  });

  it('reloads once after the native initial Google import settles', async () => {
    const callbacks: Array<(event: { payload: unknown }) => void> = [];
    vi.mocked(listen).mockImplementation(async (_event, callback) => {
      callbacks.push(callback as (event: { payload: unknown }) => void);
      return () => {};
    });
    await (controller as unknown as { subscribeToGoogleInitialPulls(): Promise<void> }).subscribeToGoogleInitialPulls();
    await flush();
    const refresh = vi.spyOn(controller, 'loadCalendar');
    mocks.listEvents.mockResolvedValue([makeEvent({ id: 'native-import', title: 'Native import' })]);

    const callback = callbacks.at(-1)!;
    callback({ payload: { attempt_id: 'attempt-work', account_id: 'account-work', status: 'ok' } });
    callback({ payload: { attempt_id: 'attempt-home', account_id: 'account-home', status: 'partial' } });
    await flush();

    expect(refresh).toHaveBeenCalledTimes(1);
    controller.selectDate('2026-08-20');
    expect(document.querySelector('[data-event-id="native-import"]')?.textContent).toContain('Native import');
  });

  it('reloads once after the periodic inbound calendar watch reports a change', async () => {
    const callbacks: Array<(event: { payload: unknown }) => void> = [];
    vi.mocked(listen).mockImplementation(async (_event, callback) => {
      callbacks.push(callback as (event: { payload: unknown }) => void);
      return () => {};
    });
    await (controller as unknown as { subscribeToCalendarWatch(): Promise<void> }).subscribeToCalendarWatch();
    await flush();
    const refresh = vi.spyOn(controller, 'loadCalendar');

    callbacks.at(-1)!({ payload: null });
    await flush();

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps newer Google discovery when an older Calendar route read resolves late', async () => {
    let resolveOldAccounts!: (accounts: any[]) => void;
    const oldAccounts = new Promise<any[]>(resolve => { resolveOldAccounts = resolve; });
    mocks.listGoogleAccounts.mockImplementationOnce(() => oldAccounts);
    const loading = controller.loadCalendar();
    await Promise.resolve();

    window.dispatchEvent(new CustomEvent('jin:google-accounts-loaded', {
      detail: [{
        id: 'fresh', alias: 'Fresh', principal: null, state: 'connected', auth_generation: 1,
        calendars: [{ account_id: 'fresh', calendar_id: 'current', name: 'Current', primary: false,
          access_role: 'writer', writable: true, enabled: true, available: true, route_generation: 1,
          allowed_conference_solution_types: [] }],
      }],
    }));
    resolveOldAccounts([{ id: 'stale', alias: 'Stale', principal: null, state: 'connected', auth_generation: 1,
      calendars: [{ account_id: 'stale', calendar_id: 'old', name: 'Old', primary: false,
        access_role: 'writer', writable: true, enabled: true, available: true, route_generation: 1,
        allowed_conference_solution_types: [] }],
    }]);
    await loading;

    const current = document.querySelector<HTMLInputElement>(
      `.calendar-filter input[data-calendar-key="${googleCalendarKey('fresh', 'current')}"]`,
    );
    expect(current?.getAttribute('aria-label')).toBe('Current Fresh');
    expect(current?.parentElement?.querySelector('.calendar-filter__name')?.textContent).toBe('Current');
    expect(current?.parentElement?.querySelector('.calendar-filter__account')?.textContent).toBe('Fresh');
    expect(document.querySelector('.calendar-filter')?.textContent).not.toContain('Old');
  });

  it('unsubscribes when the Calendar route disconnects before the native listener resolves', async () => {
    let resolveListen!: (unlisten: () => void) => void;
    const unlisten = vi.fn();
    vi.mocked(listen).mockImplementationOnce(() => new Promise(resolve => { resolveListen = resolve; }));
    const subscribing = (controller as unknown as { subscribeToGoogleInitialPulls(): Promise<void> }).subscribeToGoogleInitialPulls();
    controller.disconnect();
    resolveListen(unlisten);
    await subscribing;

    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it('reconciles an initial import when the Calendar route becomes active', async () => {
    mocks.listEvents.mockResolvedValue([]);
    await controller.loadCalendar();
    mocks.listEvents.mockResolvedValue([
      makeEvent({ id: 'initial-import', title: 'Imported on connect' }),
    ]);

    controller.activateSection();
    await flush();
    controller.selectDate('2026-08-20');

    expect(document.querySelector('[data-event-id="initial-import"]')?.textContent)
      .toContain('Imported on connect');
  });

  it('does not reload twice for mutations it already refreshes locally', async () => {
    mocks.listEvents.mockClear();

    controller.handleMutation(new CustomEvent('jin:events-mutated', {
      detail: { source: 'calendar-view' },
    }));
    await flush();

    expect(mocks.listEvents).not.toHaveBeenCalled();
  });

  it('refreshes calendar data after sync without revealing it over the open event detail', async () => {
    const detail = document.querySelector<HTMLElement>('[data-events-target="detailPanel"]')!;
    const month = document.querySelector<HTMLElement>('[data-calendar-view-target="monthView"]')!;
    const day = document.querySelector<HTMLElement>('[data-calendar-view-target="dayView"]')!;
    detail.classList.remove('hidden');
    month.classList.add('hidden'); day.classList.add('hidden');
    mocks.listEvents.mockResolvedValue([makeEvent({ title: 'Synced meeting' })]);
    mockProjectionFromListEvents();
    window.dispatchEvent(new CustomEvent('jin:events-mutated', { detail: { source: 'events' } }));
    await flush();
    await flush();
    expect(detail.classList.contains('hidden')).toBe(false);
    expect(month.classList.contains('hidden')).toBe(true);
    expect(day.classList.contains('hidden')).toBe(true);
    controller.restoreActiveView();
    await flush();
    await flush();
    expect(document.querySelector('[data-event-id="event-1"]')?.textContent).toContain('Synced meeting');
  });


  it('keeps create entry on the companion; legacy dialog is removed', async () => {
    expect((controller as unknown as { openEventEdit?: unknown }).openEventEdit).toBeUndefined();
    expect(document.querySelector('#jin-event-dialog, [data-calendar-view-target="eventModal"]')).toBeNull();
    await controller.openEventCreate();
    expect(document.querySelector('.event-composer')).toBeTruthy();
    expect(document.querySelector('#event-composer-title')).toBeTruthy();
    expect(mocks.createEvent).not.toHaveBeenCalled();
  });

  it('opens a global event with the configured display date and timezone before projection is available', async () => {
    vi.setSystemTime(new Date('2026-08-20T02:30:00Z'));
    Object.assign(controller as unknown as {
      selectedDate: string | null;
      rangeProjection: null;
      timezones: { display_tz: string; comparison_tzs: string[] };
    }, {
      selectedDate: null,
      rangeProjection: null,
      timezones: { display_tz: 'America/Sao_Paulo', comparison_tzs: [] },
    });

    await controller.openEventCreate();

    const draft = (controller as unknown as {
      companion: { getDraft(): { temporal: { start_date: string; timezone: string; end_timezone: string } } | null };
    }).companion.getDraft();
    expect(draft?.temporal).toMatchObject({
      start_date: '2026-08-19',
      timezone: 'America/Sao_Paulo',
      end_timezone: 'America/Sao_Paulo',
    });
  });

  it('uses the configured display day in the month grid instead of browser-local today', async () => {
    vi.setSystemTime(new Date('2026-08-20T02:30:00Z'));
    Object.assign(controller as unknown as {
      rangeProjection: null;
      timezones: { display_tz: string; comparison_tzs: string[] };
      currentYear: number;
      currentMonth: number;
    }, {
      rangeProjection: null,
      timezones: { display_tz: 'America/Denver', comparison_tzs: [] },
      currentYear: 2026,
      currentMonth: 8,
    });
    (controller as unknown as { paintCurrentView(): void }).paintCurrentView();
    expect(document.querySelector('[aria-current="date"]')?.getAttribute('data-date')).toBe('2026-08-19');
  });

  it('companion create serializes through createInputFromDraft without writing before Save', async () => {
    await controller.openEventCreate();
    const title = document.querySelector<HTMLInputElement>('#event-composer-title')!;
    title.value = 'Quiet retreat';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    expect(mocks.createEvent).not.toHaveBeenCalled();
    const draft = (controller as unknown as { companion: { getDraft(): { title: string } | null } }).companion.getDraft();
    expect(draft?.title).toBe('Quiet retreat');
  });

  it('dismisses a blank draft over the real month grid without selecting or opening the clicked date', async () => {
    const companion = (controller as unknown as { companion: { setContentBox(width: number): void; isOpen(): boolean } }).companion;
    companion.setContentBox(1100);
    const add = document.querySelector<HTMLButtonElement>('.calendar-day-add')!;
    add.click();
    const title = document.querySelector<HTMLInputElement>('#event-composer-title')!;
    expect(title).toBeTruthy();
    title.blur();
    const cell = document.querySelectorAll<HTMLElement>('.calendar-day-cell')[10];
    cell.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
    window.dispatchEvent(new Event('pointerup', { bubbles: true, cancelable: true }));
    cell.click();
    await flush();
    expect(companion.isOpen()).toBe(false);
    expect(document.querySelector('.event-composer')).toBeNull();
    expect(mocks.createEvent).not.toHaveBeenCalled();
    cell.click();
    expect(companion.isOpen()).toBe(true);
    expect(document.querySelector<HTMLInputElement>('#event-composer-title')?.value).toBe('');
  });

  it('offers exact writable destinations and prevents a stale route from silently saving locally', async () => {
    const accounts = [{
      id: 'acc-work', alias: 'Work', state: 'connected', calendars: [{
        calendar_id: 'team', name: 'Team', enabled: true, available: true, writable: true,
        allowed_conference_solution_types: ['hangoutsMeet'],
      }],
    }];
    mocks.listGoogleAccounts.mockResolvedValue(accounts);
    await controller.loadCalendar();
    await controller.openEventCreate();
    const select = document.querySelector<HTMLSelectElement>('#event-composer-destination')!;
    expect([...select.options].map(option => option.textContent)).toEqual(['Choose a calendar', 'Jin', 'Work · Team']);
    expect(document.querySelector<HTMLButtonElement>('.event-composer__save')?.disabled).toBe(true);
    select.value = '1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const title = document.querySelector<HTMLInputElement>('#event-composer-title')!;
    title.value = 'Review';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    mocks.listGoogleAccounts.mockResolvedValue([]);
    document.querySelector<HTMLButtonElement>('.event-composer__save')!.click();
    await flush();
    await flush();
    expect(mocks.createEvent).not.toHaveBeenCalled();
    expect(mocks.createRoutedEvent).not.toHaveBeenCalled();
    expect(document.querySelector('.event-companion__status')?.textContent).toContain('no longer writable');
  });

  it('submits the selected account/calendar IDs when two accounts share a calendar name', async () => {
    const accounts = ['acc-one', 'acc-two'].map(id => ({
      id, alias: id, state: 'connected', calendars: [{
        calendar_id: 'shared', name: 'Team', enabled: true, available: true, writable: true,
        allowed_conference_solution_types: [],
      }],
    }));
    mocks.listGoogleAccounts.mockResolvedValue(accounts);
    await controller.loadCalendar();
    await controller.openEventCreate();
    const select = document.querySelector<HTMLSelectElement>('#event-composer-destination')!;
    expect([...select.options].map(option => option.textContent)).toEqual([
      'Choose a calendar', 'Jin', 'acc-one · Team', 'acc-two · Team',
    ]);
    select.value = '2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const title = document.querySelector<HTMLInputElement>('#event-composer-title')!;
    title.value = 'Review';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector<HTMLButtonElement>('.event-composer__save')!.click();
    await flush();
    await flush();
    expect(mocks.createRoutedEvent).toHaveBeenCalledWith(expect.objectContaining({
      account_id: 'acc-two', calendar_id: 'shared', title: 'Review',
    }));
    expect(mocks.createEvent).not.toHaveBeenCalled();
  });

  it('opens Composer When fields as the form alternative for drag outcomes (AC-CALX-021)', async () => {
    await controller.openEventCreate();
    expect(document.querySelector('.event-composer')).toBeTruthy();
    expect(document.querySelector('input[type="date"][data-companion-focus="composer-start-date"]')).toBeTruthy();
    expect(document.querySelector('.event-composer__temporal input[type="time"]')).toBeTruthy();
    expect(mocks.createEvent).not.toHaveBeenCalled();
  });

  it('guards a dirty inspector from timeline Enter and empty-time drag replacements', async () => {
    controller.selectDate('2026-08-20');
    await controller.openEventCreate();
    const title = document.querySelector<HTMLInputElement>('#event-composer-title')!;
    title.value = 'Unsaved title';
    title.dispatchEvent(new Event('input', { bubbles: true }));

    const scroller = document.querySelector<HTMLElement>('.calendar-timegrid__scroller')!;
    scroller.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    expect(document.querySelector<HTMLInputElement>('#event-composer-title')?.value).toBe('Unsaved title');
    expect(document.querySelector('.event-companion__discard.hidden')).toBeNull();
    document.querySelector<HTMLButtonElement>('.event-companion__discard button')!.click();
    await flush();

    const day = scroller.querySelector<HTMLElement>('.calendar-timegrid__day[data-date="2026-08-20"]')!;
    const pointer = (type: string, clientY = 120): Event => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        clientY: { value: clientY },
        button: { value: 0 },
      });
      return event;
    };
    day.dispatchEvent(pointer('pointerdown'));
    window.dispatchEvent(pointer('pointermove', 180));
    window.dispatchEvent(pointer('pointerup', 180));
    await flush();
    expect(document.querySelector<HTMLInputElement>('#event-composer-title')?.value).toBe('Unsaved title');
    expect(document.querySelector('.event-companion__discard.hidden')).toBeNull();
    expect(mocks.createEvent).not.toHaveBeenCalled();
  });

  it.each(['day', 'week'] as const)('keeps a %s drag range when the browser dispatches its compatibility click', async mode => {
    if (mode === 'day') controller.selectDate('2026-08-20');
    else (controller as unknown as { setViewMode(value: 'week'): void }).setViewMode('week');
    await flush();
    const day = document.querySelector<HTMLElement>('.calendar-timegrid__day[data-date="2026-08-20"]')!;
    vi.spyOn(day, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 1_296 } as DOMRect);
    const pointer = (type: string, clientY: number): Event => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        clientY: { value: clientY },
        button: { value: 0 },
      });
      return event;
    };

    // The projected 10:00–11:00 range becomes a selected one-hour draft.
    day.dispatchEvent(pointer('pointerdown', 540));
    window.dispatchEvent(pointer('pointermove', 594));
    window.dispatchEvent(pointer('pointerup', 594));
    day.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientY: 594 }));
    await flush();
    await flush();

    const companion = (controller as unknown as {
      companion: { getDraft(): { temporal: { start_time: string; end_time: string } } | null };
    }).companion;
    expect(companion.getDraft()?.temporal).toMatchObject({ start_time: '10:00', end_time: '11:00' });
  });

  it('keeps an ordinary empty-slot click available after a pointer press without movement', async () => {
    controller.selectDate('2026-08-20');
    await flush();
    const day = document.querySelector<HTMLElement>('.calendar-timegrid__day[data-date="2026-08-20"]')!;
    vi.spyOn(day, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 1_296 } as DOMRect);
    const pointer = (type: string): Event => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, { pointerType: { value: 'mouse' }, clientY: { value: 540 }, button: { value: 0 } });
      return event;
    };

    day.dispatchEvent(pointer('pointerdown'));
    window.dispatchEvent(pointer('pointerup'));
    day.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientY: 540 }));
    await flush();
    await flush();

    const companion = (controller as unknown as {
      companion: { getDraft(): { temporal: { start_time: string; end_time: string } } | null };
    }).companion;
    expect(companion.getDraft()?.temporal).toMatchObject({ start_time: '10:00', end_time: '11:00' });
  });

  it('does not let a cancelled drag swallow the next unrelated click', async () => {
    controller.selectDate('2026-08-20');
    await flush();
    const day = document.querySelector<HTMLElement>('.calendar-timegrid__day[data-date="2026-08-20"]')!;
    vi.spyOn(day, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 1_296 } as DOMRect);
    const pointer = (type: string, clientY: number): Event => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, { pointerType: { value: 'mouse' }, clientY: { value: clientY }, button: { value: 0 } });
      return event;
    };

    day.dispatchEvent(pointer('pointerdown', 540));
    window.dispatchEvent(pointer('pointermove', 594));
    window.dispatchEvent(pointer('pointercancel', 594));
    const unrelated = document.createElement('button');
    const click = vi.fn();
    unrelated.addEventListener('click', click);
    document.body.appendChild(unrelated);
    unrelated.click();

    expect(click).toHaveBeenCalledTimes(1);
  });












  it('locale rerender leaves calendar hidden while event detail is open', () => {
    const month = document.querySelector<HTMLElement>('[data-calendar-view-target="monthView"]')!;
    const detail = document.querySelector<HTMLElement>('[data-events-target="detailPanel"]')!;
    month.classList.add('hidden');
    detail.classList.remove('hidden');
    localStorage.setItem('jin:event-locale', 'pt-BR');

    controller.localeChanged();

    expect(month.classList.contains('hidden')).toBe(true);
    expect(detail.classList.contains('hidden')).toBe(false);
    expect(document.querySelector('section')?.getAttribute('aria-label')).toBe('Calendário');
    expect(document.querySelector<HTMLButtonElement>('.calendar-global-add')?.textContent).toContain('Adicionar evento');
    expect(document.querySelector<HTMLButtonElement>('.calendar-global-add')?.getAttribute('aria-label')).toBe('Adicionar evento');
  });

  it('localizes month grid event counts and event actions', () => {
    localStorage.setItem('jin:event-locale', 'pt-BR');
    controller.localeChanged();

    expect(document.querySelector<HTMLButtonElement>('[data-date="2026-08-20"]')?.getAttribute('aria-label')).toBe('20 (1 evento)');
    expect(document.querySelector<HTMLButtonElement>('.calendar-event-chip')?.getAttribute('aria-label')).toBe('Ver Overnight workshop, 23:30, Origem: Jin');
  });

  it('keeps month dates on the existing Day-view activation path', () => {
    const date = document.querySelector<HTMLButtonElement>('[data-date="2026-08-20"]')!;
    date.click();

    expect(localStorage.getItem('jin:calendar-view')).toBe('day');
    expect(document.querySelector('[data-calendar-view-target="monthView"]')?.classList.contains('hidden')).toBe(true);
    expect(document.querySelector('[data-calendar-view-target="dayView"]')?.classList.contains('hidden')).toBe(false);
  });

  it('keeps the same title and action group in Month, Week and Day', () => {
    const setMode = (controller as unknown as { setViewMode(mode: 'month' | 'week' | 'day'): void }).setViewMode.bind(controller);
    for (const mode of ['month', 'week', 'day'] as const) {
      setMode(mode);
      const panel = document.querySelector(`[data-calendar-view-target="${mode === 'day' ? 'dayView' : 'monthView'}"]`)!;
      const header = panel.querySelector('.calendar-month-controls')!;
      const identity = header.querySelector('.calendar-month-leading')!;
      const actions = header.querySelector('.calendar-header-actions')!;
      expect(identity.querySelector('.calendar-month-label')?.nextElementSibling)
        .toBe(identity.querySelector('.calendar-context-trigger-host'));
      expect(actions.querySelector('.calendar-view-switch')).toBeTruthy();
      expect(actions.querySelector('.calendar-month-nav')).toBeTruthy();
      expect(actions.querySelector('.calendar-global-add')).toBeTruthy();
      expect(header.querySelector('.calendar-header-meta .calendar-timezones')).toBeTruthy();
    }
  });

  it('keeps a localized Day date with its persistent picker and sidebar context', () => {
    localStorage.setItem('jin:event-locale', 'pt-BR');
    controller.localeChanged();
    controller.selectDate('2026-11-22');

    const header = document.querySelector('[data-calendar-view-target="dayView"] .calendar-month-header')!;
    expect(header.querySelector('.calendar-workspace-title')).toBeNull();
    expect(header.querySelector<HTMLElement>('.calendar-context-trigger-host')?.dataset.sidebarContextAnchor).toBe('events');
    expect(header.querySelector('.calendar-month-label')?.nextElementSibling)
      .toBe(header.querySelector('.calendar-context-trigger-host'));
    expect(header.querySelector('.calendar-view-controls .calendar-view-switch')).not.toBeNull();
    expect(header.querySelector('.calendar-back-btn')).toBeNull();
    const title = header.querySelector('.calendar-month-label');
    expect(title?.querySelector('.calendar-day-title')?.textContent).toBe(new Date('2026-11-22T12:00:00').toLocaleDateString('pt-BR', {
      weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
    }));
    expect(title?.getAttribute('aria-label')).toBe('domingo, 22 de novembro de 2026');
    expect(title?.getAttribute('title')).toBe('domingo, 22 de novembro de 2026');
    const actions = header.querySelector('.calendar-header-actions');
    expect(actions?.querySelector('.calendar-view-switch')).toBeTruthy();
    expect(actions?.querySelector('.calendar-month-nav')).toBeTruthy();
  });

  it('keeps month event chips on the companion preview path', async () => {
    const chip = document.querySelector<HTMLButtonElement>('.calendar-event-chip')!;
    chip.click();
    await flush();
    await flush();

    expect(chip.dataset.eventId).toBe('event-1');
    expect(mocks.getEventDetailById).toHaveBeenCalledWith('event-1');
    expect(document.querySelector('.event-preview, .event-companion')).toBeTruthy();
    expect(document.querySelector('[data-calendar-view-target="monthView"]')?.classList.contains('hidden')).toBe(false);
  });

  it('hides one event locally and restores it from the Calendar sidebar', async () => {
    const event = makeEvent({ title: 'Team appointment' });
    mocks.listEvents.mockResolvedValue([event]);
    mockProjectionFromListEvents();
    await controller.loadCalendar();

    document.querySelector<HTMLButtonElement>('.calendar-event-chip')!.click();
    await flush();
    await flush();
    document.querySelector<HTMLButtonElement>('.event-preview__hide-event')!.click();
    await flush();

    expect(JSON.parse(localStorage.getItem('jin:event-visibility:v1') ?? '{}')).toEqual({
      'event-1': { title: 'Team appointment', calendar_key: 'jin' },
    });
    expect(document.querySelector('.calendar-event-chip')).toBeNull();
    const show = document.querySelector<HTMLButtonElement>('.calendar-hidden-events__show')!;
    expect(show.getAttribute('aria-label')).toBe('Show event: Team appointment');
    show.click();
    await flush();

    expect(localStorage.getItem('jin:event-visibility:v1')).toBe('{}');
    expect(document.querySelector<HTMLButtonElement>('.calendar-event-chip')?.dataset.eventId).toBe('event-1');
  });

  it('hides a source calendar from the preview without changing its connection', async () => {
    const event = makeEvent({
      source: 'google',
      authority: 'google',
      sync_context: {
        provider: 'google', account_id: 'work', account_alias: 'Work',
        calendar_id: 'hr', calendar_name: 'HR - Vacation and Sick',
      },
    });
    mocks.listEvents.mockResolvedValue([event]);
    mockProjectionFromListEvents();
    await controller.loadCalendar();

    document.querySelector<HTMLButtonElement>('.calendar-event-chip')!.click();
    await flush();
    await flush();
    const hide = document.querySelector<HTMLButtonElement>('.event-preview__hide-calendar')!;
    expect(hide.textContent).toBe('Hide all events from HR - Vacation and Sick in Jin');
    hide.click();
    await flush();

    expect(JSON.parse(localStorage.getItem('jin:calendar-visibility:v1') ?? '{}')).toEqual({
      [googleCalendarKey('work', 'hr')]: false,
    });
    expect(document.querySelector('.calendar-event-chip')).toBeNull();
    expect(document.querySelector('.calendar-hidden-events__row')).toBeNull();
  });

  it('honors a visibility change made while Calendar remains connected', async () => {
    localStorage.setItem('jin:event-visibility:v1', JSON.stringify({
      'event-1': { title: 'Overnight workshop', calendar_key: 'jin' },
    }));
    window.dispatchEvent(new CustomEvent('jin:schedule-visibility-changed'));
    await flush();

    expect(document.querySelector('.calendar-event-chip')).toBeNull();
    expect(document.querySelector('.calendar-hidden-events__title')?.textContent).toBe('Overnight workshop');
  });

  it('renders Google working locations as a quiet, named status in month, day, and preview', async () => {
    mocks.listEvents.mockResolvedValue([
      makeEvent({
        id: 'working-location-all-day', title: 'Home', source: 'google', authority: 'google',
        event_type: 'workingLocation', is_all_day: true, floating: false,
        start: '2026-08-20', end: '2026-08-21',
      }),
      makeEvent({
        id: 'working-location-timed', title: 'Home', source: 'google', authority: 'google',
        event_type: 'workingLocation', start: '2026-08-20T14:00:00', end: '2026-08-20T15:00:00',
      }),
      makeEvent({
        id: 'ordinary-home', title: 'Home', source: 'google', authority: 'google',
        event_type: null, start: '2026-08-20T16:00:00', end: '2026-08-20T17:00:00',
      }),
    ]);
    mockProjectionFromListEvents();
    await controller.loadCalendar();
    await flush();

    const monthLocation = document.querySelector<HTMLButtonElement>('[data-event-id="working-location-all-day"]')!;
    const ordinaryHome = document.querySelector<HTMLButtonElement>('[data-event-id="ordinary-home"]')!;
    expect(monthLocation.classList.contains('calendar-event-chip--working-location')).toBe(true);
    expect(monthLocation.textContent).toContain('Home');
    expect(monthLocation.querySelector('i[data-lucide="map-pin"]')).toBeTruthy();
    expect(monthLocation.getAttribute('aria-label')).toContain('Working location, Home');
    expect(ordinaryHome.classList.contains('calendar-event-chip--working-location')).toBe(false);

    controller.selectDate('2026-08-20');
    const dayView = document.querySelector<HTMLElement>('[data-calendar-view-target="dayView"]')!;
    const allDayLocation = dayView.querySelector<HTMLButtonElement>('[data-event-id="working-location-all-day"]')!;
    const timedLocation = dayView.querySelector<HTMLButtonElement>('[data-event-id="working-location-timed"]')!;
    expect(allDayLocation.classList.contains('calendar-timegrid__all-day-event--working-location')).toBe(true);
    expect(timedLocation.classList.contains('calendar-timegrid__event--working-location')).toBe(true);
    expect(allDayLocation.querySelector('i[data-lucide="map-pin"]')).toBeTruthy();
    expect(timedLocation.querySelector('i[data-lucide="map-pin"]')).toBeTruthy();
    expect(timedLocation.getAttribute('aria-label')).toContain('Working location');

    const agendaLocation = dayView.querySelector<HTMLButtonElement>('[data-event-id="working-location-timed"].calendar-timegrid__agenda-item')!;
    const agendaOrdinaryHome = dayView.querySelector<HTMLButtonElement>('[data-event-id="ordinary-home"].calendar-timegrid__agenda-item')!;
    expect(agendaLocation.classList.contains('calendar-timegrid__agenda-item--working-location')).toBe(true);
    expect(agendaLocation.querySelector('i[data-lucide="map-pin"]')).toBeTruthy();
    expect(agendaLocation.querySelector('.calendar-timegrid__agenda-kind')?.textContent).toBe('Working location');
    expect(agendaLocation.getAttribute('aria-label')).toContain('Working location, Home');
    expect(agendaOrdinaryHome.classList.contains('calendar-timegrid__agenda-item--working-location')).toBe(false);
    expect(agendaOrdinaryHome.textContent).toContain('Home');
    expect(agendaOrdinaryHome.textContent).not.toContain('Working location');
    expect(agendaOrdinaryHome.closest('[role="listitem"]')?.classList.contains('calendar-timegrid__agenda-row')).toBe(true);
    expect(agendaOrdinaryHome.closest('.calendar-timegrid__agenda-group')?.querySelector('.calendar-timegrid__agenda-date')).toBeTruthy();
    expect(agendaOrdinaryHome.querySelector('.calendar-timegrid__agenda-marker')).toBeTruthy();
    expect(agendaOrdinaryHome.querySelector('.calendar-timegrid__agenda-identity')?.textContent).toContain('Google');

    allDayLocation.click();
    await flush();
    await flush();
    expect(document.querySelector('.event-preview__kind--working-location')?.textContent).toBe('Working location');
    expect(document.querySelector('.event-preview__title')?.textContent).toBe('Home');

    localStorage.setItem('jin:event-locale', 'pt-BR');
    controller.localeChanged();
    expect(dayView.querySelector<HTMLButtonElement>('[data-event-id="working-location-all-day"]')?.getAttribute('aria-label'))
      .toContain('Local de trabalho');
  });

  it('keeps a working location identifiable after Month overflow opens its Day detail', async () => {
    mocks.listEvents.mockResolvedValue([
      makeEvent({ id: 'first', title: 'First', start: '2026-08-20T09:00:00', end: '2026-08-20T10:00:00' }),
      makeEvent({ id: 'second', title: 'Second', start: '2026-08-20T10:00:00', end: '2026-08-20T11:00:00' }),
      makeEvent({ id: 'third', title: 'Third', start: '2026-08-20T11:00:00', end: '2026-08-20T12:00:00' }),
      makeEvent({
        id: 'overflow-working-location', title: 'Home', source: 'google', authority: 'google',
        event_type: 'workingLocation', start: '2026-08-20T13:00:00', end: '2026-08-20T14:00:00',
      }),
    ]);
    mockProjectionFromListEvents();
    await controller.loadCalendar();
    await flush();

    const more = document.querySelector<HTMLButtonElement>('[data-date="2026-08-20"]')!
      .closest('.calendar-day-cell')!.querySelector<HTMLButtonElement>('.calendar-event-more')!;
    more.click();

    const location = document.querySelector<HTMLElement>('[data-calendar-view-target="dayView"]')!
      .querySelector<HTMLButtonElement>('[data-event-id="overflow-working-location"]')!;
    expect(location.classList.contains('calendar-timegrid__event--working-location')).toBe(true);
    expect(location.querySelector('i[data-lucide="map-pin"]')).toBeTruthy();
    expect(location.getAttribute('aria-label')).toContain('Working location');
  });

  it('lets Enter activate a focused all-day working location instead of opening the empty-slot composer', async () => {
    mocks.listEvents.mockResolvedValue([makeEvent({
      id: 'keyboard-working-location', title: 'Home', source: 'google', authority: 'google',
      event_type: 'workingLocation', is_all_day: true, floating: false,
      start: '2026-08-20', end: '2026-08-21',
    })]);
    mockProjectionFromListEvents();
    await controller.loadCalendar();
    controller.selectDate('2026-08-20');

    const location = document.querySelector<HTMLElement>('[data-calendar-view-target="dayView"]')!
      .querySelector<HTMLButtonElement>('[data-event-id="keyboard-working-location"]')!;
    location.focus();
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    location.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);

    // jsdom does not synthesize a button click for Enter, so mirror the browser's
    // native activation after confirming the timeline shortcut yielded to it.
    location.click();
    await flush();
    await flush();
    expect(document.querySelector('.event-preview__kind--working-location')).toBeTruthy();
    expect(document.querySelector('#event-composer-title')).toBeNull();
  });

  it('keeps every month event control mounted while showing a truthful overflow', async () => {
    mocks.listEvents.mockResolvedValue([
      makeEvent({ id: 'event-1', title: 'First', start: '2026-08-20T09:00:00', end: '2026-08-20T10:00:00' }),
      makeEvent({ id: 'event-2', title: 'Second', start: '2026-08-20T10:00:00', end: '2026-08-20T11:00:00' }),
      makeEvent({ id: 'event-3', title: 'Third', start: '2026-08-20T11:00:00', end: '2026-08-20T12:00:00' }),
      makeEvent({ id: 'event-4', title: 'Fourth', start: '2026-08-20T12:00:00', end: '2026-08-20T13:00:00' }),
    ]);
    mockProjectionFromListEvents();
    await controller.loadCalendar();
    await flush();
    const cell = document.querySelector<HTMLButtonElement>('[data-date="2026-08-20"]')!.closest('.calendar-day-cell')!;
    const chips = [...cell.querySelectorAll<HTMLButtonElement>('.calendar-event-chip')];

    expect(chips.map(chip => chip.dataset.eventId)).toEqual(['event-1', 'event-2', 'event-3', 'event-4']);
    expect(chips.filter(chip => !chip.hidden).map(chip => chip.dataset.eventId)).toEqual(['event-1', 'event-2', 'event-3']);
    expect(chips.every(chip => chip.getAttribute('aria-label')?.startsWith('View '))).toBe(true);
    expect(cell.querySelector('.calendar-event-more')?.textContent).toBe('+1');
  });

  it('reconciles ten measured events through shrink and expansion without replacing focused controls', async () => {
    mocks.listEvents.mockResolvedValue(Array.from({ length: 10 }, (_, index) => makeEvent({
      id: `dense-${index}`,
      title: `Event ${index}`,
      start: `2026-08-20T${String(index + 8).padStart(2, '0')}:00:00`,
      end: `2026-08-20T${String(index + 9).padStart(2, '0')}:00:00`,
    })));
    mockProjectionFromListEvents();
    await controller.loadCalendar();
    const grid = document.querySelector<HTMLElement>('.calendar-day-grid')!;
    const scroller = document.querySelector<HTMLElement>('.calendar-month-grid-scroller')!;
    const cell = document.querySelector<HTMLButtonElement>('[data-date="2026-08-20"]')!.closest<HTMLElement>('.calendar-day-cell')!;
    const chips = [...cell.querySelectorAll<HTMLButtonElement>('.calendar-event-chip')];
    const date = cell.querySelector<HTMLElement>('.calendar-day-button')!;
    const more = cell.querySelector<HTMLElement>('.calendar-event-more')!;
    let rowHeight = 112;
    vi.spyOn(cell, 'getBoundingClientRect').mockImplementation(() => ({ height: rowHeight } as DOMRect));
    vi.spyOn(date, 'getBoundingClientRect').mockReturnValue({ height: 27 } as DOMRect);
    for (const chip of chips) vi.spyOn(chip, 'getBoundingClientRect').mockReturnValue({ height: 20 } as DOMRect);
    vi.spyOn(more, 'getBoundingClientRect').mockReturnValue({ height: 28 } as DOMRect);
    const measurement = controller as unknown as {
      stopMonthGridMeasurement(): void;
      measureMonthGrid(grid: HTMLElement, scroller: HTMLElement): void;
    };
    measurement.stopMonthGridMeasurement();
    chips[1].focus();
    measurement.measureMonthGrid(grid, scroller);
    expect(chips.filter(chip => !chip.hidden)).toHaveLength(2);
    expect(more.textContent).toBe('+8');
    expect(document.activeElement).toBe(chips[1]);

    rowHeight = 80;
    measurement.stopMonthGridMeasurement();
    measurement.measureMonthGrid(grid, scroller);
    expect(chips.filter(chip => !chip.hidden)).toHaveLength(1);
    expect(more.textContent).toBe('+9');
    expect(document.activeElement).toBe(more);
    rowHeight = 300;
    measurement.stopMonthGridMeasurement();
    measurement.measureMonthGrid(grid, scroller);
    expect(chips.filter(chip => !chip.hidden)).toHaveLength(10);
    expect(more.hidden).toBe(true);
    expect(document.activeElement).toBe(date);

    rowHeight = 80;
    measurement.stopMonthGridMeasurement();
    measurement.measureMonthGrid(grid, scroller);
    more.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    window.dispatchEvent(new Event('pointerup', { bubbles: true }));
    more.click();
    expect(localStorage.getItem('jin:calendar-view')).toBe('day');
    expect(document.querySelectorAll('.calendar-timegrid__event').length).toBeGreaterThanOrEqual(10);
  });

  it('keeps Week active for Today and week navigation', () => {
    document.querySelectorAll<HTMLButtonElement>('.calendar-view-switch__button')
      .forEach(button => { if (button.textContent === 'Week') button.click(); });
    controller.goToToday();

    expect(localStorage.getItem('jin:calendar-view')).toBe('week');
    expect(document.querySelector<HTMLButtonElement>('.calendar-view-switch__button[aria-pressed="true"]')?.textContent).toBe('Week');
    const before = document.querySelector<HTMLButtonElement>('.calendar-timegrid__date')?.textContent;
    controller.navigateNextMonth();
    const after = document.querySelector<HTMLButtonElement>('.calendar-timegrid__date')?.textContent;
    expect(after).not.toBe(before);
    expect(localStorage.getItem('jin:calendar-view')).toBe('week');
    expect(document.querySelector('.calendar-timegrid--week')).not.toBeNull();
  });

  it('hydrates dynamic icons after switching from Month to Week', () => {
    document.querySelectorAll<HTMLButtonElement>('.calendar-view-switch__button')
      .forEach(button => { if (button.textContent === 'Week') button.click(); });

    expect(initIcons).toHaveBeenCalledTimes(1);
  });

  it('hydrates dynamic icons after navigating within Week', () => {
    document.querySelectorAll<HTMLButtonElement>('.calendar-view-switch__button')
      .forEach(button => { if (button.textContent === 'Week') button.click(); });
    vi.mocked(initIcons).mockClear();

    controller.navigateNextMonth();

    expect(initIcons).toHaveBeenCalledTimes(1);
  });

  it('hydrates dynamic icons after switching from Week to Month', () => {
    document.querySelectorAll<HTMLButtonElement>('.calendar-view-switch__button')
      .forEach(button => { if (button.textContent === 'Week') button.click(); });
    vi.mocked(initIcons).mockClear();

    document.querySelectorAll<HTMLButtonElement>('.calendar-view-switch__button')
      .forEach(button => { if (button.textContent === 'Month') button.click(); });

    expect(initIcons).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['cancelled', { status: 'cancelled' }],
    ['external source', { source: 'google' }],
    ['external authority', { authority: 'google' }],
    ['recurrence', { recurrence: ['RRULE:FREQ=DAILY'] }],
    ['recurring_event_id', { recurring_event_id: 'master-1' }],
    ['original_start', { original_start: '2026-08-20T23:30:00' }],
    ['master_id', { master_id: 'master-1' }],
    ['recurrence_unexpanded', { recurrence_unexpanded: true }],
  ] satisfies Array<[string, Partial<EventDto>]>)('hides mutation controls for %s events',
    async (_condition, overrides) => {
      mocks.listEvents.mockResolvedValue([makeEvent(overrides)]);
      await controller.loadCalendar();
      controller.selectDate('2026-08-20');
      expect(document.querySelector('[aria-label^="Edit "]')).toBeNull();
      expect(document.querySelector('[aria-label^="Delete "]')).toBeNull();
    });

  it('renders Day as one chronological column and Week as seven columns on the same rail', () => {
    controller.selectDate('2026-08-20');
    expect(document.querySelector('.calendar-timegrid--day')).not.toBeNull();
    expect(document.querySelectorAll('.calendar-timegrid--day .calendar-timegrid__day')).toHaveLength(1);
    expect(document.querySelectorAll('.calendar-timegrid--day .calendar-timegrid__gutter')).toHaveLength(1);
    expect(document.querySelector('.calendar-timegrid--day .calendar-timegrid__night-toggle')).toBeNull();
    expect(document.querySelector('.calendar-timegrid--day .calendar-back-btn')).toBeNull();
    expect(document.querySelector('.calendar-events-list')).toBeNull();

    document.querySelectorAll<HTMLButtonElement>('.calendar-view-switch__button')
      .forEach(button => { if (button.textContent === 'Week') button.click(); });
    expect(document.querySelectorAll('.calendar-timegrid--week .calendar-timegrid__day')).toHaveLength(7);
    expect(document.querySelectorAll('.calendar-timegrid--week .calendar-timegrid__gutter')).toHaveLength(1);
    expect(document.querySelectorAll('.calendar-timegrid--week .calendar-timegrid__night-toggle')).toHaveLength(2);
  });

  it('keeps chronological controls focusable and routes activation to companion preview', async () => {
    mocks.listEvents.mockResolvedValue([
      makeEvent({ id: 'later', start: '2026-08-20T10:00:00', end: '2026-08-20T11:00:00' }),
      makeEvent({ id: 'earlier', start: '2026-08-20T09:00:00', end: '2026-08-20T10:30:00' }),
    ]);
    mockProjectionFromListEvents();
    await controller.loadCalendar();
    controller.selectDate('2026-08-20');
    await flush();
    const controls = [...document.querySelectorAll<HTMLButtonElement>('.calendar-timegrid__event')];
    expect(controls.map(control => control.dataset.eventId)).toEqual(['earlier', 'later']);
    expect(controls.every(control => control.tabIndex === 0)).toBe(true);
    controls[0].click();
    await flush();
    await flush();
    expect(mocks.getEventDetailById).toHaveBeenCalledWith('earlier');
    expect(document.querySelector('.event-preview, .event-companion')).toBeTruthy();
  });

  it.each([false, true])('uses the assigned Google calendar in all periods for Jin-origin events (all-day=%s)', async (allDay) => {
    saveCalendarColor('jin', 'purple');
    saveCalendarColor(googleCalendarKey('personal', 'primary'), 'success');
    const event = makeEvent({
      source: 'jin', authority: 'jin', is_all_day: allDay,
      start: allDay ? '2026-08-20' : '2026-08-20T14:00:00',
      end: allDay ? '2026-08-21' : '2026-08-20T15:00:00',
      sync_context: { provider: 'google', account_id: 'personal', account_alias: 'Pessoal',
        calendar_id: 'primary', calendar_name: 'Agenda Pessoal', access_role: 'owner', writable: true, state: 'synced' },
    });
    mocks.listEvents.mockResolvedValue([event]);
    await controller.loadCalendar();
    const check = (selector: string) => {
      const tile = document.querySelector<HTMLElement>(selector)!;
      expect(tile.dataset.calendarColor).toBe('success');
      expect(tile.dataset.source).toBe('google');
      expect(tile.getAttribute('aria-label')).toContain('Agenda Pessoal');
      expect(tile.getAttribute('aria-label')).toContain('Pessoal');
      return tile;
    };
    check('.calendar-event-chip');
    controller.selectDate('2026-08-20');
    expect(check('.calendar-timegrid [data-event-id="event-1"]').textContent).toContain('Pessoal · Agenda Pessoal');
    document.querySelectorAll<HTMLButtonElement>('.calendar-view-switch__button')
      .forEach(button => { if (button.textContent === 'Week') button.click(); });
    expect(check('.calendar-timegrid--week [data-event-id="event-1"]').textContent).toContain('Pessoal · Agenda Pessoal');
  });

  it('renders exact source and Time block meaning beyond color in visible and accessible text', async () => {
    mocks.listEvents.mockResolvedValue([
      makeEvent({ id: 'jin', title: 'Jin event', start: '2026-08-20T09:00:00', end: '2026-08-20T10:00:00' }),
      makeEvent({ id: 'google', title: 'Google event', source: 'google', authority: 'google', start: '2026-08-20T10:00:00', end: '2026-08-20T11:00:00' }),
      makeEvent({ id: 'block', title: 'Block', derived_from: 'missing-task', start: '2026-08-20T11:00:00', end: '2026-08-20T12:00:00' }),
    ]);
    await controller.loadCalendar();
    controller.selectDate('2026-08-20');
    const jin = document.querySelector<HTMLButtonElement>('.calendar-timegrid [data-event-id="jin"]')!;
    const google = document.querySelector<HTMLButtonElement>('.calendar-timegrid [data-event-id="google"]')!;
    const block = document.querySelector<HTMLButtonElement>('.calendar-timegrid [data-event-id="block"]')!;
    expect(jin.textContent).toContain('Jin');
    expect(jin.getAttribute('aria-label')).toContain('Source: Jin');
    expect(google.textContent).toContain('Google');
    expect(google.getAttribute('aria-label')).toContain('Source: Google');
    expect(block.textContent).toContain('Time block');
    expect(block.getAttribute('aria-label')).toContain('Time block');
    expect(document.querySelector('.calendar-timegrid__source-glyph')).toBeNull();
  });

  it('keeps a long month-event title inside one of seven equal-width columns', async () => {
    const title = 'A deliberately very long calendar title that must never widen its day column';
    mocks.listEvents.mockResolvedValue([makeEvent({ title })]);
    await controller.loadCalendar();
    const chip = document.querySelector<HTMLButtonElement>('.calendar-event-chip')!;
    expect(chip.querySelector('.calendar-event-chip__title')?.textContent).toBe(title);
    expect(chip.closest('.calendar-week-row')?.children).toHaveLength(7);
    expect(chip.dataset.calendarColor).toBe('accent');
  });

  it('opens scheduling review for a day task when multiple writable calendars exist', async () => {
    app.stop();
    document.body.innerHTML = fixture();
    mocks.listGoogleAccounts.mockResolvedValue([{
      id: 'account', state: 'connected', alias: 'Work', calendars: [
        { calendar_id: 'one', name: 'One', enabled: true, available: true, writable: true },
        { calendar_id: 'two', name: 'Two', enabled: true, available: true, writable: true },
      ],
    }]);
    mocks.listTasks.mockResolvedValue([{ id: 'task-multi', title: 'Review', due: '2026-08-20', body: '', status: 'todo' }]);
    app = Application.start();
    app.register('calendar', CalendarController);
    app.register('calendar-view', CalendarViewController);
    await flush();
    const host = document.querySelector('[data-controller="calendar-view"]')!;
    const fresh = app.getControllerForElementAndIdentifier(host, 'calendar-view') as CalendarViewController;
    await fresh.loadCalendar();
    fresh.selectDate('2026-08-20');
    const opening = vi.fn();
    host.addEventListener('jin:open-promote', opening);
    const button = host.querySelector<HTMLButtonElement>('.calendar-task-btn')!;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-label')).toBe('Schedule time');
    button.click();
    expect(opening).toHaveBeenCalled();
    expect((opening.mock.calls[0][0] as CustomEvent).detail.taskId).toBe('task-multi');
    expect(mocks.promoteTask).not.toHaveBeenCalled();
  });

  it('keeps due Tasks after and outside the chronological Event grid', async () => {
    mocks.listTasks.mockResolvedValue([{ id: 'task-1', title: 'Due task', due: '2026-08-20', body: '', status: 'todo' }]);
    await controller.loadCalendar();
    controller.selectDate('2026-08-20');
    const timeline = document.querySelector('.calendar-timegrid')!;
    const task = document.querySelector('.calendar-task-item')!;
    expect(timeline.querySelector('.calendar-timegrid__surface')?.contains(task)).toBe(false);
    expect(task.closest('.calendar-timegrid__scroller')).toBe(timeline.querySelector('.calendar-timegrid__scroller'));
  });

  it('preserves internal vertical/horizontal scroll and Event focus across detail Back', async () => {
    document.querySelectorAll<HTMLButtonElement>('.calendar-view-switch__button')
      .forEach(button => { if (button.textContent === 'Week') button.click(); });
    const scroller = document.querySelector<HTMLElement>('.calendar-timegrid__scroller')!;
    const event = document.querySelector<HTMLButtonElement>('.calendar-timegrid__event')!;
    scroller.scrollTop = 321;
    scroller.scrollLeft = 87;
    event.focus();
    event.click();
    expect((controller as unknown as { timelineScroll: { top: number; left: number } }).timelineScroll)
      .toMatchObject({ top: 321, left: 87 });
    controller.restoreActiveView(new CustomEvent('return', { detail: { focusEventId: event.dataset.eventId } }));
    expect((controller as unknown as { timelineScroll: { top: number; left: number } }).timelineScroll)
      .toMatchObject({ top: 321, left: 87 });
    await vi.advanceTimersByTimeAsync(20);
    const restored = document.querySelector<HTMLElement>('.calendar-timegrid__scroller')!;
    expect([restored.scrollTop, restored.scrollLeft]).toEqual([321, 87]);
    expect(document.activeElement?.getAttribute('data-event-id')).toBe(event.dataset.eventId);
  });

  it('keeps Week nighttime choices across rerender and resets them on identity change', async () => {
    mocks.listEvents.mockResolvedValue([]);
    await controller.loadCalendar();
    document.querySelectorAll<HTMLButtonElement>('.calendar-view-switch__button')
      .forEach(button => { if (button.textContent === 'Week') button.click(); });
    const early = document.querySelector<HTMLButtonElement>('.calendar-timegrid__night-toggle[data-band="early"]')!;
    expect(early.getAttribute('aria-expanded')).toBe('false');
    early.click();
    expect(early.getAttribute('aria-expanded')).toBe('true');
    controller.localeChanged();
    expect(document.querySelector('.calendar-timegrid__night-toggle[data-band="early"]')?.getAttribute('aria-expanded')).toBe('true');
    controller.restoreActiveView();
    expect(document.querySelector('.calendar-timegrid__night-toggle[data-band="early"]')?.getAttribute('aria-expanded')).toBe('true');
    (controller as unknown as { selectedDate: string }).selectedDate = '2026-08-24';
    controller.restoreActiveView();
    await flush();
    await flush();
    expect(document.querySelector('.calendar-timegrid__night-toggle[data-band="early"]')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('auto-expands occupied nighttime with an accurate summary and shared Week state', async () => {
    mocks.listEvents.mockResolvedValue([
      makeEvent({ id: 'early', start: '2026-08-17T02:00:00', end: '2026-08-17T03:00:00' }),
      makeEvent({ id: 'late', start: '2026-08-20T22:30:00', end: '2026-08-20T23:30:00' }),
    ]);
    await controller.loadCalendar();
    document.querySelectorAll<HTMLButtonElement>('.calendar-view-switch__button')
      .forEach(button => { if (button.textContent === 'Week') button.click(); });
    const early = document.querySelector<HTMLButtonElement>('.calendar-timegrid__night-toggle[data-band="early"]')!;
    const late = document.querySelector<HTMLButtonElement>('.calendar-timegrid__night-toggle[data-band="late"]')!;
    expect([early.getAttribute('aria-expanded'), late.getAttribute('aria-expanded')]).toEqual(['true', 'true']);
    expect(early.getAttribute('aria-label')).toContain('1 event');
    expect(early.getAttribute('aria-label')).toContain('2:00 AM');
    expect(early.getAttribute('aria-label')).toContain(early.title);
    expect(early.textContent).toBe('Hide');
    early.click();
    expect(early.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-event-id="early"]')).not.toBeNull();
    expect(document.querySelectorAll('.calendar-timegrid__day')).toHaveLength(7);
  });

  it('updates one today marker in place and keeps one timer without rebuilding or moving focus', async () => {
    controller.selectDate('2026-08-20');
    await flush();
    await flush();
    const scroller = document.querySelector<HTMLElement>('.calendar-timegrid__scroller')!;
    const event = document.querySelector<HTMLButtonElement>('.calendar-timegrid__event')!;
    const beforeMarker = document.querySelector<HTMLElement>('.calendar-timegrid__now')!;
    const beforePosition = beforeMarker.style.getPropertyValue('--calendar-now');
    await vi.advanceTimersByTimeAsync(20);
    scroller.scrollTop = 222;
    event.focus();
    expect(document.querySelectorAll('.calendar-timegrid__now')).toHaveLength(1);
    const timerBefore = (controller as unknown as { nowTimer: ReturnType<typeof setTimeout> | null }).nowTimer;
    expect(timerBefore).not.toBeNull();
    (controller as unknown as { scheduleNowRefresh: () => void }).scheduleNowRefresh();
    expect((controller as unknown as { nowTimer: ReturnType<typeof setTimeout> | null }).nowTimer).toBe(timerBefore);
    await vi.advanceTimersByTimeAsync(60_000);
    const afterEvent = document.querySelector<HTMLButtonElement>('.calendar-timegrid__event')!;
    const afterMarker = document.querySelector<HTMLElement>('.calendar-timegrid__now')!;
    expect(afterEvent).toBe(event);
    expect(afterMarker).toBe(beforeMarker);
    expect(afterMarker.style.getPropertyValue('--calendar-now')).not.toBe(beforePosition);
    expect(scroller.scrollTop).toBe(222);
    expect(document.activeElement).toBe(event);
    controller.localeChanged();
    expect((controller as unknown as { nowTimer: ReturnType<typeof setTimeout> | null }).nowTimer).not.toBeNull();
    controller.disconnect();
    expect((controller as unknown as { nowTimer: ReturnType<typeof setTimeout> | null }).nowTimer).toBeNull();
  });

  it('defers initial scroll until a hidden route activates and never overrides later user scroll', async () => {
    const positions = new WeakMap<HTMLElement, number>();
    const scrollTopDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop');
    const clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const scrollHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get() { return positions.get(this) ?? 0; },
      set(value: number) { positions.set(this, this.isConnected ? value : 0); },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() { return this.closest('.hidden') ? 0 : 400; },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() { return this.closest('.hidden') ? 0 : 1200; },
    });
    try {
      mocks.listEvents.mockResolvedValue([
        makeEvent({ start: '2026-08-20T02:00:00', end: '2026-08-20T03:00:00' }),
      ]);
      await controller.loadCalendar();
      const route = document.querySelector<HTMLElement>('[data-controller="calendar-view"]')!;
      route.classList.add('hidden');
      controller.selectDate('2026-08-20');
      await vi.advanceTimersByTimeAsync(20);
      expect(document.querySelector<HTMLElement>('.calendar-timegrid__scroller')?.scrollTop).toBe(0);
      expect((controller as unknown as { timelineScroll: { initialized: boolean } }).timelineScroll.initialized).toBe(false);

      route.classList.remove('hidden');
      controller.activateSection();
      await vi.advanceTimersByTimeAsync(20);
      expect(document.querySelector<HTMLElement>('.calendar-timegrid__scroller')?.scrollTop).toBeCloseTo(54);

      controller.selectDate('2026-08-24');
      await vi.advanceTimersByTimeAsync(20);
      expect(document.querySelector<HTMLElement>('.calendar-timegrid__scroller')?.scrollTop).toBeCloseTo(432);

      route.classList.add('hidden');
      controller.selectDate('2026-08-25');
      route.classList.remove('hidden');
      const manuallyScrolled = document.querySelector<HTMLElement>('.calendar-timegrid__scroller')!;
      manuallyScrolled.scrollTop = 211;
      manuallyScrolled.dispatchEvent(new Event('scroll'));
      controller.activateSection();
      await vi.advanceTimersByTimeAsync(20);
      expect(manuallyScrolled.scrollTop).toBe(211);
    } finally {
      if (scrollTopDescriptor) Object.defineProperty(HTMLElement.prototype, 'scrollTop', scrollTopDescriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTop');
      if (clientHeightDescriptor) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDescriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
      if (scrollHeightDescriptor) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDescriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
    }
  });

  it('uses locale-native hour cycles and localized timeline accessibility copy', () => {
    localStorage.setItem('jin:event-locale', 'pt-BR');
    controller.localeChanged();
    controller.selectDate('2026-08-20');
    expect(document.querySelector('.calendar-timegrid')?.getAttribute('aria-label')).toBe('Linha do tempo do dia');
    expect(document.querySelector<HTMLElement>('.calendar-timegrid__hour-label[data-minute="0"]')?.textContent).toBe('00');
    expect(document.querySelector('.calendar-timegrid__all-day-label')?.textContent).toBe('Dia inteiro');
  });

  it('consumes calendarRangeProjection for Day geometry (AC-CALX-051 GUI)', async () => {
    await flush();
    controller.selectDate('2026-08-20');
    await flush();
    expect(mocks.calendarRangeProjection).toHaveBeenCalled();
    expect(document.querySelector('[data-event-id="event-1"]')).toBeTruthy();
    const calls = mocks.calendarRangeProjection.mock.calls.map(call => call[0]);
    expect(calls.some(input => input.from === '2026-08-20' && input.to === '2026-08-20')).toBe(true);
  });

  it('month_date_opens_day: activating the date number opens Day (AC-CALX-011)', async () => {
    await flush();
    const dateBtn = document.querySelector<HTMLButtonElement>('.calendar-day-button[data-date="2026-08-20"]');
    expect(dateBtn).toBeTruthy();
    dateBtn!.click();
    await flush();
    expect(document.querySelector('.calendar-timegrid--day')).toBeTruthy();
    expect(document.querySelector('[data-calendar-view-target="dayView"]')?.classList.contains('hidden')).toBe(false);
  });

  it('create opens companion without mutating before save', async () => {
    mocks.createEvent.mockClear();
    await controller.openEventCreate();
    await flush();
    expect(document.querySelector('.event-composer')).toBeTruthy();
    expect(mocks.createEvent).not.toHaveBeenCalled();
  });

  it('preserves timeline scroll when opening event preview via companion', async () => {
    controller.selectDate('2026-08-20');
    await flush();
    const scroller = document.querySelector<HTMLElement>('.calendar-timegrid__scroller')!;
    scroller.scrollTop = 180;
    scroller.dispatchEvent(new Event('scroll'));
    const eventBtn = document.querySelector<HTMLButtonElement>('.calendar-timegrid__event')!;
    eventBtn.click();
    await flush();
    await flush();
    expect(mocks.getEventDetailById).toHaveBeenCalledWith('event-1');
    expect(document.querySelector('.event-preview, .event-companion')).toBeTruthy();
    expect(document.querySelector<HTMLElement>('.calendar-timegrid__scroller')?.scrollTop).toBe(180);
    expect(window.location.hash).not.toContain('event-1');
  });

  it('applies visibility filter to projected events before render', async () => {
    mocks.listEvents.mockResolvedValue([
      makeEvent({ id: 'jin-a', title: 'Jin A', start: '2026-08-20T10:00:00', end: '2026-08-20T11:00:00' }),
      makeEvent({
        id: 'google-b', title: 'Google B', start: '2026-08-20T12:00:00', end: '2026-08-20T13:00:00',
        source: 'google', authority: 'google',
        sync_context: { provider: 'google', account_id: 'acc', account_alias: 'Work', calendar_id: 'cal', calendar_name: 'Team' },
      }),
    ]);
    mockProjectionFromListEvents();
    await controller.loadCalendar();
    await flush();
    const key = googleCalendarKey('acc', 'cal');
    localStorage.setItem('jin:calendar-visibility:v1', JSON.stringify({ [key]: false }));
    (controller as unknown as { visibilityMap: Record<string, boolean> }).visibilityMap = { [key]: false };
    controller.selectDate('2026-08-20');
    await flush();
    await flush();
    expect(document.querySelector('.calendar-timegrid [data-event-id="jin-a"]')).toBeTruthy();
    expect(document.querySelector('.calendar-timegrid [data-event-id="google-b"]')).toBeNull();
  });

  it('keeps sidebar checkbox focus and persisted visibility through view renders and reset', async () => {
    const checkbox = document.querySelector<HTMLInputElement>('.calendar-filter input[data-calendar-key="jin"]')!;
    expect(checkbox).toBeTruthy();
    checkbox.focus();
    checkbox.click();
    await flush();
    expect(localStorage.getItem('jin:calendar-visibility:v1')).toContain('"jin":false');
    expect(document.activeElement).toBe(checkbox);
    expect(document.querySelector('.calendar-filter-empty')).toBeTruthy();
    controller.goToToday();
    await flush();
    expect(document.querySelector('.calendar-filter input')).toBe(checkbox);
    document.querySelector<HTMLButtonElement>('.calendar-filter-empty__reset')!.click();
    await flush();
    expect(document.querySelector<HTMLInputElement>('.calendar-filter input')?.checked).toBe(true);
    expect(localStorage.getItem('jin:calendar-visibility:v1')).toBe('{}');
  });

  it('routes sidebar actions through the existing navigation event', () => {
    const intents: unknown[] = [];
    document.querySelector('section')!.addEventListener('jin:navigate', event => intents.push((event as CustomEvent).detail));
    controller.openNotifications();
    controller.openCalendarSettings();
    expect(intents).toEqual([{ kind: 'notifications', id: '' }, { kind: 'settings', id: 'calendars' }]);
  });

  it('routes the timezone summary to the Calendar settings pane', () => {
    const intents: unknown[] = [];
    document.querySelector('section')!.addEventListener('jin:navigate', event => intents.push((event as CustomEvent).detail));
    (controller as unknown as { timezones: { display_tz: string; comparison_tzs: string[] } }).timezones = {
      display_tz: 'America/Sao_Paulo', comparison_tzs: ['America/Denver'],
    };

    const summary = (controller as unknown as { createTimezoneSummary(): HTMLButtonElement | null })
      .createTimezoneSummary();
    expect(summary).not.toBeNull();
    summary!.click();

    expect(intents).toEqual([{ kind: 'settings', id: 'calendar' }]);
  });

  it('keeps due-task appendage after the time-grid scroller (AC-CALX-059)', async () => {
    mocks.listTasks.mockResolvedValue([{ id: 'task-1', title: 'Due task', due: '2026-08-20', body: '', status: 'todo' }]);
    await controller.loadCalendar();
    controller.selectDate('2026-08-20');
    await flush();
    const timeline = document.querySelector('.calendar-timegrid')!;
    const task = document.querySelector('.calendar-task-item')!;
    expect(timeline.querySelector('.calendar-timegrid__surface')?.contains(task)).toBe(false);
    expect(task.closest('.calendar-timegrid__scroller')).toBe(timeline.querySelector('.calendar-timegrid__scroller'));
  });

  it('avoids horizontal overflow styles on companion+grid layout (AC-CALX-049 S5)', () => {
    expect(document.querySelector('[data-calendar-view-target="workspace"]')).toBeTruthy();
    const calendarCss = readFileSync(resolve(process.cwd(), 'src/styles/calendar.css'), 'utf8');
    expect(calendarCss).toContain('.calendar-timegrid__layout');
    expect(calendarCss).toContain('max-inline-size: 100%');
    expect(calendarCss).toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.calendar-month-controls :is\(button, summary\) \{[\s\S]*?min-block-size: var\(--hit-target\);/);
    expect(calendarCss).not.toMatch(/\.calendar-timegrid__layout[^{]*\{[^}]*overflow-x:\s*scroll/);
  });

});



describe('half-open calendar projection', () => {
  it.each([
    ['single-day all-day start', makeEvent({ start: '2026-08-20', end: '2026-08-21', is_all_day: true }), '2026-08-20', true],
    ['single-day all-day exclusive end', makeEvent({ start: '2026-08-20', end: '2026-08-21', is_all_day: true }), '2026-08-21', false],
    ['multi-day all-day first day', makeEvent({ start: '2026-08-20', end: '2026-08-23', is_all_day: true }), '2026-08-20', true],
    ['multi-day all-day middle day', makeEvent({ start: '2026-08-20', end: '2026-08-23', is_all_day: true }), '2026-08-22', true],
    ['multi-day all-day exclusive end', makeEvent({ start: '2026-08-20', end: '2026-08-23', is_all_day: true }), '2026-08-23', false],
    ['multi-day timed start day', makeEvent(), '2026-08-20', true],
    ['multi-day timed middle day', makeEvent(), '2026-08-21', true],
    ['multi-day timed end day before end time', makeEvent(), '2026-08-22', true],
    ['timed exclusive midnight end', makeEvent({ end: '2026-08-22T00:00:00' }), '2026-08-22', false],
    ['timed day after interval', makeEvent(), '2026-08-23', false],
  ])('%s', (_case, event, date, expected) => {
    expect(eventIntersectsDate(event, date)).toBe(expected);
  });
});
