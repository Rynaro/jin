/**
 * Shared Event Preview presenter — pure DOM from EventDetailDto + callbacks.
 * Never fetches or mutates; callers own data and actions.
 */

import type { EventAttendeeDto, EventDetailDto, EventDto, EventOrganizerDto } from '../../types/dto';
import {
  applyCalendarColor,
  calendarMembershipIdentity,
  calendarProvenanceLabel,
} from '../calendar/colors';
import {
  eventMessage,
  eventMessageFormat,
  resolveEventLocale,
  type EventLocaleKey,
} from './locale';
import { formatEventDate, formatEventTime, isGoogleWorkingLocation } from './transform';
import type { EventOperationState } from './operation_state';
import { eventRemovalLabels } from './removal';
import { syncContextStatusCopy } from './status_copy';
import { hasSimpleEventDescriptionMarkup, renderSafeEventDescription } from './rich_description';

export interface EventPreviewCallbacks {
  onEdit?: () => void;
  /** The host owns confirmation and mutation. Preview only exposes the action. */
  onRemove?: (invoker: HTMLButtonElement) => void;
  onOpenFullDetails?: (eventId: string) => void;
  onJoin?: (href: string) => void;
  onCreatePrepNote?: () => void;
  onNavigate?: (kind: 'notes' | 'tasks' | 'events', id: string) => void;
  /** Personal display preference only. It never changes the event provider. */
  onHideEvent?: (event: EventDto) => void;
  /** Personal display preference only. It never changes the event provider. */
  onHideCalendar?: (event: EventDto) => void;
}

export interface EventPreviewContext {
  locale?: EventLocaleKey;
  operationState?: EventOperationState;
  calendarName?: string;
  accountAlias?: string;
  statusMessage?: string | null;
  /** Stable projection reason when temporal move/resize is unavailable (AC-055). */
  temporalDisabledReason?: string | null;
  /** Calendar's already-resolved viewer-clock values; never used for editing. */
  displayTime?: {
    start: string;
    end: string;
    timeZone: string;
  } | null;
}

function safeHttpsHref(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return url.href;
  } catch {
    return null;
  }
  return null;
}

function joinHrefFor(event: EventDto): string | null {
  const fromHangout = safeHttpsHref(event.hangout_link);
  if (fromHangout) return fromHangout;
  const entries = event.conference_data?.entryPoints ?? [];
  for (const entry of entries) {
    const href = safeHttpsHref(entry.uri);
    if (href) return href;
  }
  return null;
}

function meetIsPending(event: EventDto): boolean {
  const data = event.conference_data;
  if (!data) return false;
  if (data.pendingCreateRequest) return true;
  return data.createRequest?.status?.statusCode === 'pending';
}

function provenanceCopy(event: EventDto, locale: EventLocaleKey): string {
  return calendarProvenanceLabel(event, {
    createdInJin: eventMessage('createdInJin', locale),
    sourceGoogle: eventMessage('sourceGoogle', locale),
    sourceJin: eventMessage('sourceJin', locale),
  });
}

function normalizedIdentity(value: string | null | undefined): string {
  return value?.trim().toLocaleLowerCase() ?? '';
}

function usesProviderDescriptionMarkup(event: EventDto): boolean {
  const source = event.source.trim().toLocaleLowerCase();
  const authority = event.authority.trim().toLocaleLowerCase();
  return source !== 'jin' || (authority !== 'jin' && authority !== 'local');
}

function attendeeResponseLabel(status: string | undefined, locale: EventLocaleKey): string {
  switch (status) {
    case 'accepted': return eventMessage('responseAccepted', locale);
    case 'tentative': return eventMessage('responseTentative', locale);
    case 'declined': return eventMessage('responseDeclined', locale);
    case 'needsAction': return eventMessage('responseNeedsAction', locale);
    default: return status?.trim() ?? '';
  }
}

function attendeeIdentity(identity: EventOrganizerDto, locale: EventLocaleKey): {
  primary: string;
  secondary: string | null;
  initial: string;
} {
  const displayName = identity.displayName?.trim();
  const email = identity.email?.trim();
  const primary = displayName || email || eventMessage('guest', locale);
  const secondary = displayName && email && displayName !== email ? email : null;
  const nameParts = displayName?.split(/\s+/).filter(Boolean) ?? [];
  const initial = nameParts.length > 1
    ? `${nameParts[0].charAt(0)}${nameParts.at(-1)?.charAt(0) ?? ''}`
    : primary.charAt(0);
  return { primary, secondary, initial: initial.toLocaleUpperCase() || '?' };
}

function appendEmailWithNaturalBreak(node: HTMLElement, value: string): void {
  const at = value.indexOf('@');
  if (at < 0) {
    node.textContent = value;
    return;
  }
  node.append(value.slice(0, at + 1), document.createElement('wbr'), value.slice(at + 1));
}

/** Shared participant row for event surfaces. */
export function buildEventParticipantRow(
  attendee: EventAttendeeDto | EventOrganizerDto,
  locale: EventLocaleKey,
  organizer = false,
): HTMLLIElement {
  const item = document.createElement('li');
  item.className = 'event-preview__guest';
  if (organizer) item.classList.add('event-preview__guest--organizer');

  const identity = attendeeIdentity(attendee, locale);
  item.dataset.identity = identity.secondary ? 'name-email' : 'email';
  const avatar = document.createElement('span');
  avatar.className = 'event-preview__guest-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = identity.initial;

  const copy = document.createElement('span');
  copy.className = 'event-preview__guest-copy';
  const primary = document.createElement('span');
  primary.className = 'event-preview__guest-name';
  if (identity.secondary) primary.textContent = identity.primary;
  else appendEmailWithNaturalBreak(primary, identity.primary);
  copy.appendChild(primary);
  if (identity.secondary) {
    const secondary = document.createElement('span');
    secondary.className = 'event-preview__guest-email';
    appendEmailWithNaturalBreak(secondary, identity.secondary);
    copy.appendChild(secondary);
  }
  item.append(avatar, copy);

  const response = organizer
    ? 'organizer'
    : ('responseStatus' in attendee && typeof attendee.responseStatus === 'string' && attendee.responseStatus.trim()
      ? attendee.responseStatus
      : null);
  if (response) {
    const label = organizer ? eventMessage('organizer', locale) : attendeeResponseLabel(response, locale);
    const status = document.createElement('span');
    status.className = organizer ? 'event-preview__guest-role' : 'event-preview__guest-status';
    status.dataset.response = response;
    status.title = label;
    const glyph = document.createElement('i');
    glyph.className = 'event-preview__guest-status-icon';
    glyph.setAttribute('aria-hidden', 'true');
    glyph.dataset.lucide = response === 'accepted' ? 'circle-check'
      : response === 'tentative' ? 'circle-help'
        : response === 'declined' ? 'circle-x'
          : response === 'needsAction' ? 'clock-3' : 'star';
    const statusLabel = document.createElement('span');
    statusLabel.className = 'event-preview__guest-status-label';
    statusLabel.textContent = label;
    status.append(glyph, statusLabel);
    item.appendChild(status);
  }
  return item;
}

function compactZoneName(timeZone: string): string {
  return timeZone.split('/').at(-1)?.replaceAll('_', ' ') || timeZone;
}

/** Render shared Preview DOM. */
export function renderEventPreview(
  detail: EventDetailDto,
  callbacks: EventPreviewCallbacks = {},
  context: EventPreviewContext = {},
): HTMLElement {
  const locale = context.locale ?? resolveEventLocale();
  const event = detail.event;
  const root = document.createElement('article');
  root.className = 'event-preview';
  root.dataset.companionFocus = 'preview-root';

  // 1. Calendar color / name / account alias; provenance secondary
  const membership = calendarMembershipIdentity(event, eventMessage('jinCalendarName', locale));
  const identity = document.createElement('div');
  identity.className = 'event-preview__identity';

  const swatch = document.createElement('span');
  swatch.className = 'event-preview__color';
  swatch.setAttribute('aria-hidden', 'true');
  applyCalendarColor(swatch, membership.color);
  identity.appendChild(swatch);

  const identityText = document.createElement('div');
  identityText.className = 'event-preview__identity-text';

  const calendarName = context.calendarName ?? membership.label;
  const identityPrimary = document.createElement('p');
  identityPrimary.className = 'event-preview__identity-primary';
  const nameEl = document.createElement('span');
  nameEl.className = 'event-preview__calendar-name';
  nameEl.textContent = calendarName;
  identityPrimary.appendChild(nameEl);

  const alias = context.accountAlias ?? membership.accountAlias;
  if (alias && alias !== calendarName) {
    const aliasEl = document.createElement('span');
    aliasEl.className = 'event-preview__account-alias text-footnote';
    aliasEl.textContent = alias;
    identityPrimary.append(' · ', aliasEl);
  }
  identityText.appendChild(identityPrimary);

  const provenance = document.createElement('p');
  provenance.className = 'event-preview__provenance text-footnote color-secondary';
  provenance.textContent = provenanceCopy(event, locale);
  identityText.appendChild(provenance);

  identity.appendChild(identityText);

  const header = document.createElement('header');
  header.className = 'event-preview__header';

  // Title and time lead the compact inspector; calendar identity follows once.
  const title = document.createElement('h2');
  title.className = 'event-preview__title';
  title.textContent = event.title || eventMessage('eventTitle', locale);
  title.dataset.companionFocus = 'preview-title';
  header.appendChild(title);

  if (isGoogleWorkingLocation(event)) {
    const kind = document.createElement('span');
    kind.className = 'event-preview__kind event-preview__kind--working-location jin-badge';
    kind.textContent = eventMessage('workingLocation', locale);
    header.appendChild(kind);
  }

  const when = document.createElement('div');
  when.className = 'event-preview__when';
  const display = context.displayTime;
  const start = display?.start ?? event.start;
  const end = display?.end ?? event.end;
  const datePart = formatEventDate(start, event.is_all_day, display?.timeZone ?? event.start_tzid, locale);
  const timePart = formatEventTime(
    start,
    end,
    event.is_all_day,
    event.floating,
    display?.timeZone ?? event.start_tzid,
    locale,
  );
  const date = document.createElement('span');
  date.className = 'event-preview__date';
  date.textContent = datePart;
  const time = document.createElement('span');
  time.className = 'event-preview__time';
  time.textContent = timePart;
  when.append(date, time);
  if (!event.is_all_day && !event.floating && display) {
    const viewerZone = document.createElement('span');
    viewerZone.className = 'event-preview__zone';
    const sameZone = event.start_tzid === display.timeZone;
    const label = locale === 'pt-BR' ? 'Seu horário' : 'Your time';
    const accessibleLabel = sameZone
      ? (locale === 'pt-BR' ? 'Seu horário · Horário do evento' : 'Your time · Event time')
      : label;
    viewerZone.textContent = `${label} · ${compactZoneName(display.timeZone)}`;
    viewerZone.title = display.timeZone;
    viewerZone.setAttribute('aria-label', `${accessibleLabel}: ${display.timeZone}`);
    when.append(viewerZone);
  }
  if (!event.is_all_day && !event.floating && event.start_tzid && event.start_tzid !== display?.timeZone) {
    const zone = document.createElement('span');
    zone.className = 'event-preview__zone';
    const label = display
      ? (locale === 'pt-BR' ? 'Horário do evento' : 'Event time')
      : '';
    zone.textContent = label ? `${label} · ${compactZoneName(event.start_tzid)}` : compactZoneName(event.start_tzid);
    zone.title = event.start_tzid;
    zone.setAttribute('aria-label', label ? `${label}: ${event.start_tzid}` : event.start_tzid);
    when.append(zone);
  }
  // Filled by the companion after core resolves canonical instants. It sits
  // below the primary action so local time remains the first time shown.
  const comparison = document.createElement('div');
  comparison.className = 'event-preview__time-comparison';
  comparison.dataset.eventTimeComparisonRegion = 'true';
  // Identity follows the human-readable title and time, but remains close
  // enough to establish where the event came from without becoming a panel.
  header.append(identity, title, when);
  root.appendChild(header);

  if (context.temporalDisabledReason) {
    const reason = document.createElement('p');
    reason.className = 'event-preview__temporal-disabled text-footnote';
    reason.dataset.companionFocus = 'preview-temporal-disabled';
    const key =
      context.temporalDisabledReason === 'ambiguous_wall_time'
        ? 'temporalDisabledAmbiguous'
        : context.temporalDisabledReason === 'unresolvable_local_time'
          ? 'temporalDisabledUnresolvable'
          : context.temporalDisabledReason === 'invalid_timezone'
            ? 'temporalDisabledInvalidTz'
            : null;
    reason.textContent = key
      ? eventMessage(key, locale)
      : context.temporalDisabledReason;
    root.appendChild(reason);
  }

  // 3. Primary action: Join if real link, else Edit if can_edit; no fake disabled button
  const actions = document.createElement('div');
  actions.className = 'event-preview__actions';

  const pendingMeet = meetIsPending(event);
  const href = pendingMeet ? null : joinHrefFor(event);

  if (pendingMeet) {
    const pending = document.createElement('p');
    pending.className = 'event-preview__meet-pending text-footnote';
    pending.textContent = eventMessage('meetBeingCreated', locale);
    actions.appendChild(pending);
  } else if (href) {
    const join = document.createElement('a');
    join.className = 'btn-primary tap-target event-preview__join';
    join.href = href;
    join.target = '_blank';
    join.rel = 'noopener noreferrer';
    join.textContent = eventMessage('joinMeeting', locale);
    join.dataset.companionFocus = 'preview-join';
    join.addEventListener('click', () => callbacks.onJoin?.(href));
    actions.appendChild(join);
  } else if (detail.capabilities.can_edit && callbacks.onEdit) {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn-primary tap-target event-preview__edit';
    edit.textContent = eventMessage('edit', locale);
    edit.dataset.companionFocus = 'preview-edit';
    edit.addEventListener('click', () => callbacks.onEdit?.());
    actions.appendChild(edit);
  }

  let removeAction: HTMLButtonElement | null = null;
  if (detail.capabilities.can_delete && callbacks.onRemove) {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn-secondary tap-target event-preview__remove';
    remove.textContent = eventRemovalLabels(detail, locale).confirmLabel;
    remove.dataset.companionFocus = 'preview-remove';
    remove.addEventListener('click', () => callbacks.onRemove?.(remove));
    removeAction = remove;
  }

  if (actions.childNodes.length) root.appendChild(actions);
  root.appendChild(comparison);

  // Meeting notes belong beside the one primary action, where they are useful
  // before participants and related context. The callback remains unchanged.
  let createPrep: HTMLButtonElement | null = null;
  if (callbacks.onCreatePrepNote) {
    createPrep = document.createElement('button');
    createPrep.type = 'button';
    createPrep.className = 'btn-secondary tap-target event-preview__new-prep';
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', 'file-text');
    icon.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = eventMessage('newPrepNote', locale);
    createPrep.append(icon, label);
    createPrep.addEventListener('click', callbacks.onCreatePrepNote);
    if (actions.childNodes.length) actions.appendChild(createPrep);
    else root.appendChild(createPrep);
  }

  // 4. Location and description
  if (event.location) {
    const location = document.createElement('p');
    location.className = 'event-preview__location';
    location.textContent = event.location;
    root.appendChild(location);
  }
  if (event.description) {
    const description = document.createElement('div');
    description.className = 'event-preview__description';
    if (usesProviderDescriptionMarkup(event) && hasSimpleEventDescriptionMarkup(event.description)) {
      description.classList.add('event-preview__description--rich');
      description.appendChild(renderSafeEventDescription(event.description));
    } else {
      description.textContent = event.description;
    }
    root.appendChild(description);
  }

  // 5. Guests
  const attendees = (event.attendees ?? []).filter(attendee =>
    attendee.self !== true && attendee.resource !== true && attendee.organizer !== true,
  );
  const organizerName = event.organizer?.displayName ?? event.organizer?.email;
  const organizerMatchesCalendar = normalizedIdentity(organizerName) === normalizedIdentity(calendarName);
  const meaningfulOrganizer = Boolean(organizerName && !organizerMatchesCalendar);
  if (attendees.length > 0 || meaningfulOrganizer || event.attendees_omitted) {
    const guests = document.createElement('details');
    guests.className = 'event-preview__guests';
    const heading = document.createElement('summary');
    heading.className = 'event-preview__section-title';
    const attendeeCount = attendees.length > 0 ? ` · ${attendees.length}${event.attendees_omitted ? '+' : ''}` : '';
    heading.textContent = `${eventMessage('attendees', locale)}${attendeeCount}`;
    const chevron = document.createElement('span');
    chevron.className = 'jin-chevron jin-chevron--disclosure';
    chevron.dataset.direction = 'right';
    chevron.setAttribute('aria-hidden', 'true');
    heading.append(chevron);
    guests.appendChild(heading);
    const guestBody = document.createElement('div');
    guestBody.className = 'event-preview__guests-body';
    if (meaningfulOrganizer) {
      const organizerList = document.createElement('ul');
      organizerList.className = 'event-preview__guest-list event-preview__guest-list--organizer';
      organizerList.setAttribute('role', 'list');
      organizerList.appendChild(buildEventParticipantRow(event.organizer!, locale, true));
      guestBody.appendChild(organizerList);
    }
    if (attendees.length > 0) {
      const list = document.createElement('ul');
      list.className = 'event-preview__guest-list';
      list.setAttribute('role', 'list');
      for (const guest of attendees) {
        list.appendChild(buildEventParticipantRow(guest, locale));
      }
      guestBody.appendChild(list);
    }
    if (event.attendees_omitted) {
      const limited = document.createElement('p');
      limited.className = 'event-preview__attendees-limited text-footnote';
      limited.textContent = eventMessage('attendeeListLimited', locale);
      guestBody.appendChild(limited);
    }
    guests.appendChild(guestBody);
    root.appendChild(guests);
  }

  // 6. Meet state (when not already shown as pending primary)
  if (!pendingMeet && event.conference_data && !href) {
    const meet = document.createElement('p');
    meet.className = 'event-preview__meet text-footnote';
    meet.textContent = event.conference_data.conferenceSolution?.name
      ?? eventMessage('conferencing', locale);
    root.appendChild(meet);
  }

  // 7. Linked task / backlinks
  const task = detail.capabilities.originating_task;
  if (task) {
    const taskEl = document.createElement('p');
    taskEl.className = 'event-preview__task text-footnote';
    const openTask = document.createElement('button');
    openTask.type = 'button';
    openTask.className = 'btn-secondary';
    openTask.textContent = `${eventMessage('originTask', locale)}: ${task.title}`;
    openTask.addEventListener('click', () => callbacks.onNavigate?.('tasks', task.id));
    if (callbacks.onNavigate) taskEl.append(openTask);
    else taskEl.textContent = `${eventMessage('originTask', locale)}: ${task.title}`;
    root.appendChild(taskEl);
  }
  if (event.backlinks?.length) {
    const links = document.createElement('ul');
    links.className = 'event-preview__backlinks';
    for (const link of event.backlinks) {
      const item = document.createElement('li');
      const kind = link.source_kind.toLowerCase();
      const route = kind === 'note' ? 'notes' : kind === 'task' ? 'tasks' : kind === 'event' ? 'events' : null;
      if (route && callbacks.onNavigate) {
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'btn-secondary';
        open.textContent = link.label || link.source_id;
        open.addEventListener('click', () => callbacks.onNavigate?.(route, link.source_id));
        item.append(open);
      } else item.textContent = link.label || link.source_id;
      links.appendChild(item);
    }
    root.appendChild(links);
  }

  let secondaryActions: HTMLElement | null = null;
  const appendSecondaryAction = (action: HTMLButtonElement): void => {
    if (!secondaryActions) {
      secondaryActions = document.createElement('div');
      secondaryActions.className = 'event-preview__secondary-actions';
    }
    secondaryActions.appendChild(action);
  };

  if (removeAction) appendSecondaryAction(removeAction);

  let moreActions: HTMLDetailsElement | null = null;
  const appendMoreAction = (action: HTMLButtonElement): void => {
    if (!moreActions) {
      moreActions = document.createElement('details');
      moreActions.className = 'event-preview__more-actions';
      const summary = document.createElement('summary');
      summary.className = 'event-preview__more-summary';
      summary.title = eventMessage('moreActions', locale);
      summary.setAttribute('aria-label', eventMessage('moreActions', locale));
      const icon = document.createElement('i');
      icon.setAttribute('data-lucide', 'ellipsis-vertical');
      icon.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'sr-only';
      label.textContent = eventMessage('moreActions', locale);
      summary.append(icon, label);
      moreActions.appendChild(summary);
    }
    moreActions.appendChild(action);
  };

  if (callbacks.onHideEvent) {
    const hideEvent = document.createElement('button');
    hideEvent.type = 'button';
    hideEvent.className = 'btn-secondary event-preview__hide-event';
    hideEvent.textContent = eventMessage('hideThisEvent', locale);
    hideEvent.dataset.companionFocus = 'preview-hide-event';
    hideEvent.addEventListener('click', () => callbacks.onHideEvent?.(event));
    appendMoreAction(hideEvent);
  }

  // Unscoped legacy Google mirrors have no calendar identity. Hiding that
  // ambiguous source would make an unrelated calendar choice look precise.
  if (callbacks.onHideCalendar && (event.source !== 'google' || event.sync_context?.provider === 'google')) {
    const hideCalendar = document.createElement('button');
    hideCalendar.type = 'button';
    hideCalendar.className = 'btn-secondary event-preview__hide-calendar';
    const calendarName = calendarMembershipIdentity(event, eventMessage('jinCalendarName', locale)).label;
    hideCalendar.textContent = eventMessageFormat('hideCalendar', { calendar: calendarName }, locale);
    hideCalendar.dataset.companionFocus = 'preview-hide-calendar';
    hideCalendar.addEventListener('click', () => callbacks.onHideCalendar?.(event));
    appendMoreAction(hideCalendar);
  }

  // 8. Concise sync status
  const syncCopy = syncContextStatusCopy(event, locale, context.operationState, context.statusMessage);
  if (syncCopy) {
    const sync = document.createElement('p');
    sync.className = 'event-preview__sync text-footnote';
    // A confirmed provider sync is reassuring context, not an action or warning.
    // Keep other operation and caller-provided statuses at their normal contrast.
    if (!context.operationState && !context.statusMessage && event.sync_context?.state === 'synced') {
      sync.classList.add('event-preview__sync--routine');
    }
    sync.textContent = syncCopy;
    root.appendChild(sync);
  }

  // 9. Open full details
  if (callbacks.onOpenFullDetails) {
    const openFull = document.createElement('button');
    openFull.type = 'button';
    openFull.className = 'btn-secondary tap-target event-preview__open-full';
    const icon = document.createElement('span');
    icon.className = 'jin-chevron jin-chevron--navigation';
    icon.dataset.direction = 'right';
    icon.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = eventMessage('openFullDetails', locale);
    openFull.append(icon, label);
    openFull.dataset.companionFocus = 'preview-open-full';
    openFull.addEventListener('click', () => {
      callbacks.onOpenFullDetails?.(event.id);
    });
    appendSecondaryAction(openFull);
  }

  if (secondaryActions || moreActions) {
    const footer = document.createElement('div');
    footer.className = 'event-preview__footer-actions';
    if (secondaryActions) footer.appendChild(secondaryActions);
    if (moreActions) footer.appendChild(moreActions);
    root.appendChild(footer);
  }

  return root;
}
