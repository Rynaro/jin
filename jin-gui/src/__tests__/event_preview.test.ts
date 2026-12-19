// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initIcons } from '../lib/icons';
import { renderEventPreview } from '../lib/events/preview';
import type { EventDetailDto, EventDto } from '../types/dto';

function eventFixture(overrides: Partial<EventDto> = {}): EventDto {
  return {
    id: 'preview-event', title: 'Pilates', description: null, location: null,
    start: '2026-11-30T08:00:00', end: '2026-11-30T09:00:00',
    is_all_day: false, start_tzid: 'America/Sao_Paulo', end_tzid: 'America/Sao_Paulo',
    floating: false, status: 'confirmed', source: 'google', authority: 'google',
    ical_uid: null, derived_from: null, recurrence: [], recurring_event_id: null,
    original_start: null, master_id: null, recurrence_unexpanded: false, sequence: 1,
    created: '2026-11-20T00:00:00Z', updated: '2026-11-20T00:00:00Z', backlinks: [],
    sync_context: {
      provider: 'google', account_id: 'personal', account_alias: 'Pessoal',
      calendar_id: 'family', calendar_name: 'Família', access_role: 'owner',
      writable: true, state: 'synced', allowed_conference_solution_types: [],
    },
    ...overrides,
  };
}

function detailFixture(event: EventDto, overrides: Partial<EventDetailDto['capabilities']> = {}): EventDetailDto {
  return {
    event,
    edit_token: 'token',
    capabilities: {
      display_kind: 'event', can_edit: true, can_delete: true, read_only_reason: null,
      can_return_task_to_flexible: false, originating_task: null, recurrence_scopes: [],
      ...overrides,
    },
  };
}

beforeEach(() => document.body.replaceChildren());

describe('event quick preview', () => {
  it('makes the Calendar projection viewer time primary while retaining event-zone identity', () => {
    const preview = renderEventPreview(
      detailFixture(eventFixture({
        start: '2026-01-15T12:00:00', end: '2026-01-15T13:00:00',
        start_tzid: 'America/Edmonton', end_tzid: 'America/Edmonton',
      })),
      {},
      {
        locale: 'pt-BR',
        displayTime: {
          start: '2026-01-15T16:00:00', end: '2026-01-15T17:00:00',
          timeZone: 'America/Sao_Paulo',
        },
      },
    );

    expect(preview.querySelector('.event-preview__time')?.textContent).toContain('16:00');
    const zones = preview.querySelectorAll<HTMLElement>('.event-preview__zone');
    expect(zones[0].textContent).toBe('Seu horário · Sao Paulo');
    expect(zones[0].getAttribute('aria-label')).toBe('Seu horário: America/Sao_Paulo');
    expect(zones[1].textContent).toBe('Horário do evento · Edmonton');
    expect(zones[1].getAttribute('aria-label')).toBe('Horário do evento: America/Edmonton');
  });

  it('merges identical viewer and event zones into one preview label', () => {
    const preview = renderEventPreview(
      detailFixture(eventFixture()),
      {},
      {
        locale: 'en',
        displayTime: {
          start: '2026-11-30T08:00:00', end: '2026-11-30T09:00:00',
          timeZone: 'America/Sao_Paulo',
        },
      },
    );

    expect(preview.querySelector('.event-preview__zone')?.textContent).toBe('Your time · Sao Paulo');
    expect(preview.querySelector('.event-preview__zone')?.getAttribute('aria-label'))
      .toBe('Your time · Event time: America/Sao_Paulo');
    expect(preview.querySelectorAll('.event-preview__zone')).toHaveLength(1);
  });

  it('offers a localized direct cancellation for a writable solo Google event', () => {
    const remove = vi.fn();
    const preview = renderEventPreview(detailFixture(eventFixture()), { onRemove: remove }, { locale: 'pt-BR' });
    document.body.appendChild(preview);

    const action = preview.querySelector<HTMLButtonElement>('.event-preview__remove')!;
    expect(action.textContent).toBe('Cancelar evento');
    expect(action.dataset.companionFocus).toBe('preview-remove');
    action.click();
    expect(remove).toHaveBeenCalledWith(action);
  });

  it('uses the meeting label when a routed Google event has another person to notify', () => {
    const preview = renderEventPreview(detailFixture(eventFixture(), {
      collaboration: {
        has_notifiable_guests: true,
        can_edit_schedule: true,
        can_append_attendees: true,
        can_remove_attendees: true,
        can_change_attendee_roles: true,
        can_cancel_meeting: true,
        can_add_conference: false,
        can_remove_conference: false,
        allowed_conference_solution_types: [],
        disabled_reasons: {},
      },
    }), { onRemove: vi.fn() }, { locale: 'en' });

    expect(preview.querySelector('.event-preview__remove')?.textContent).toBe('Cancel meeting');
  });

  it('does not show an empty participant section when the calendar is the organizer', () => {
    const preview = renderEventPreview(detailFixture(eventFixture({
      organizer: { displayName: 'Família', email: 'family@example.test' },
      attendees: [{ displayName: 'Família', organizer: true }],
    })), {}, { locale: 'pt-BR' });

    expect(preview.querySelector('.event-preview__guests')).toBeNull();
    expect(preview.textContent).toContain('Origem: Google');
  });

  it('uses one disclosure for participant detail and truthfully marks a limited list', () => {
    const preview = renderEventPreview(detailFixture(eventFixture({
      attendees: [
        { displayName: 'One', email: 'one@example.test', responseStatus: 'accepted' },
        { displayName: 'Two', email: 'two@example.test' },
      ],
      attendees_omitted: true,
    })), {}, { locale: 'pt-BR' });

    const guests = preview.querySelector<HTMLDetailsElement>('.event-preview__guests')!;
    expect(guests.open).toBe(false);
    expect(guests.querySelector('summary')?.textContent).toBe('Participantes · 2+');
    expect(guests.querySelectorAll('.event-preview__guest')).toHaveLength(2);
    expect(guests.querySelector('.event-preview__guest-avatar')?.textContent).toBe('O');
    expect(guests.querySelector('.event-preview__guest-status')?.textContent).toBe('Confirmado');
    expect(guests.querySelector('.event-preview__guest-status')?.getAttribute('title')).toBe('Confirmado');
    expect(guests.querySelectorAll('.event-preview__guest-status')).toHaveLength(1);
    expect(guests.textContent).toContain('O Google retornou uma lista limitada');
  });

  it('distinguishes the organizer with an identity row instead of unstructured text', () => {
    const preview = renderEventPreview(detailFixture(eventFixture({
      organizer: { displayName: 'Ana Organizer', email: 'ana@example.test' },
      attendees: [{ email: 'guest@example.test' }],
    })), {}, { locale: 'en' });

    const organizer = preview.querySelector('.event-preview__guest--organizer')!;
    expect(organizer.textContent).toContain('Ana Organizer');
    expect(organizer.textContent).toContain('ana@example.test');
    expect(organizer.querySelector('.event-preview__guest-role')?.textContent).toBe('Organizer');
    expect(organizer.querySelector('.event-preview__guest-role')?.getAttribute('title')).toBe('Organizer');
  });

  it('keeps email-only guests compact while retaining their RSVP label for assistive technology', () => {
    const preview = renderEventPreview(detailFixture(eventFixture({
      attendees: [{ email: 'guest.attendee@example.test', responseStatus: 'accepted' }],
    })), {}, { locale: 'pt-BR' });

    const attendee = preview.querySelector('.event-preview__guest')!;
    const status = attendee.querySelector('.event-preview__guest-status')!;
    expect(attendee.getAttribute('data-identity')).toBe('email');
    expect(attendee.querySelector('.event-preview__guest-name')?.textContent).toBe('guest.attendee@example.test');
    expect(status.getAttribute('title')).toBe('Confirmado');
    expect(status.querySelector('.event-preview__guest-status-icon')?.getAttribute('data-lucide')).toBe('circle-check');
    document.body.appendChild(preview);
    initIcons(preview);
    expect(status.querySelector('svg.lucide-circle-check')).toBeTruthy();
  });

  it('keeps event visibility preferences grouped beneath a keyboard-native More disclosure', () => {
    const preview = renderEventPreview(detailFixture(eventFixture({ hangout_link: 'https://meet.example.test/room' })), {
      onCreatePrepNote: vi.fn(), onHideEvent: vi.fn(), onHideCalendar: vi.fn(),
      onOpenFullDetails: vi.fn(),
    }, { locale: 'en' });

    expect(preview.querySelector('.event-preview__actions .event-preview__new-prep')).toBeTruthy();
    expect(preview.querySelector('.event-preview__secondary-actions .event-preview__open-full')).toBeTruthy();
    const more = preview.querySelector<HTMLDetailsElement>('.event-preview__more-actions')!;
    expect(more.open).toBe(false);
    const summary = more.querySelector('summary')!;
    expect(summary.getAttribute('aria-label')).toBe('More actions');
    expect(summary.getAttribute('title')).toBe('More actions');
    expect(summary.querySelector('[data-lucide="ellipsis-vertical"]')).toBeTruthy();
    expect(more.querySelector('.event-preview__hide-event')).toBeTruthy();
    expect(more.querySelector('.event-preview__hide-calendar')).toBeTruthy();
  });

  it('mutes only the routine synced status, leaving an active operation status prominent', () => {
    const routine = renderEventPreview(detailFixture(eventFixture()), {}, { locale: 'pt-BR' });
    expect(routine.querySelector('.event-preview__sync--routine')?.textContent).toContain('Google Agenda');

    const pending = renderEventPreview(
      detailFixture(eventFixture()),
      {},
      { locale: 'pt-BR', operationState: 'sync_pending' },
    );
    expect(pending.querySelector('.event-preview__sync--routine')).toBeNull();
  });

  it('offers personal schedule controls without changing the event provider', () => {
    const hideEvent = vi.fn();
    const hideCalendar = vi.fn();
    const event = eventFixture({ title: 'Team appointment' });
    const preview = renderEventPreview(detailFixture(event), {
      onHideEvent: hideEvent,
      onHideCalendar: hideCalendar,
    }, { locale: 'en' });

    const hideEventButton = preview.querySelector<HTMLButtonElement>('.event-preview__hide-event')!;
    const hideCalendarButton = preview.querySelector<HTMLButtonElement>('.event-preview__hide-calendar')!;
    expect(hideEventButton.textContent).toBe('Hide this event in Jin');
    expect(hideCalendarButton.textContent).toBe('Hide all events from Família in Jin');
    hideEventButton.click();
    hideCalendarButton.click();

    expect(hideEvent).toHaveBeenCalledWith(event);
    expect(hideCalendar).toHaveBeenCalledWith(event);
  });

  it('only offers event hiding for a legacy Google event without a calendar route', () => {
    const preview = renderEventPreview(detailFixture(eventFixture({ sync_context: undefined })), {
      onHideEvent: vi.fn(),
      onHideCalendar: vi.fn(),
    }, { locale: 'en' });

    expect(preview.querySelector('.event-preview__hide-event')).toBeTruthy();
    expect(preview.querySelector('.event-preview__hide-calendar')).toBeNull();
  });

  it('uses the calendar name verbatim without repeating its suffix', () => {
    const preview = renderEventPreview(detailFixture(eventFixture({
      sync_context: {
        ...eventFixture().sync_context!,
        calendar_name: 'Team Calendar',
      },
    })), { onHideCalendar: vi.fn() }, { locale: 'en' });

    expect(preview.querySelector('.event-preview__hide-calendar')?.textContent)
      .toBe('Hide all events from Team Calendar in Jin');
  });
});
