import { describe, expect, it } from 'vitest';
import { calendarTimezoneClock, displayClock } from '../lib/calendar/time_context';

describe('calendar display clocks', () => {
  it('projects one instant to the correct São Paulo and Denver local dates', () => {
    const instant = new Date('2026-08-20T03:30:00Z');
    expect(displayClock(instant, 'America/Sao_Paulo').date).toBe('2026-08-20');
    expect(displayClock(instant, 'America/Denver').date).toBe('2026-08-19');
  });

  it('uses compact localized labels while preserving the complete IANA identity', () => {
    expect(calendarTimezoneClock(new Date('2026-08-20T12:00:00Z'), 'America/Sao_Paulo', 'pt-BR', true))
      .toMatchObject({ label: 'Seu horário · Sao Paulo', fullLabel: 'America/Sao_Paulo' });
    expect(calendarTimezoneClock(new Date('2026-08-20T12:00:00Z'), 'America/Denver', 'en-US'))
      .toMatchObject({ label: 'Denver', fullLabel: 'America/Denver' });
  });
});
