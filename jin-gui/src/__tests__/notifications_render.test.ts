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
    expect(metadata.textContent).toContain('Your time');
    expect(metadata.textContent).toContain('Event time');
    expect(metadata.textContent).toContain('Europe/London');
    expect(metadata.textContent).not.toContain('When');
    const yourTime = Array.from(metadata.querySelectorAll('dt'))
      .find(label => label.textContent?.includes('Your time'));
    expect(yourTime?.nextElementSibling?.getAttribute('aria-label')).toContain('America/Sao_Paulo');
    expect(container.querySelector('[aria-label="Invitation response"]')).not.toBeNull();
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
      expect(container.querySelector('.notifications-metadata')?.textContent).toContain('When');
    }
  });

  it('uses explicit RFC3339 values when legacy UTC fields are absent and names an unavailable source zone', () => {
    renderNotificationDetail(container, invitationFixture({
      start: '2026-09-03T13:00:00Z', end: '2026-09-03T14:00:00Z',
      start_utc: undefined, end_utc: undefined, timezone: null,
    }), { timezones: { display_tz: 'America/Sao_Paulo', comparison_tzs: [] } });
    const metadata = container.querySelector<HTMLElement>('.notifications-metadata')!;
    expect(metadata.textContent).toContain('Your time');
    expect(metadata.textContent).toContain('Original time zone unavailable');
    expect(metadata.textContent).not.toContain('When');
  });

  it('localizes invitation comparison labels for Brazilian Portuguese', () => {
    localStorage.setItem('jin:event-locale', 'pt-BR');
    renderNotificationDetail(container, invitationFixture({ timezone: 'America/Denver' }), {
      timezones: { display_tz: 'America/Sao_Paulo', comparison_tzs: [] },
    });
    expect(container.querySelector('.notifications-metadata')?.textContent).toContain('Seu horário');
    expect(container.querySelector('.notifications-metadata')?.textContent).toContain('Horário do evento');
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

    expect(container.textContent).toContain('Pending sync: Accept');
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
    expect(container.textContent).toContain('Current response: Awaiting your response.');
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
