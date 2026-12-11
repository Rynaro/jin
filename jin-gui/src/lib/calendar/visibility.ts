/**
 * Route-local Calendar display filter.
 *
 * Visibility is a GUI preference only. It never calls Settings, account
 * connect/disconnect, sync enablement, or any Tauri bridge that mutates
 * provider sync. Hidden calendars remain synced per Settings.
 */

import type { EventDto, GoogleAccountDto } from '../../types/dto';
import type { JinColor } from '../ui/color_picker';
import {
  calendarColor,
  calendarKeyForEvent,
  googleCalendarKey,
  JIN_CALENDAR_KEY,
  loadCalendarColors,
} from './colors';

export const CALENDAR_VISIBILITY_STORAGE_KEY = 'jin:calendar-visibility:v1';
export const EVENT_VISIBILITY_STORAGE_KEY = 'jin:event-visibility:v1';

/** Explicit false = hidden; missing or true = visible. */
export type CalendarVisibilityMap = Record<string, boolean>;

/** Personal hide choices retain enough context for a readable restore list. */
export interface HiddenEventVisibility {
  title: string;
  calendar_key: string;
}

/** Missing IDs are visible. Presence means the exact event is hidden. */
export type EventVisibilityMap = Record<string, HiddenEventVisibility>;

/** Tauri input mirroring jin-core's TodayVisibilityExclusionsDto. */
export interface TodayCalendarExclusion {
  provider: string;
  account_id?: string;
  calendar_id?: string;
}

export interface TodayVisibilityExclusions {
  hidden_event_ids: string[];
  hidden_calendars: TodayCalendarExclusion[];
}

export interface CalendarFilterIdentity {
  key: string;
  label: string;
  accountAlias: string | null;
  color: JinColor;
}

export function loadCalendarVisibility(
  storage: Pick<Storage, 'getItem'> = localStorage,
): CalendarVisibilityMap {
  try {
    const parsed = JSON.parse(storage.getItem(CALENDAR_VISIBILITY_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([key, value]) => (
        typeof value === 'boolean' ? [[key, value]] : []
      )),
    );
  } catch {
    return {};
  }
}

export function saveCalendarVisibility(
  map: CalendarVisibilityMap,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  storage.setItem(CALENDAR_VISIBILITY_STORAGE_KEY, JSON.stringify(map));
}

export function loadEventVisibility(
  storage: Pick<Storage, 'getItem'> = localStorage,
): EventVisibilityMap {
  try {
    const parsed = JSON.parse(storage.getItem(EVENT_VISIBILITY_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).flatMap(([id, value]) => {
      if (!value || typeof value !== 'object') return [];
      const entry = value as Record<string, unknown>;
      if (typeof entry.title !== 'string' || typeof entry.calendar_key !== 'string') return [];
      return [[id, { title: entry.title, calendar_key: entry.calendar_key }]];
    }));
  } catch {
    return {};
  }
}

export function saveEventVisibility(
  map: EventVisibilityMap,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  storage.setItem(EVENT_VISIBILITY_STORAGE_KEY, JSON.stringify(map));
}

export function isEventVisible(
  eventId: string,
  map: EventVisibilityMap = loadEventVisibility(),
): boolean {
  return map[eventId] === undefined;
}

export function setEventVisible(
  event: Pick<EventDto, 'id' | 'title' | 'source' | 'sync_context'>,
  visible: boolean,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
): EventVisibilityMap {
  const next = { ...loadEventVisibility(storage) };
  if (visible) {
    delete next[event.id];
  } else {
    next[event.id] = { title: event.title, calendar_key: calendarKeyForEvent(event) };
  }
  saveEventVisibility(next, storage);
  return next;
}

/** Restore a hidden event even when it is no longer in the loaded Calendar range. */
export function restoreEventVisibility(
  eventId: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
): EventVisibilityMap {
  const next = { ...loadEventVisibility(storage) };
  delete next[eventId];
  saveEventVisibility(next, storage);
  return next;
}

/** Translate Calendar's stable GUI keys into encoding-independent core input. */
export function todayVisibilityExclusions(
  calendars: CalendarVisibilityMap = loadCalendarVisibility(),
  events: EventVisibilityMap = loadEventVisibility(),
): TodayVisibilityExclusions | undefined {
  const hidden_event_ids = Object.keys(events);
  const hidden_calendars = Object.entries(calendars)
      .flatMap(([key, visible]) => visible === false ? [calendarExclusionFromKey(key)] : [])
      .filter((entry): entry is TodayCalendarExclusion => entry !== null);
  if (hidden_event_ids.length === 0 && hidden_calendars.length === 0) return undefined;
  return { hidden_event_ids, hidden_calendars };
}

function calendarExclusionFromKey(key: string): TodayCalendarExclusion | null {
  if (key === JIN_CALENDAR_KEY) return { provider: 'jin' };
  if (key === 'google') return { provider: 'google' };
  if (!key.startsWith('google:')) return null;
  const components = key.split(':');
  if (components.length !== 3) return null;
  const [, encodedAccountId, encodedCalendarId] = components;
  if (!encodedAccountId || !encodedCalendarId) return null;
  try {
    return {
      provider: 'google',
      account_id: decodeURIComponent(encodedAccountId),
      calendar_id: decodeURIComponent(encodedCalendarId),
    };
  } catch {
    return null;
  }
}

export function isCalendarVisible(
  key: string,
  map: CalendarVisibilityMap = loadCalendarVisibility(),
): boolean {
  return map[key] !== false;
}

export function setCalendarVisible(
  key: string,
  visible: boolean,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
): CalendarVisibilityMap {
  const next = { ...loadCalendarVisibility(storage), [key]: visible };
  saveCalendarVisibility(next, storage);
  return next;
}

/** Empty map = every calendar visible (default). */
export function resetCalendarVisibility(
  storage: Pick<Storage, 'setItem'> = localStorage,
): CalendarVisibilityMap {
  const empty: CalendarVisibilityMap = {};
  saveCalendarVisibility(empty, storage);
  return empty;
}

export function areAllCalendarsHidden(
  keys: readonly string[],
  map: CalendarVisibilityMap,
): boolean {
  return keys.length > 0 && keys.every(key => !isCalendarVisible(key, map));
}

export function filterEventsByVisibility(
  events: readonly EventDto[],
  map: CalendarVisibilityMap = loadCalendarVisibility(),
  hiddenEvents: EventVisibilityMap = loadEventVisibility(),
): EventDto[] {
  return events.filter(event => (
    isCalendarVisible(calendarKeyForEvent(event), map)
    && isEventVisible(event.id, hiddenEvents)
  ));
}

/**
 * Identities the Calendar route already knows: Jin + Google calendars from
 * listed events and from connected-account discovery used for destinations.
 */
export function collectCalendarFilterIdentities(
  events: readonly EventDto[],
  accounts: readonly GoogleAccountDto[] | null | undefined,
  jinLabel: string,
): CalendarFilterIdentity[] {
  const preferences = loadCalendarColors();
  const byKey = new Map<string, CalendarFilterIdentity>();

  byKey.set(JIN_CALENDAR_KEY, {
    key: JIN_CALENDAR_KEY,
    label: jinLabel,
    accountAlias: null,
    color: calendarColor(JIN_CALENDAR_KEY, preferences),
  });

  for (const event of events) {
    const key = calendarKeyForEvent(event);
    if (byKey.has(key)) continue;
    if (event.sync_context?.provider === 'google') {
      byKey.set(key, {
        key,
        label: event.sync_context.calendar_name,
        accountAlias: event.sync_context.account_alias,
        color: calendarColor(key, preferences),
      });
    }
  }

  for (const account of accounts ?? []) {
    for (const calendar of account.calendars) {
      if (!calendar.available && !calendar.enabled) continue;
      const key = googleCalendarKey(account.id, calendar.calendar_id);
      if (byKey.has(key)) continue;
      byKey.set(key, {
        key,
        label: calendar.name,
        accountAlias: account.alias,
        color: calendarColor(key, preferences),
      });
    }
  }

  return [...byKey.values()].sort((a, b) => {
    if (a.key === JIN_CALENDAR_KEY) return -1;
    if (b.key === JIN_CALENDAR_KEY) return 1;
    return a.label.localeCompare(b.label);
  });
}
