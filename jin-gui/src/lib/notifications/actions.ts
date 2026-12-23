/**
 * Notification action surface.  It deliberately emits the durable action
 * identifiers handled by NotificationsController; this module owns only the
 * accessible presentation and local disclosure behaviour.
 */

import type { CalendarInvitationNotificationDto, NotificationItemDto } from '../../types/dto';
import { resolveEventLocale } from '../events/locale';

type InvitationChoice = 'allow' | 'maybe' | 'refuse';

export interface NotificationActionSetOptions {
  busyItemId?: string | null;
  pendingInvitationChoice?: InvitationChoice | null;
  mutationsLocked?: boolean;
}

type Copy = {
  actions: string;
  response: string;
  currentResponse: string;
  accept: string;
  maybe: string;
  decline: string;
  sending: string;
  queued: string;
  unavailable: string;
  markRead: string;
  markUnread: string;
  snooze: string;
  oneHour: string;
  tomorrow: string;
  custom: string;
  dismiss: string;
  retry: string;
};

function copy(): Copy {
  return resolveEventLocale() === 'pt-BR'
    ? {
      actions: 'Ações da notificação', response: 'Responder', currentResponse: 'Resposta atual',
      accept: 'Aceitar', maybe: 'Talvez', decline: 'Recusar', sending: 'Enviando sua resposta ao Google Agenda.',
      queued: 'Resposta aguardando confirmação do Google Agenda.', unavailable: 'Resposta indisponível',
      markRead: 'Marcar como lida', markUnread: 'Marcar como não lida', snooze: 'Adiar',
      oneHour: 'Por 1 hora', tomorrow: 'Até amanhã de manhã', custom: 'Escolher data e hora',
      dismiss: 'Dispensar', retry: 'Tentar novamente',
    }
    : {
      actions: 'Notification actions', response: 'Respond', currentResponse: 'Current response',
      accept: 'Accept', maybe: 'Maybe', decline: 'Decline', sending: 'Sending your response to Google Calendar.',
      queued: 'Response is awaiting Google Calendar confirmation.', unavailable: 'Response unavailable',
      markRead: 'Mark read', markUnread: 'Mark unread', snooze: 'Snooze',
      oneHour: 'Defer 1 hour', tomorrow: 'Defer until tomorrow morning', custom: 'Choose date and time',
      dismiss: 'Dismiss', retry: 'Retry',
    };
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function icon(name: string): HTMLElement {
  const element = node('i');
  element.dataset.lucide = name;
  element.setAttribute('aria-hidden', 'true');
  return element;
}

function actionButton(label: string, action: string, tone = 'quiet', iconName?: string): HTMLButtonElement {
  const button = node('button', `notification-action notification-action--${tone} tap-target`);
  button.type = 'button';
  button.dataset.notificationAction = action;
  if (iconName) button.append(icon(iconName));
  button.append(node('span', 'notification-action__label jin-control__label', label));
  return button;
}

function responseLabel(response: string): string {
  switch (response) {
    case 'accepted': return resolveEventLocale() === 'pt-BR' ? 'Aceito' : 'Accepted';
    case 'tentative': return resolveEventLocale() === 'pt-BR' ? 'Talvez' : 'Maybe';
    case 'declined': return resolveEventLocale() === 'pt-BR' ? 'Recusado' : 'Declined';
    case 'needsAction': return resolveEventLocale() === 'pt-BR' ? 'Aguardando sua resposta' : 'Awaiting your response';
    default: return response;
  }
}

function requestedResponse(item: CalendarInvitationNotificationDto, options: NotificationActionSetOptions): string | null {
  const choice = options.busyItemId === item.id
    ? options.pendingInvitationChoice
    : item.status === 'action_pending' ? item.requested_action : null;
  return choice === 'allow' ? 'accepted' : choice === 'maybe' ? 'tentative' : choice === 'refuse' ? 'declined' : null;
}

function invitationActions(item: CalendarInvitationNotificationDto, options: NotificationActionSetOptions): HTMLElement {
  const labels = copy();
  const section = node('section', 'notification-rsvp invitation-response');
  const responseState = options.busyItemId === item.id ? 'sending'
    : item.status === 'action_pending' ? 'queued'
      : item.provider_response_status === 'needsAction' ? 'idle' : 'confirmed';
  section.dataset.responseState = responseState;
  section.setAttribute('aria-labelledby', 'notification-rsvp-heading');
  const heading = node('h3', 'notification-action-set__heading', labels.response);
  heading.id = 'notification-rsvp-heading';
  section.append(heading);

  const busy = options.busyItemId === item.id || item.status === 'action_pending';
  const requested = requestedResponse(item, options);
  const available = !options.mutationsLocked && item.status === 'active' && item.capabilities.can_respond;
  const group = node('div', 'notification-rsvp__choices');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', resolveEventLocale() === 'pt-BR' ? 'Resposta do convite' : 'Invitation response');
  group.setAttribute('aria-busy', String(busy));
  const choices: Array<[InvitationChoice, string, string, string]> = [
    ['allow', labels.accept, 'accepted', 'circle-check'],
    ['maybe', labels.maybe, 'tentative', 'circle-help'],
    ['refuse', labels.decline, 'declined', 'circle-x'],
  ];
  for (const [choice, label, response, iconName] of choices) {
    const button = actionButton(label, `respond-${choice}`, `rsvp-${choice}`, iconName);
    const selected = requested === response || (!busy && item.provider_response_status === response);
    button.setAttribute('aria-pressed', String(selected));
    button.disabled = !available || busy;
    if (item.capabilities.recurrence_scopes.length > 1) button.dataset.requiresScope = 'true';
    group.append(button);
  }
  section.append(group);

  const state = node('p', 'notification-rsvp__state');
  state.setAttribute('role', 'status');
  state.setAttribute('aria-live', 'polite');
  if (options.busyItemId === item.id && requested) {
    const requestedLabel = responseLabel(requested).toLowerCase();
    state.textContent = resolveEventLocale() === 'pt-BR'
      ? `Enviando sua resposta (${requestedLabel}) ao Google Agenda. Aguardando confirmação.`
      : `Sending your ${requestedLabel === 'accepted' ? 'acceptance' : requestedLabel === 'maybe' ? 'Maybe response' : 'decline'} to Google Calendar. Awaiting confirmation.`;
  } else if (item.status === 'action_pending' && requested) {
    state.textContent = resolveEventLocale() === 'pt-BR'
      ? `Resposta na fila: ${responseLabel(requested)}. Aguardando confirmação do Google Agenda.`
      : `Response queued: ${responseLabel(requested)}. Awaiting Google confirmation.`;
  }
  else if (item.capabilities.disabled_reason) state.textContent = `${labels.unavailable}: ${item.capabilities.disabled_reason}`;
  else if (item.provider_response_status === 'needsAction') {
    state.textContent = resolveEventLocale() === 'pt-BR'
      ? 'Sua resposta ainda é necessária.'
      : 'Your response is still needed.';
  } else state.textContent = `${labels.currentResponse}: ${responseLabel(item.provider_response_status)}.`;
  section.append(state);

  if (item.capabilities.recurrence_scopes.length === 1 && item.capabilities.recurrence_scopes[0] === 'entire_series') {
    section.append(node('p', 'notification-rsvp__scope invitation-response__scope', resolveEventLocale() === 'pt-BR' ? 'Aplicável a toda a série.' : 'Applies to the entire series.'));
  }

  if (item.status === 'active' && item.action_error?.retryable) {
    const retry = actionButton(labels.retry, 'retry-rsvp', 'quiet', 'refresh-cw');
    retry.disabled = !available || busy;
    section.append(retry);
  }
  return section;
}

function commonActions(item: NotificationItemDto, options: NotificationActionSetOptions): HTMLElement {
  const labels = copy();
  const locked = options.mutationsLocked === true;
  const active = item.status === 'active';
  const section = node('section', 'notification-action-set');
  section.setAttribute('data-notification-actions', '');
  section.setAttribute('aria-labelledby', 'notification-action-set-heading');
  const heading = node('h3', 'notification-action-set__heading', labels.actions);
  heading.id = 'notification-action-set-heading';
  section.append(heading);
  const row = node('div', 'notification-action-set__row');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', labels.actions);

  const read = actionButton(item.read_at ? labels.markUnread : labels.markRead, 'toggle-read', 'quiet', item.read_at ? 'bell' : 'check-square');
  read.disabled = locked || !item.capabilities.can_mark_read;
  row.append(read);

  const snooze = node('details', 'notification-snooze-menu');
  const trigger = node('summary', 'notification-action notification-action--quiet notification-snooze-menu__trigger tap-target');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  const chevron = node('span');
  chevron.className = 'jin-chevron jin-chevron--disclosure';
  chevron.dataset.direction = 'down';
  chevron.setAttribute('aria-hidden', 'true');
  trigger.append(icon('clock'), node('span', 'notification-action__label', labels.snooze), chevron);
  if (locked || !active || !item.capabilities.can_defer) trigger.setAttribute('aria-disabled', 'true');
  snooze.append(trigger);
  const menu = node('div', 'notification-snooze-menu__items');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', labels.snooze);
  const hour = actionButton(labels.oneHour, 'defer', 'menu', 'clock');
  const tomorrow = actionButton(labels.tomorrow, 'defer-tomorrow', 'menu', 'calendar-days');
  const custom = actionButton(resolveEventLocale() === 'pt-BR' ? 'Adiar até…' : 'Defer until…', 'defer-custom', 'menu', 'calendar-days');
  custom.classList.add('jin-control', 'jin-control--secondary', 'jin-control--icon-label');
  custom.setAttribute('aria-label', labels.custom);
  for (const button of [hour, tomorrow, custom]) {
    button.setAttribute('role', 'menuitem');
    button.disabled = locked || !active || !item.capabilities.can_defer;
    menu.append(button);
  }
  snooze.append(menu);
  row.append(snooze);

  const dismiss = actionButton(labels.dismiss, 'dismiss', 'danger', 'x');
  dismiss.disabled = locked || !active || !item.capabilities.can_dismiss;
  row.append(dismiss);
  section.append(row);
  return section;
}

/** Render the complete durable-action surface for either notification kind. */
export function renderNotificationActionSet(item: NotificationItemDto, options: NotificationActionSetOptions = {}): HTMLElement {
  const wrapper = node('div', 'notification-action-surfaces');
  if (item.kind === 'calendar_invitation') wrapper.append(invitationActions(item, options));
  wrapper.append(commonActions(item, options));
  return wrapper;
}

const menuBindings = new WeakMap<HTMLElement, AbortController>();

function positionMenu(disclosure: HTMLDetailsElement): void {
  const menu = disclosure.querySelector<HTMLElement>('.notification-snooze-menu__items');
  const trigger = disclosure.querySelector<HTMLElement>('summary');
  if (!menu || !trigger || !disclosure.open) return;
  const rect = trigger.getBoundingClientRect();
  const roomAbove = Math.max(0, rect.top - 12);
  const roomBelow = Math.max(0, window.innerHeight - rect.bottom - 12);
  const down = roomBelow > roomAbove;
  disclosure.dataset.menuDirection = down ? 'down' : 'up';
  menu.style.setProperty('--notification-menu-max-height', `${Math.max(96, Math.floor(down ? roomBelow : roomAbove))}px`);
  // The detail pane can be narrower than the browser viewport on compact
  // layouts. Measure after its disclosure has opened and keep the menu inside
  // that actual clipping surface, rather than allowing a horizontal pane scroll.
  const pane = disclosure.closest<HTMLElement>('.notifications-detail-pane');
  const bounds = pane?.getBoundingClientRect();
  const safeLeft = (bounds?.left ?? 0) + 8;
  const safeRight = (bounds?.right ?? window.innerWidth) - 8;
  menu.style.maxInlineSize = `${Math.max(0, safeRight - safeLeft)}px`;
  menu.style.removeProperty('--notification-menu-inline-shift');
  const menuRect = menu.getBoundingClientRect();
  const shift = menuRect.right > safeRight
    ? safeRight - menuRect.right
    : menuRect.left < safeLeft ? safeLeft - menuRect.left : 0;
  menu.style.setProperty('--notification-menu-inline-shift', `${Math.round(shift)}px`);
}

/**
 * Add lifecycle-safe disclosure behaviour after the detail root is mounted.
 * A single binding is retained per stable detail root, so rerenders cannot
 * leave global pointer or keyboard listeners behind.
 */
export function bindNotificationActionMenus(root: HTMLElement): void {
  menuBindings.get(root)?.abort();
  const abort = new AbortController();
  menuBindings.set(root, abort);
  const signal = abort.signal;
  const disclosures = () => Array.from(root.querySelectorAll<HTMLDetailsElement>('.notification-snooze-menu'));
  const close = (disclosure: HTMLDetailsElement, restoreFocus = false): void => {
    if (!disclosure.open) return;
    disclosure.open = false;
    disclosure.querySelector<HTMLElement>('summary')?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) disclosure.querySelector<HTMLElement>('summary')?.focus();
  };
  disclosures().forEach(disclosure => {
    const trigger = disclosure.querySelector<HTMLElement>('summary');
    disclosure.addEventListener('toggle', () => {
      trigger?.setAttribute('aria-expanded', String(disclosure.open));
      if (disclosure.open) requestAnimationFrame(() => positionMenu(disclosure));
    }, { signal });
    trigger?.addEventListener('click', (event) => {
      if (trigger.getAttribute('aria-disabled') !== 'true') return;
      event.preventDefault();
    }, { signal });
  });
  root.addEventListener('keydown', (event) => {
    const disclosure = (event.target as Element | null)?.closest<HTMLDetailsElement>('.notification-snooze-menu');
    if (!disclosure) return;
    const enabled = Array.from(disclosure.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
    if (event.key === 'Escape') {
      event.preventDefault();
      close(disclosure, true);
    } else if (
      event.key === 'ArrowDown'
      && event.target instanceof HTMLElement
      && event.target.matches('summary')
      && event.target.getAttribute('aria-disabled') !== 'true'
    ) {
      event.preventDefault();
      disclosure.open = true;
      enabled[0]?.focus();
    } else if (event.target instanceof HTMLElement && event.target.matches('summary') && event.target.getAttribute('aria-disabled') === 'true') {
      event.preventDefault();
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key) && enabled.includes(event.target as HTMLButtonElement)) {
      event.preventDefault();
      const index = enabled.indexOf(event.target as HTMLButtonElement);
      enabled[(index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]?.focus();
    }
  }, { signal });
  document.addEventListener('pointerdown', event => {
    disclosures().forEach(disclosure => {
      if (!disclosure.contains(event.target as Node)) close(disclosure);
    });
  }, { capture: true, signal });
  window.addEventListener('resize', () => disclosures().forEach(positionMenu), { signal });
}
