// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { eventTimeComparisonRows, renderEventTimeComparison } from '../lib/events/time_comparison';

describe('event time comparison', () => {
  const input = {
    startUtc: '2026-06-01T02:30:00Z',
    endUtc: '2026-06-01T07:00:00Z',
    sourceTzid: 'America/Denver',
    displayTz: 'America/Sao_Paulo',
    comparisonTzs: ['America/Denver', 'Europe/London'],
    locale: 'en' as const,
  };

  it('orders viewer, source, then unique comparison zones and always includes a date', () => {
    const rows = eventTimeComparisonRows(input);
    expect(rows.map(row => [row.label, row.timeZone])).toEqual([
      ['Your time', 'America/Sao_Paulo'],
      ['Event time', 'America/Denver'],
      ['Europe/London', 'Europe/London'],
    ]);
    expect(rows[0].start).toMatch(/May|Jun/);
    expect(rows[0].ariaLabel).toContain('Your time');
  });

  it('shows a date on end only when the local interval rolls over', () => {
    const rows = eventTimeComparisonRows(input);
    const denver = rows.find(row => row.timeZone === 'America/Denver')!;
    expect(denver.start).toMatch(/May/);
    expect(denver.end).toMatch(/Jun/);
    const london = rows.find(row => row.timeZone === 'Europe/London')!;
    expect(london.end).not.toMatch(/Jun/);
  });

  it('rejects offsetless values instead of applying the host timezone', () => {
    expect(eventTimeComparisonRows({ ...input, startUtc: '2026-06-01T02:30:00' })).toEqual([]);
  });

  it('marks the primary row as both viewer and source when they share a zone', () => {
    const rows = eventTimeComparisonRows({ ...input, sourceTzid: 'America/Sao_Paulo', comparisonTzs: [] });
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe('Your time · Event time');
  });

  it('renders localized accessible rows', () => {
    const rows = eventTimeComparisonRows({ ...input, locale: 'pt-BR' });
    const rendered = renderEventTimeComparison(rows)!;
    expect(rendered.tagName).toBe('DL');
    expect(rendered.querySelector('dt')?.textContent).toContain('Seu horário');
    expect(rendered.querySelector('dd')?.getAttribute('aria-label')).toContain('Seu horário');
  });

  it('keeps Portuguese shared-zone roles and their compact range separately readable', () => {
    const rows = eventTimeComparisonRows({
      ...input,
      startUtc: '2026-12-18T12:15:00Z', endUtc: '2026-12-18T13:15:00Z',
      displayTz: 'America/Sao_Paulo', sourceTzid: 'America/Sao_Paulo', comparisonTzs: [], locale: 'pt-BR',
    });
    const rendered = renderEventTimeComparison(rows, { compact: true })!;
    expect(rendered.classList.contains('event-time-comparison--compact')).toBe(true);
    expect(rendered.querySelector('dt')?.textContent).toContain('Seu horário · Horário do evento');
    expect(rendered.querySelector('dd')?.textContent).not.toMatch(/dez\.|2026/i);
    expect(rendered.querySelector('dd')?.getAttribute('aria-label')).toMatch(/dez\.|2026/i);
  });

  it('uses compact preview ranges without losing cross-day context', () => {
    const sameDay = eventTimeComparisonRows({
      ...input, startUtc: '2026-12-18T12:15:00Z', endUtc: '2026-12-18T12:30:00Z',
      displayTz: 'America/Sao_Paulo', sourceTzid: 'America/Denver', comparisonTzs: [],
    });
    const sameDayPreview = renderEventTimeComparison(sameDay, { compact: true })!;
    expect(sameDayPreview.querySelectorAll('dd')[1]?.textContent).not.toMatch(/Dec/);
    expect(sameDayPreview.querySelectorAll('dd')[1]?.getAttribute('aria-label')).toMatch(/Dec/);

    const crossDay = eventTimeComparisonRows({
      ...input, startUtc: '2026-12-18T12:15:00Z', endUtc: '2026-12-18T12:30:00Z',
      displayTz: 'America/Sao_Paulo', sourceTzid: 'Pacific/Kiritimati', comparisonTzs: [],
    });
    const crossDayPreview = renderEventTimeComparison(crossDay, { compact: true })!;
    expect(crossDayPreview.querySelectorAll('dd')[1]?.textContent).toMatch(/Dec/);
  });

  it('keeps Denver and São Paulo comparisons correct in both winter and summer', () => {
    const winter = eventTimeComparisonRows({
      ...input, startUtc: '2026-01-15T15:00:00Z', endUtc: '2026-01-15T16:00:00Z',
      displayTz: 'America/Sao_Paulo', sourceTzid: 'America/Denver', comparisonTzs: [],
    });
    const summer = eventTimeComparisonRows({
      ...input, startUtc: '2026-07-15T15:00:00Z', endUtc: '2026-07-15T16:00:00Z',
      displayTz: 'America/Sao_Paulo', sourceTzid: 'America/Denver', comparisonTzs: [],
    });
    expect(winter[1].start).toMatch(/MST|GMT-7/);
    expect(summer[1].start).toMatch(/MDT|GMT-6/);
    expect(winter[0].start).toMatch(/BRT|GMT-3/);
    expect(summer[0].start).toMatch(/BRT|GMT-3/);
  });
});
