// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest';
import {
  formatInstant,
  notificationStateLabels,
  notificationSourceErrorSummary,
  renderNotificationDetail,
  renderNotificationList,
} from '../lib/notifications/render';
import { invitationFixture, taskReminderFixture } from './notifications_fixtures';

describe('Notification Center rendering', () => {
  let container: HTMLElement;

  beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.removeItem('jin:event-locale');
    container = document.createElement('div');
    document.body.append(container);
  });

  it('invitation_content_and_actions', () => {
    const invitation = invitationFixture();
    renderNotificationDetail(container, invitation);

    expect(container.textContent).toContain('Ari Organizer');
    expect(container.textContent).toContain('ari@example.test');
    expect(container.textContent).toContain('Work · Primary calendar');
    expect(container.textContent).toContain('Studio 4');
    expect(container.querySelector('[data-notification-action="open-event"]')?.textContent).toBe('View event');
    expect(container.querySelector('[data-notification-action="respond-allow"]')?.textContent).toBe('Accept');
    expect(container.querySelector('[data-notification-action="respond-maybe"]')?.textContent).toBe('Maybe');
    expect(container.querySelector('[data-notification-action="respond-refuse"]')?.textContent).toBe('Decline');
    expect(container.querySelector('[aria-label="Invitation response"]')).not.toBeNull();
  });

  it('opens a URL location through Jin’s safe external-link confirmation while keeping ordinary locations as text', () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) { this.setAttribute('open', ''); },
    });
    renderNotificationDetail(container, invitationFixture({ location: 'https://zoom.us/j/97236669750' }));
    const link = container.querySelector<HTMLButtonElement>('.notifications-location-link')!;
    expect(link.tagName).toBe('BUTTON');
    expect(link.hasAttribute('href')).toBe(false);
    expect(link.draggable).toBe(false);
    expect(link.textContent).toBe('zoom.us');
    expect(link.getAttribute('aria-label')).toContain('https://zoom.us/j/97236669750');
    expect(link.querySelector('[data-lucide="link"]')?.getAttribute('aria-hidden')).toBe('true');
    link.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    expect(document.querySelector('.notes-external-dialog')).toBeNull();
    link.click();
    expect(document.querySelector<HTMLDialogElement>('.notes-external-dialog')?.open).toBe(true);

    renderNotificationDetail(container, invitationFixture({ location: 'Room 4 · PIN 938006320' }));
    expect(container.querySelector('.notifications-location-link')).toBeNull();
    expect(container.querySelector('.notifications-metadata')?.textContent).toContain('Room 4 · PIN 938006320');
  });

  it('renders an all-day calendar date without negative-offset UTC drift in list and detail', () => {
    const allDay = invitationFixture({
      start: '2026-01-15',
      end: '2026-01-16',
      all_day: true,
      timezone: null,
    });
    const expectedStart = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(new Date('2026-01-15T00:00:00Z'));
    const negativeOffsetDrift = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeZone: 'America/Los_Angeles',
    }).format(new Date('2026-01-15T00:00:00Z'));
    expect(expectedStart).not.toBe(negativeOffsetDrift);
    expect(formatInstant(allDay.start, true)).toBe(expectedStart);

    renderNotificationList(container, [allDay]);
    expect(container.textContent).toContain(expectedStart);
    expect(container.textContent).not.toContain(negativeOffsetDrift);

    renderNotificationDetail(container, allDay);
    expect(container.textContent).toContain(expectedStart);
    expect(container.textContent).not.toContain(negativeOffsetDrift);
  });

  it('shows saved comparison clocks before invitation RSVP controls', () => {
    const invitation = invitationFixture({ timezone: 'America/Denver' });
    renderNotificationDetail(container, invitation, {
      timezones: {
        display_tz: 'America/Sao_Paulo',
        comparison_tzs: ['Europe/London'],
      },
    });

    const metadata = container.querySelector<HTMLElement>('.notifications-metadata')!;
    expect(container.querySelector('.notifications-time-summary')?.textContent).toContain('Your time');
    expect(metadata.textContent).toContain('Event time');
    expect(metadata.textContent).toContain('London');
    expect(metadata.textContent).not.toContain('When');
    expect(container.querySelector('.notifications-time-summary__value')?.getAttribute('aria-label')).toContain('America/Sao_Paulo');
    expect(container.querySelector('[aria-label="Invitation response"]')).not.toBeNull();
  });

  it('keeps invitation metadata semantic while giving source, clock, and meeting rows a readable identity', () => {
    renderNotificationDetail(container, invitationFixture({ location: 'https://zoom.us/j/97236669750' }), {
      timezones: { display_tz: 'America/Sao_Paulo', comparison_tzs: ['America/Edmonton'] },
    });

    const metadata = container.querySelector<HTMLDListElement>('.notification-invitation-overview .notifications-metadata')!;
    expect(metadata.querySelectorAll('dt')).toHaveLength(metadata.querySelectorAll('dd').length);
    expect(metadata.querySelector('[data-lucide="user-round"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(metadata.querySelector('[data-lucide="calendar"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(metadata.querySelector('[data-lucide="clock-3"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(metadata.querySelector('.notifications-metadata__value--invitation[data-tone="time"]')?.getAttribute('aria-label')).toContain('America/Edmonton');
  });

  it('does not create comparison clocks from legacy offsetless or all-day values', () => {
    const zones = { display_tz: 'America/Sao_Paulo', comparison_tzs: ['America/Denver'] };
    for (const invitation of [
      invitationFixture({
        start: '2026-11-01T01:30:00', end: '2026-11-01T02:30:00',
        start_utc: undefined, end_utc: undefined, timezone: 'America/New_York',
      }),
      invitationFixture({ all_day: true, start: '2026-11-01', end: '2026-11-02', start_utc: undefined, end_utc: undefined }),
    ]) {
      renderNotificationDetail(container, invitation, { timezones: zones });
      expect(container.querySelector('.notifications-time-summary')?.textContent).toContain('When');
    }
  });

  it('uses explicit RFC3339 values when legacy UTC fields are absent and names an unavailable source zone', () => {
    renderNotificationDetail(container, invitationFixture({
      start: '2026-09-03T13:00:00Z', end: '2026-09-03T14:00:00Z',
      start_utc: undefined, end_utc: undefined, timezone: null,
    }), { timezones: { display_tz: 'America/Sao_Paulo', comparison_tzs: [] } });
    const metadata = container.querySelector<HTMLElement>('.notifications-metadata')!;
    expect(container.querySelector('.notifications-time-summary')?.textContent).toContain('Your time');
    expect(metadata.textContent).toContain('Original time zone unavailable');
    expect(metadata.textContent).not.toContain('When');
  });

  it('localizes invitation comparison labels for Brazilian Portuguese', () => {
    localStorage.setItem('jin:event-locale', 'pt-BR');
    renderNotificationDetail(container, invitationFixture({ timezone: 'America/Denver' }), {
      timezones: { display_tz: 'America/Sao_Paulo', comparison_tzs: [] },
    });
    expect(container.querySelector('.notifications-time-summary')?.textContent).toContain('Seu horário');
    expect(container.querySelector('.notifications-metadata')?.textContent).toContain('Horário do evento');
  });

  it('localizes the notification language and uses pt-BR dates for reminders', () => {
    localStorage.setItem('jin:event-locale', 'pt-BR');
    renderNotificationDetail(container, taskReminderFixture());
    expect(container.textContent).toContain('Lembrete de tarefa');
    expect(container.textContent).toContain('Agendada');
    expect(container.querySelector('.notifications-metadata')?.textContent).toMatch(/set\.|setembro/i);
  });

  it('localizes an unavailable original zone without treating UTC as provider identity', () => {
    localStorage.setItem('jin:event-locale', 'pt-BR');
    renderNotificationDetail(container, invitationFixture({ timezone: null, start_utc: undefined, end_utc: undefined }), {
      timezones: { display_tz: 'America/Sao_Paulo', comparison_tzs: [] },
    });
    expect(container.querySelector('.notifications-metadata')?.textContent).toContain('Fuso horário original indisponível');
  });

  it('uses the core UTC summary in the list instead of host-parsing invitation walls', () => {
    const invitation = invitationFixture({
      start: '2026-09-03T09:00:00', end: '2026-09-03T10:00:00',
      start_utc: '2026-09-03T12:00:00Z', end_utc: '2026-09-03T13:00:00Z',
      timezone: 'America/Denver',
    });
    renderNotificationList(container, [invitation], {
      timezones: { display_tz: 'America/Sao_Paulo', comparison_tzs: [] },
    });
    const expected = new Intl.DateTimeFormat(undefined, {
      timeZone: 'America/Sao_Paulo', weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }).format(new Date('2026-09-03T12:00:00Z'));
    expect(container.querySelector('.notifications-row__time')?.textContent).toContain(expected);
    expect(container.querySelector('.notifications-row__time')?.textContent).not.toContain('2026-09-03T09:00:00');
  });

  it('task_controls', () => {
    renderNotificationDetail(container, taskReminderFixture());

    expect(container.textContent).toContain('Scheduled');
    expect(container.textContent).toContain('Work');
    expect(container.textContent).toContain('Launch');
    expect(container.querySelector('[data-notification-action="open-task"]')?.textContent).toBe('Open task');
    expect(container.querySelector('[data-notification-action="complete-task"]')?.textContent).toBe('Mark done');
    expect(container.querySelector('[data-notification-action="toggle-read"]')?.textContent).toBe('Mark read');
    expect(container.querySelector('[data-notification-action="defer"]')?.textContent).toBe('Defer 1 hour');
    const customDefer = container.querySelector<HTMLButtonElement>('[data-notification-action="defer-custom"]')!;
    expect(customDefer.textContent).toBe('Defer until…');
    expect(customDefer.classList.contains('jin-control--icon-label')).toBe(true);
    expect(customDefer.querySelector('.jin-control__label')?.textContent).toBe('Defer until…');
    expect(customDefer.querySelector('[data-lucide="calendar-days"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('[data-notification-action="dismiss"]')?.textContent).toBe('Dismiss');
    expect(container.textContent).not.toContain('Current response');
  });

  it('renders one centered-workspace-compatible accessible empty detail group', () => {
    renderNotificationDetail(container, null);

    const empty = container.querySelector<HTMLElement>('.notifications-detail-empty')!;
    expect(container.children).toHaveLength(1);
    expect(empty.getAttribute('role')).toBe('status');
    expect(empty.getAttribute('aria-live')).toBe('polite');
    expect(empty.querySelector('[data-lucide="inbox"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(empty.textContent).toContain('Choose a notification to review it.');
  });

  it('renders native keyboard-operable list rows with semantic selected state', () => {
    const items = [invitationFixture(), taskReminderFixture()];
    renderNotificationList(container, items, { selectedId: items[0].id });

    const rows = container.querySelectorAll<HTMLButtonElement>('[role="option"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].tagName).toBe('BUTTON');
    expect(rows[0].getAttribute('aria-selected')).toBe('true');
    expect(rows[0].textContent).toContain('Unread');
    expect(rows[0].classList.contains('notifications-row--selected')).toBe(true);
    expect(rows[0].textContent).not.toContain('Selected');
  });

  it('keeps the compact activity row semantic, icon-led, and readable without relying on color', () => {
    const item = invitationFixture();
    renderNotificationList(container, [item]);

    const row = container.querySelector<HTMLElement>('.notifications-row')!;
    expect(row.querySelector('.notifications-row__icon [data-lucide="calendar-days"]')).not.toBeNull();
    expect(row.querySelector('.notifications-row__content')).not.toBeNull();
    expect(row.querySelector('.notifications-row__unread-dot')?.getAttribute('aria-hidden')).toBe('true');
    expect(row.querySelector('.notifications-row__title')?.textContent).toBe(item.title);
    expect(row.querySelector('.notifications-row__time')?.textContent).toBeTruthy();
    expect(row.textContent).toContain('Unread');
  });

  it('summarizes partial errors by safe provider category without diagnostic data', () => {
    const secret = 'google/private-account/private-calendar/private-event/master';
    const summary = notificationSourceErrorSummary([{
      source_kind: 'calendar_invitation',
      source_key: secret,
      code: 'self_attendee_missing',
      message: 'provider payload: private@example.test',
      updated_at: '2026-09-02T12:00:00Z',
    }], 204);

    expect(summary.heading).toBe('204 Google Calendar events could not be checked.');
    expect(summary.detail).toContain('Sync Google Calendar');
    expect(JSON.stringify(summary)).not.toContain(secret);
    expect(JSON.stringify(summary)).not.toContain('private@example.test');
  });

  it('keeps provider truth visible beneath a pending-choice overlay', () => {
    const pending = invitationFixture({
      status: 'action_pending',
      requested_action: 'allow',
      action_state: 'queued',
      provider_response_status: 'needsAction',
    });
    renderNotificationDetail(container, pending);

    expect(container.textContent).not.toContain('Pending sync: Accept');
    expect(container.textContent).toContain('Response queued: Accepted. Awaiting Google confirmation.');
    expect(container.querySelector('[aria-label="Invitation response"]')?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector<HTMLElement>('.invitation-response')?.dataset.responseState).toBe('queued');
    expect(container.querySelector<HTMLButtonElement>('[data-notification-action="defer"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[data-notification-action="dismiss"]')?.disabled).toBe(true);
  });

  it('does not attach an interaction cue when a confirmed invitation is first rendered', () => {
    const acted = invitationFixture({
      status: 'acted', action_state: 'succeeded', requested_action: 'allow',
      provider_response_status: 'accepted', capabilities: { ...invitationFixture().capabilities, can_respond: false },
    });
    renderNotificationDetail(container, acted);

    expect(container.querySelector<HTMLElement>('.invitation-response')?.dataset.responseState).toBe('confirmed');
    expect(container.querySelector('.notifications-feedback--arrived')).toBeNull();
  });

  it('offers Retry only for an active retryable invitation failure', () => {
    const retryable = invitationFixture({
      requested_action: 'refuse',
      action_state: 'failed_retryable',
      action_error: { code: 'provider_failed', message: 'Try later', retryable: true },
    });
    renderNotificationDetail(container, retryable);
    expect(container.querySelector<HTMLButtonElement>('[data-notification-action="retry-rsvp"]')?.disabled).toBe(false);

    renderNotificationDetail(container, invitationFixture({
      requested_action: 'refuse',
      action_state: 'failed_terminal',
      action_error: { code: 'permission_denied', message: 'Reconnect', retryable: false },
    }));
    expect(container.querySelector('[data-notification-action="retry-rsvp"]')).toBeNull();
  });

  it('does not leave a failed attempted RSVP pressed over the provider response', () => {
    renderNotificationDetail(container, invitationFixture({
      requested_action: 'allow',
      action_state: 'failed_retryable',
      action_error: { code: 'provider_failed', message: 'Try again', retryable: true },
      provider_response_status: 'needsAction',
    }));
    expect(container.querySelector<HTMLButtonElement>('[data-notification-action="respond-allow"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(container.textContent).toContain('Your response is still needed.');
  });

  it('discloses a single recurring-master scope without opening a choice', () => {
    renderNotificationDetail(container, invitationFixture({
      recurrence: { type: 'series_master', master_google_event_id: 'master-1' },
      capabilities: { ...invitationFixture().capabilities, recurrence_scopes: ['entire_series'] },
    }));
    expect(container.textContent).toContain('Applies to the entire series.');
    expect(container.querySelector('[data-notification-action="respond-allow"]')?.getAttribute('data-requires-scope')).toBeNull();
  });

  it('disables invalid historical and busy mutations', () => {
    renderNotificationDetail(container, taskReminderFixture({ status: 'acted' }));
    expect(container.querySelector<HTMLButtonElement>('[data-notification-action="complete-task"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[data-notification-action="defer"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[data-notification-action="dismiss"]')?.disabled).toBe(true);

    const active = invitationFixture({
      requested_action: 'allow',
      action_state: 'failed_retryable',
      action_error: { code: 'provider_failed', message: 'Try later', retryable: true },
    });
    renderNotificationDetail(container, active, { busyItemId: active.id });
    const mutationActions = ['respond-allow', 'retry-rsvp', 'toggle-read', 'defer', 'dismiss'];
    for (const action of mutationActions) {
      expect(container.querySelector<HTMLButtonElement>(`[data-notification-action="${action}"]`)?.disabled).toBe(true);
    }

    renderNotificationDetail(container, invitationFixture({
      status: 'acted',
      action_state: 'succeeded',
      provider_response_status: 'accepted',
      capabilities: { ...invitationFixture().capabilities, can_respond: true },
    }));
    for (const action of ['respond-allow', 'respond-maybe', 'respond-refuse']) {
      expect(container.querySelector<HTMLButtonElement>(`[data-notification-action="${action}"]`)?.disabled).toBe(true);
    }
    expect(container.textContent).toContain('Current response: Accepted.');
  });

  it('state labels carry failed superseded and disabled meaning in text', () => {
    const item = invitationFixture({
      status: 'superseded',
      action_error: { code: 'provider_failed', message: 'Try again later', retryable: true },
      capabilities: {
        ...invitationFixture().capabilities,
        can_respond: false,
        disabled_reason: 'Account changed',
      },
    });
    expect(notificationStateLabels(item)).toEqual(expect.arrayContaining([
      'Unread',
      'Failed: Try again later',
      'Superseded by a newer response',
      'Disabled: Account changed',
    ]));
  });
});
