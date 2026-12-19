/** DOM rendering for Jin's durable Notification Center. */

import type {
  AppConfigDto,
  CalendarInvitationNotificationDto,
  NotificationAction,
  NotificationItemDto,
  NotificationSourceErrorDto,
  TaskReminderNotificationDto,
} from '../../types/dto';
import { eventMessage, eventMessageFormat, resolveEventLocale } from '../events/locale';
import { eventTimeComparisonRows } from '../events/time_comparison';
import { bindNotificationActionMenus, renderNotificationActionSet } from './actions';
import { confirmExternalLink, normalizeExternalUrl } from '../ui/externalLinks';

export interface NotificationSourceErrorSummary {
  heading: string;
  detail: string;
}

export function notificationSourceErrorSummary(
  errors: NotificationSourceErrorDto[],
  total: number,
): NotificationSourceErrorSummary {
  const googleOnly = errors.length > 0
    && errors.every((error) => error.source_kind === 'calendar_invitation');
  const locale = resolveEventLocale();
  const heading = googleOnly
    ? locale === 'pt-BR'
      ? total === 1
        ? '1 evento do Google Agenda não pôde ser verificado.'
        : `${total} eventos do Google Agenda não puderam ser verificados.`
      : `${total} Google Calendar event${total === 1 ? '' : 's'} could not be checked.`
    : locale === 'pt-BR'
      ? total === 1
        ? '1 fonte de notificação não pôde ser atualizada.'
        : `${total} fontes de notificação não puderam ser atualizadas.`
      : `${total} notification source${total === 1 ? '' : 's'} could not be refreshed.`;
  const recovery = googleOnly
    ? locale === 'pt-BR' ? 'Sincronize o Google Agenda para atualizar os convites.' : 'Sync Google Calendar to refresh invitations.'
    : locale === 'pt-BR' ? 'Atualize as notificações para tentar novamente.' : 'Refresh notifications to try again.';
  return {
    heading,
    detail: `${recovery} ${locale === 'pt-BR' ? 'As outras notificações continuam disponíveis.' : 'Other notifications are still available.'}`,
  };
}

export interface NotificationRenderOptions {
  selectedId?: string | null;
  busyItemId?: string | null;
  pendingInvitationChoice?: 'allow' | 'maybe' | 'refuse' | null;
  timezones?: Pick<AppConfigDto, 'display_tz' | 'comparison_tzs'> | null;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name: string): HTMLElement {
  const node = element('i');
  node.dataset.lucide = name;
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function actionButton(label: string, action: string, className = 'btn-secondary'): HTMLButtonElement {
  const button = element('button', `${className} tap-target`, label);
  button.type = 'button';
  button.dataset.notificationAction = action;
  return button;
}

interface DefinitionPresentation {
  icon?: string;
  tone?: 'identity' | 'time' | 'place';
}

function appendDefinition(
  list: HTMLDListElement,
  label: string,
  value: string | null,
  presentation?: DefinitionPresentation,
): void {
  if (!value) return;
  const term = element('dt', 'notifications-metadata__label', label);
  const definition = element('dd', 'notifications-metadata__value', value);
  if (presentation) {
    term.classList.add('notifications-metadata__label--invitation');
    definition.classList.add('notifications-metadata__value--invitation');
    if (presentation.tone) {
      term.dataset.tone = presentation.tone;
      definition.dataset.tone = presentation.tone;
    }
    if (presentation.icon) term.prepend(icon(presentation.icon));
  }
  list.append(term, definition);
}

function appendLocation(list: HTMLDListElement, value: string | null): void {
  if (!value) return;
  const term = element('dt', 'notifications-metadata__label notifications-metadata__label--invitation', eventMessage('notificationLocation'));
  term.dataset.tone = 'place';
  term.prepend(icon('map-pin'));
  list.append(term);
  const destination = normalizeExternalUrl(value);
  if (!destination) {
    const definition = element('dd', 'notifications-metadata__value notifications-metadata__value--invitation', value);
    definition.dataset.tone = 'place';
    list.append(definition);
    return;
  }
  // This is deliberately a button, not an anchor. The global external-link
  // interceptor is intentionally scoped to Notes, so an href here could leak
  // through a middle click, context menu, drag, or native webview gesture.
  const hostname = new URL(destination).hostname.replace(/^www\./, '');
  const link = element('button', 'notifications-location-link');
  link.type = 'button';
  link.title = value;
  link.setAttribute('aria-label', `${eventMessage('notificationLocation')}: ${value}`);
  link.append(icon('link'), element('span', 'notifications-location-link__destination', hostname));
  link.addEventListener('click', () => {
    confirmExternalLink(destination, link);
  });
  const definition = element('dd', 'notifications-metadata__value notifications-metadata__value--invitation');
  definition.dataset.tone = 'place';
  definition.append(link);
  list.append(definition);
}

export function formatInstant(value: string, allDay = false): string {
  if (allDay && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    const calendarDate = new Date(Date.UTC(year, month - 1, day));
    return new Intl.DateTimeFormat(resolveEventLocale(), {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(calendarDate);
  }
  // Timed wall values without a Z/offset are not instants.  Keeping the
  // provider's displayed value is safer than silently assigning the browser
  // host timezone, particularly for legacy invitation payloads.
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return value;
  const instant = new Date(value);
  if (Number.isNaN(instant.valueOf())) return value;
  const options: Intl.DateTimeFormatOptions = allDay
    ? { dateStyle: 'medium' }
    : { dateStyle: 'medium', timeStyle: 'short' };
  return new Intl.DateTimeFormat(resolveEventLocale(), options).format(instant);
}

function requestedActionLabel(action: NotificationAction | null): string {
  const portuguese = resolveEventLocale() === 'pt-BR';
  switch (action) {
    case 'allow': return portuguese ? 'Aceitar' : 'Accept';
    case 'maybe': return portuguese ? 'Talvez' : 'Maybe';
    case 'refuse': return portuguese ? 'Recusar' : 'Decline';
    case 'complete_task': return portuguese ? 'Concluir' : 'Mark done';
    default: return portuguese ? 'Ação' : 'Action';
  }
}

/** Text-first state cues; every visual state remains understandable without color. */
export function notificationStateLabels(item: NotificationItemDto): string[] {
  const labels: string[] = [];
  if (!item.read_at) labels.push(eventMessage('notificationUnread'));
  if (item.status === 'action_pending') {
    labels.push(eventMessageFormat('notificationPendingSync', { action: requestedActionLabel(item.requested_action) }));
  }
  if (item.action_error) labels.push(eventMessageFormat('notificationFailed', { message: item.action_error.message }));
  if (item.status === 'superseded') labels.push(eventMessage('notificationSuperseded'));
  if (item.status === 'obsolete') labels.push(eventMessage('notificationUnavailable'));
  if (item.status === 'acted') labels.push(eventMessage('notificationCompleted'));
  if (item.capabilities.disabled_reason) {
    labels.push(eventMessageFormat('notificationDisabled', { reason: item.capabilities.disabled_reason }));
  }
  return labels;
}

function invitationComparisonRows(
  item: CalendarInvitationNotificationDto,
  timezones: NotificationRenderOptions['timezones'],
) {
  if (item.all_day || !timezones) return [];
  // The shared helper accepts only explicit instants.  Using the invitation's
  // raw values is therefore safe only for RFC3339 Z/offset forms; offsetless
  // wall values remain unavailable until core has resolved them.
  const explicitInstant = (value: string | null | undefined): string | undefined => (
    value && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : undefined
  );
  const startUtc = item.start_utc ?? explicitInstant(item.start);
  const endUtc = item.end_utc ?? explicitInstant(item.end);
  if (!startUtc || !endUtc) return [];
  return eventTimeComparisonRows({
    startUtc,
    endUtc,
    // A missing provider zone stays missing. UTC is an instant carrier, never
    // evidence that the organizer requested or used UTC.
    sourceTzid: item.timezone,
    displayTz: timezones.display_tz,
    comparisonTzs: timezones.comparison_tzs,
    locale: resolveEventLocale(),
  });
}

function invitationSourceZoneUnavailable(item: CalendarInvitationNotificationDto): string | null {
  if (item.all_day || item.timezone) return null;
  return resolveEventLocale() === 'pt-BR' ? 'Fuso horário original indisponível' : 'Original time zone unavailable';
}

function itemTime(item: NotificationItemDto, timezones: NotificationRenderOptions['timezones']): string {
  if (item.kind !== 'calendar_invitation') return formatInstant(item.scheduled_at);
  const primary = invitationComparisonRows(item, timezones)[0];
  return primary ? `${primary.start} – ${primary.end}` : formatInstant(item.start, item.all_day);
}

function itemKindLabel(item: NotificationItemDto): string {
  return item.kind === 'calendar_invitation'
    ? eventMessage('notificationInvitation')
    : eventMessage('notificationReminder');
}

function cueTone(label: string): 'unread' | 'pending' | 'error' | 'complete' | 'neutral' {
  const normalized = label.toLocaleLowerCase(resolveEventLocale());
  if (normalized.startsWith(eventMessage('notificationUnread').toLocaleLowerCase(resolveEventLocale()))) return 'unread';
  if (normalized.startsWith('pending') || normalized.startsWith('sincronização pendente')) return 'pending';
  if (normalized.startsWith('failed') || normalized.startsWith('falha') || normalized.startsWith('disabled') || normalized.startsWith('indisponível')) return 'error';
  if (normalized === eventMessage('notificationCompleted').toLocaleLowerCase(resolveEventLocale())) return 'complete';
  return 'neutral';
}

function appendStateCues(container: HTMLElement, item: NotificationItemDto, options: { compact?: boolean } = {}): void {
  for (const label of notificationStateLabels(item)) {
    if (options.compact && (item.action_error || item.status === 'action_pending')) continue;
    const failure = item.action_error && label === eventMessageFormat('notificationFailed', { message: item.action_error.message });
    const cue = element('span', 'notifications-state-cue', failure ? eventMessage('notificationSyncFailed') : label);
    if (failure) {
      cue.setAttribute('aria-label', label);
      // Keep the concise visual pill while retaining the exact provider
      // failure in the accessibility tree and in text-based diagnostics.
      cue.append(element('span', 'sr-only', `: ${label}`));
    }
    cue.dataset.tone = cueTone(label);
    container.append(cue);
  }
}

function comparisonLabel(row: ReturnType<typeof invitationComparisonRows>[number]): string {
  const city = row.timeZone.split('/').at(-1)?.replaceAll('_', ' ') || row.timeZone;
  return row.label === row.timeZone ? city : `${row.label} · ${city}`;
}

export function renderNotificationList(
  container: HTMLElement,
  items: NotificationItemDto[],
  options: NotificationRenderOptions = {},
): void {
  const list = element('ul', 'notifications-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', eventMessage('notificationCenter'));

  for (const item of items) {
    const selected = item.id === options.selectedId;
    const row = element('button', 'notifications-row');
    row.type = 'button';
    row.dataset.notificationSelect = item.id;
    row.dataset.notificationKind = item.kind;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(selected));
    if (selected) row.classList.add('notifications-row--selected');
    if (!item.read_at) row.classList.add('notifications-row--unread');

    const iconWrap = element('span', 'notifications-row__icon');
    iconWrap.append(icon(item.kind === 'calendar_invitation' ? 'calendar-days' : 'check-square'));
    const content = element('span', 'notifications-row__content');
    const heading = element('span', 'notifications-row__heading');
    if (!item.read_at) {
      const unread = element('span', 'notifications-row__unread-dot');
      unread.setAttribute('aria-hidden', 'true');
      heading.append(unread);
    }
    heading.append(element('span', 'notifications-row__title', item.title));
    heading.append(element('span', 'notifications-row__time', itemTime(item, options.timezones)));
    content.append(heading);
    content.append(element('span', 'notifications-row__kind', itemKindLabel(item)));
    row.append(iconWrap, content);

    const cues = element('span', 'notifications-state-cues');
    appendStateCues(cues, item);
    content.append(cues);

    const listItem = element('li', 'notifications-list__item');
    listItem.setAttribute('role', 'presentation');
    listItem.append(row);
    list.append(listItem);
  }

  container.replaceChildren(list);
}

function renderInvitationMetadata(
  item: CalendarInvitationNotificationDto,
  timezones: NotificationRenderOptions['timezones'],
): HTMLElement {
  const overview = element('section', 'notification-invitation-overview');
  overview.setAttribute('aria-label', itemKindLabel(item));
  const rows = invitationComparisonRows(item, timezones);
  const primary = rows[0];
  const time = element('div', 'notifications-time-summary');
  const timeLabel = element('p', 'notifications-time-summary__label', primary?.label ?? eventMessage('notificationWhen'));
  const timeValue = element(
    'p',
    'notifications-time-summary__value',
    primary ? `${primary.start} – ${primary.end}` : `${formatInstant(item.start, item.all_day)} – ${formatInstant(item.end, item.all_day)}`,
  );
  if (primary) timeValue.setAttribute('aria-label', primary.ariaLabel);
  time.append(timeLabel, timeValue);
  overview.append(time);

  const metadata = element('dl', 'notifications-metadata');
  const organizer = item.organizer_name && item.organizer_email
    ? `${item.organizer_name} (${item.organizer_email})`
    : item.organizer_name ?? item.organizer_email ?? eventMessage('notificationUnknownOrganizer');
  appendDefinition(metadata, eventMessage('notificationOrganizer'), organizer, { icon: 'user-round', tone: 'identity' });
  appendDefinition(metadata, eventMessage('notificationAccount'), `${item.account_alias} · ${item.calendar_name}`, { icon: 'calendar', tone: 'identity' });
  if (rows.length > 1) {
    for (const row of rows.slice(1)) {
      const label = comparisonLabel(row);
      appendDefinition(metadata, label, row.compactRange, { icon: 'clock-3', tone: 'time' });
      metadata.lastElementChild?.setAttribute('aria-label', row.ariaLabel);
    }
  }
  const missingSourceZone = invitationSourceZoneUnavailable(item);
  if (missingSourceZone) appendDefinition(metadata, eventMessage('notificationTimeZone'), missingSourceZone, { icon: 'clock-3', tone: 'time' });
  appendLocation(metadata, item.location);
  overview.append(metadata);
  return overview;
}

function renderTaskBody(item: TaskReminderNotificationDto, busy: boolean): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const metadata = element('dl', 'notifications-metadata');
  appendDefinition(metadata, eventMessage('notificationScheduled'), formatInstant(item.scheduled_at));
  appendDefinition(metadata, eventMessage('notificationList'), item.list_name);
  appendDefinition(metadata, eventMessage('notificationProject'), item.project_name);
  fragment.append(metadata);

  const actions = element('div', 'notifications-source-actions');
  const open = actionButton(eventMessage('notificationOpenTask'), 'open-task', 'notifications-source-action');
  open.prepend(icon('file-text'));
  open.disabled = !item.capabilities.can_open_source;
  actions.append(open);
  const complete = actionButton(eventMessage('notificationMarkDone'), 'complete-task', 'btn-primary notifications-source-action');
  complete.prepend(icon('check-square'));
  complete.disabled = busy || item.status !== 'active' || !item.capabilities.can_complete_task;
  actions.append(complete);
  fragment.append(actions);
  return fragment;
}

export function renderNotificationDetail(
  container: HTMLElement,
  item: NotificationItemDto | null,
  options: NotificationRenderOptions = {},
): void {
  if (!item) {
    const empty = element('div', 'notifications-detail-empty');
    empty.setAttribute('role', 'status');
    empty.setAttribute('aria-live', 'polite');
    empty.append(icon('inbox'));
    empty.append(element('p', undefined, eventMessage('notificationChoose')));
    container.replaceChildren(empty);
    return;
  }

  const busy = options.busyItemId === item.id;
  const mutationsLocked = options.busyItemId != null;
  const article = element('article', 'notifications-detail');
  article.dataset.notificationItemId = item.id;
  article.setAttribute('aria-busy', String(busy));

  const back = actionButton(eventMessage('notificationBack'), 'back', 'notifications-back');
  back.prepend(icon('arrow-left'));
  article.append(back);

  const heading = element('div', 'notifications-detail__heading');
  const kindRow = element('div', 'notifications-detail__kind-row');
  const kind = element('p', 'notifications-detail__kind', itemKindLabel(item));
  kindRow.append(kind);
  const cues = element('div', 'notifications-state-cues notifications-state-cues--header');
  cues.setAttribute('aria-label', eventMessage('notificationStatus'));
  appendStateCues(cues, item, { compact: true });
  kindRow.append(cues);
  const title = element('h2', 'notifications-detail__title', item.title);
  title.tabIndex = -1;
  title.dataset.notificationDetailHeading = '';
  heading.append(kindRow, title);
  article.append(heading);

  if (item.kind === 'calendar_invitation') {
    article.append(renderInvitationMetadata(item, options.timezones));
    const source = actionButton(eventMessage('notificationViewEvent'), 'open-event', 'notifications-source-action');
    source.prepend(icon('calendar-days'));
    source.disabled = !item.capabilities.can_open_source;
    const sourceActions = element('div', 'notifications-source-actions');
    sourceActions.append(source);
    heading.append(sourceActions);
  } else {
    article.append(renderTaskBody(item, mutationsLocked));
  }

  if (item.action_error) {
    const error = element('p', 'notifications-action-error jin-status-message', eventMessageFormat('notificationFailed', { message: item.action_error.message }));
    error.dataset.state = 'error';
    error.setAttribute('role', 'status');
    article.append(error);
  }
  const actionSurfaces = renderNotificationActionSet(item, {
    busyItemId: options.busyItemId,
    pendingInvitationChoice: options.pendingInvitationChoice,
    mutationsLocked,
  });
  if (item.kind === 'calendar_invitation') actionSurfaces.classList.add('notification-action-surfaces--invitation');
  article.append(actionSurfaces);
  container.replaceChildren(article);
  bindNotificationActionMenus(container);
}
