/**
 * Calendar display-clock helpers. All calendar navigation and current-time
 * presentation is rooted in the configured IANA timezone, never the browser
 * host timezone.
 */
export interface DisplayClock {
  date: string;
  minute: number;
  time: string;
}

export interface CalendarTimezoneClock {
  label: string;
  fullLabel: string;
  time: string;
}

export function displayClock(now: Date, timeZone: string, locale = 'en-US'): DisplayClock {
  const parts = new Intl.DateTimeFormat(locale, {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string => parts.find(part => part.type === type)?.value ?? '';
  const hour = Number(value('hour'));
  const minute = Number(value('minute'));
  return {
    date: `${value('year')}-${value('month')}-${value('day')}`,
    minute: hour * 60 + minute,
    time: `${value('hour')}:${value('minute')}`,
  };
}

/** Compact visible label with the complete IANA identity retained for a11y. */
export function calendarTimezoneClock(
  now: Date,
  timeZone: string,
  locale = 'en-US',
  primary = false,
): CalendarTimezoneClock | null {
  try {
    const time = new Intl.DateTimeFormat(locale, {
      timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }).format(now);
    const city = timeZone.split('/').at(-1)?.replaceAll('_', ' ') || timeZone;
    const label = primary
      ? `${locale.toLowerCase().startsWith('pt') ? 'Seu horário' : 'Your time'} · ${city}`
      : city;
    return { label, fullLabel: timeZone, time };
  } catch {
    return null;
  }
}
