/**
 * A small, shared presentation model for an anchored event viewed in several
 * zones.  Its inputs are instants resolved by core, never offsetless wall
 * times: the browser must not decide an event's DST policy or timezone.
 */
import type { EventLocaleKey } from './locale';

export interface TimeComparisonRow {
  /** Localized role, such as "Your time" or "Event time". */
  label: string;
  /** IANA timezone identity; kept visible rather than reduced to an offset. */
  timeZone: string;
  /** Always contains the local start date and time. */
  start: string;
  /** Time only unless the interval crosses a local calendar date. */
  end: string;
  /** Complete localized range for assistive technology. */
  ariaLabel: string;
  /** Compact visual range that avoids repeating the date and offset. */
  compactRange: string;
}

export interface EventTimeComparisonInput {
  startUtc: string | null | undefined;
  endUtc: string | null | undefined;
  sourceTzid?: string | null;
  displayTz: string | null | undefined;
  comparisonTzs?: readonly string[] | null;
  locale: EventLocaleKey;
}

function copy(locale: EventLocaleKey): { yourTime: string; eventTime: string; from: string; to: string } {
  return locale === 'pt-BR'
    ? { yourTime: 'Seu horário', eventTime: 'Horário do evento', from: 'das', to: 'às' }
    : { yourTime: 'Your time', eventTime: 'Event time', from: 'from', to: 'to' };
}

function instant(value: string | null | undefined): Date | null {
  // This helper deliberately accepts instants only. Offsetless strings are
  // event wall values and `new Date()` would silently reinterpret them in the
  // browser host zone.
  if (!value || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? null : parsed;
}

function parts(value: Date, zone: string, locale: EventLocaleKey): Intl.DateTimeFormatPart[] {
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).formatToParts(value);
}

function pick(partsValue: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return partsValue.find(part => part.type === type)?.value ?? '';
}

function sameLocalDate(a: Intl.DateTimeFormatPart[], b: Intl.DateTimeFormatPart[]): boolean {
  return ['year', 'month', 'day'].every(type => pick(a, type as Intl.DateTimeFormatPartTypes) === pick(b, type as Intl.DateTimeFormatPartTypes));
}

function format(value: Date, zone: string, locale: EventLocaleKey, includeDate: boolean): string {
  return new Intl.DateTimeFormat(locale, includeDate
    ? { timeZone: zone, weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }
    : { timeZone: zone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },
  ).format(value);
}

function compactRange(start: Date, end: Date, zone: string, locale: EventLocaleKey, includeStartDate: boolean): string {
  const startParts = parts(start, zone, locale);
  const endParts = parts(end, zone, locale);
  if (includeStartDate || !sameLocalDate(startParts, endParts)) {
    return `${format(start, zone, locale, true)} – ${format(end, zone, locale, true)}`;
  }
  const formatter = new Intl.DateTimeFormat(locale, {
    timeZone: zone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  const split = (value: Date): { time: string; zoneName: string } => {
    const partsValue = formatter.formatToParts(value);
    return {
      time: partsValue.filter(part => part.type !== 'timeZoneName').map(part => part.value).join('').trim(),
      zoneName: partsValue.find(part => part.type === 'timeZoneName')?.value ?? '',
    };
  };
  const startValue = split(start);
  const endValue = split(end);
  return startValue.zoneName === endValue.zoneName
    ? `${startValue.time} – ${endValue.time} ${startValue.zoneName}`.trim()
    : `${startValue.time} ${startValue.zoneName} – ${endValue.time} ${endValue.zoneName}`.trim();
}

/**
 * Builds rows in stable viewer-first order: display timezone, event source
 * timezone, then the user's comparison zones. Invalid zones are omitted
 * independently; they never cause raw values to be reinterpreted.
 */
export function eventTimeComparisonRows(input: EventTimeComparisonInput): TimeComparisonRow[] {
  const start = instant(input.startUtc);
  const end = instant(input.endUtc);
  const display = input.displayTz?.trim();
  if (!start || !end || !display) return [];

  const labels = copy(input.locale);
  const source = input.sourceTzid?.trim();
  const primaryLabel = source && source === display
    ? `${labels.yourTime} · ${labels.eventTime}`
    : labels.yourTime;
  const requested: Array<{ zone: string; label: string }> = [{ zone: display, label: primaryLabel }];
  if (source && source !== display) requested.push({ zone: source, label: labels.eventTime });
  for (const zone of input.comparisonTzs ?? []) {
    const normalized = zone.trim();
    if (normalized && !requested.some(row => row.zone === normalized)) requested.push({ zone: normalized, label: normalized });
  }

  return requested.flatMap(({ zone, label }) => {
    try {
      const startParts = parts(start, zone, input.locale);
      const endParts = parts(end, zone, input.locale);
      const displayParts = parts(start, display, input.locale);
      const startText = format(start, zone, input.locale, true);
      const endText = format(end, zone, input.locale, !sameLocalDate(startParts, endParts));
      const fullEnd = format(end, zone, input.locale, true);
      return [{
        label,
        timeZone: zone,
        start: startText,
        end: endText,
        ariaLabel: `${label}, ${zone}: ${labels.from} ${startText} ${labels.to} ${fullEnd}`,
        compactRange: compactRange(start, end, zone, input.locale, !sameLocalDate(startParts, displayParts)),
      }];
    } catch {
      return [];
    }
  });
}

/** Rendered in a replaceable region so async updates do not disturb focus. */
export function renderEventTimeComparison(
  rows: readonly TimeComparisonRow[],
  options: { compact?: boolean } = {},
): HTMLElement | null {
  if (rows.length === 0) return null;
  const list = document.createElement('dl');
  list.className = options.compact
    ? 'event-time-comparison event-time-comparison--compact'
    : 'event-time-comparison';
  list.dataset.eventTimeComparison = 'true';
  for (const row of rows) {
    const label = document.createElement('dt');
    const city = row.timeZone.split('/').at(-1)?.replaceAll('_', ' ') || row.timeZone;
    // Comparison labels already name their zone; keep the visible label concise
    // while retaining the complete IANA ID in title and the accessible range.
    label.textContent = row.label === row.timeZone ? city : `${row.label} (${city})`;
    label.title = row.timeZone;
    const value = document.createElement('dd');
    value.textContent = options.compact ? row.compactRange : `${row.start} – ${row.end}`;
    value.setAttribute('aria-label', row.ariaLabel);
    value.title = row.timeZone;
    list.append(label, value);
  }
  return list;
}
