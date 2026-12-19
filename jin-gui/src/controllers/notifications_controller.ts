/** Stimulus adapter for Jin's durable in-app Notification Center. */

import { Controller } from '@hotwired/stimulus';
import {
  appConfig,
  completeNotificationTask,
  deferNotificationItem,
  dismissNotificationItem,
  getEventDetailById,
  getTaskById,
  listNotificationItems,
  newOperationId,
  notificationCenterSummary,
  respondCalendarInvitation,
  retryCalendarInvitation,
  setNotificationRead,
} from '../invoke';
import { EventCompanion } from '../lib/ui/companion';
import {
  eventMessage,
  eventMessageFormat,
  resolveEventLocale,
  type EventMessageKey,
} from '../lib/events/locale';
import { updateSidebarUtilities } from '../lib/sidebar/utilities';
import { initIcons } from '../lib/icons';
import {
  notificationSourceErrorSummary,
  renderNotificationDetail,
  renderNotificationList,
} from '../lib/notifications/render';
import {
  announceNotification,
  restoreNotificationFocus,
  trapDialogFocus,
} from '../lib/notifications/accessibility';
import type {
  AppConfigDto,
  InvitationRecurrenceScope,
  NotificationCommandErrorDto,
  NotificationFilter,
  NotificationItemDto,
} from '../types/dto';
import { renderRecurrenceScope } from '../lib/events/recurrence_scope';
import { invitationResponseFeedback } from '../lib/events/invitation';
import { formatTaskDue } from '../lib/tasks/transform';
import type TemporalEditorController from './temporal_editor_controller';
import type { TemporalEditorCommit } from './temporal_editor_controller';

type InvitationChoice = 'allow' | 'maybe' | 'refuse';
type FeedbackTone = 'neutral' | 'pending' | 'success' | 'error';

function invitationResponseSuccessMessage(item: NotificationItemDto): string {
  if (item.kind !== 'calendar_invitation') return eventMessage('notificationResponseUpdated');
  const label = item.provider_response_status === 'accepted' ? eventMessage('notificationResponseAccepted')
    : item.provider_response_status === 'tentative' ? eventMessage('notificationResponseMaybe')
      : item.provider_response_status === 'declined' ? eventMessage('notificationResponseDeclined') : null;
  if (item.status === 'acted' && item.action_state === 'succeeded' && label) {
    return eventMessageFormat('notificationGoogleConfirmed', { response: label, title: item.title });
  }
  if (item.status === 'action_pending' || item.action_state === 'queued' || item.action_state === 'sending') {
    return eventMessage('notificationResponsePending');
  }
  return eventMessage('notificationResponseChanged');
}

function isNotificationError(value: unknown): value is NotificationCommandErrorDto {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<NotificationCommandErrorDto>;
  return typeof candidate.code === 'string'
    && typeof candidate.message === 'string'
    && typeof candidate.retryable === 'boolean';
}

/** Reject local wall-clock times normalized by Date across a DST gap. */
export function validateNotificationDeferTime(
  result: Extract<TemporalEditorCommit, { kind: 'set' }>,
  now = Date.now(),
): string | null {
  const instant = new Date(result.due);
  const selected = instant.valueOf();
  if (Number.isNaN(selected)) return eventMessage('notificationFutureDateTime');

  const localDate = `${instant.getFullYear()}-${String(instant.getMonth() + 1).padStart(2, '0')}-${String(instant.getDate()).padStart(2, '0')}`;
  const localTime = `${String(instant.getHours()).padStart(2, '0')}:${String(instant.getMinutes()).padStart(2, '0')}`;
  if (localDate !== result.date || localTime !== result.time) {
    return eventMessage('notificationInvalidDstTime');
  }

  const maximum = now + 30 * 24 * 60 * 60 * 1000;
  return selected <= now || selected > maximum
    ? eventMessage('notificationFutureDateTime')
    : null;
}

export default class NotificationsController extends Controller {
  static targets = [
    'loading',
    'error',
    'partialError',
    'workspace',
    'list',
    'detail',
    'filter',
    'live',
    'scopeDialog',
    'scopeTitle',
    'scopeThis',
    'scopeSeries',
    'scopeConfirm',
  ];

  declare loadingTarget: HTMLElement;
  declare errorTarget: HTMLElement;
  declare partialErrorTarget: HTMLElement;
  declare workspaceTarget: HTMLElement;
  declare listTarget: HTMLElement;
  declare detailTarget: HTMLElement;
  declare filterTargets: HTMLButtonElement[];
  declare liveTarget: HTMLElement;
  declare scopeDialogTarget: HTMLDialogElement;
  declare scopeTitleTarget: HTMLElement;
  declare scopeThisTarget: HTMLInputElement;
  declare scopeSeriesTarget: HTMLInputElement;
  declare scopeConfirmTarget: HTMLButtonElement;

  private items: NotificationItemDto[] = [];
  private selectedId: string | null = null;
  private busyItemId: string | null = null;
  private pendingInvitationChoice: InvitationChoice | null = null;
  private eventCompanion: EventCompanion | null = null;
  private filter: NotificationFilter = 'all';
  private loadGeneration = 0;
  private listScrollTop = 0;
  private returnRowId: string | null = null;
  private pendingResponse: InvitationChoice | null = null;
  private pendingResponseButton: HTMLButtonElement | null = null;
  private timezones: Pick<AppConfigDto, 'display_tz' | 'comparison_tzs'> | null = null;
  private readonly refreshForNotificationPreference = (): void => { void this.refresh(); };
  private readonly refreshForLocale = (): void => {
    this.localizeShell();
    this.render();
  };
  private readonly handleTimezonesChanged = (event: Event): void => {
    const detail = (event as CustomEvent<AppConfigDto>).detail;
    if (!detail) return;
    this.timezones = detail;
    this.render();
  };

  connect(): void {
    this.localizeShell();
    void this.refresh();
    void this.loadTimezones();
    window.addEventListener('jin:notifications-changed', this.refreshForNotificationPreference);
    window.addEventListener('jin:timezones-changed', this.handleTimezonesChanged);
    window.addEventListener('jin:event-locale-changed', this.refreshForLocale);
  }

  disconnect(): void {
    window.removeEventListener('jin:notifications-changed', this.refreshForNotificationPreference);
    window.removeEventListener('jin:timezones-changed', this.handleTimezonesChanged);
    window.removeEventListener('jin:event-locale-changed', this.refreshForLocale);
    this.loadGeneration += 1;
    this.eventCompanion?.close(true);
    this.eventCompanion = null;
    this.closeScopeDialog(false);
  }

  activate(): void {
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const generation = ++this.loadGeneration;
    const selectedBeforeRefresh = this.selectedId;
    this.setLoading(true);
    this.renderError(null);
    try {
      const [page, summary] = await Promise.all([
        listNotificationItems({ filter: this.filter, limit: 100 }),
        notificationCenterSummary(),
      ]);
      if (generation !== this.loadGeneration) return;
      this.items = page.items;
      if (!this.selectedId || !this.items.some((item) => item.id === this.selectedId)) {
        this.selectedId = this.items[0]?.id ?? null;
      }
      this.updateBadge(summary.visible_unread);
      this.renderPartialErrors(page.partial_errors, summary.partial_error_count);
      this.render();
      if (
        this.isMobile()
        && selectedBeforeRefresh !== null
        && !this.items.some((item) => item.id === selectedBeforeRefresh)
        && this.items.length === 0
      ) {
        this.element.classList.remove('notifications-view--detail');
        this.activeFilterControl()?.focus();
      }
    } catch (error: unknown) {
      if (generation !== this.loadGeneration) return;
      this.renderError(isNotificationError(error) ? error.message : 'Notification Center could not be loaded.');
    } finally {
      if (generation === this.loadGeneration) this.setLoading(false);
    }
  }

  selectFilter(event: Event): void {
    const button = event.currentTarget as HTMLButtonElement;
    const filter = button.dataset.notificationFilter as NotificationFilter | undefined;
    if (!filter || filter === this.filter) return;
    this.filter = filter;
    this.selectedId = null;
    this.filterTargets.forEach((target) => {
      const selected = target === button;
      target.setAttribute('aria-pressed', String(selected));
      target.classList.toggle('notifications-filter--active', selected);
    });
    void this.refresh();
  }

  handleClick(event: Event): void {
    const target = event.target as Element | null;
    const action = target?.closest<HTMLElement>('[data-notification-action]');
    if (action) {
      event.preventDefault();
      void this.handleAction(action);
      return;
    }
    const row = target?.closest<HTMLButtonElement>('[data-notification-select]');
    if (row?.dataset.notificationSelect) this.selectItem(row.dataset.notificationSelect, row);
  }

  handleListKeydown(event: KeyboardEvent): void {
    const row = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-notification-select]');
    if (!row || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const rows = Array.from(this.listTarget.querySelectorAll<HTMLButtonElement>('[data-notification-select]'));
    if (rows.length === 0) return;
    event.preventDefault();
    const current = Math.max(0, rows.indexOf(row));
    const index = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? rows.length - 1
        : event.key === 'ArrowDown'
          ? Math.min(rows.length - 1, current + 1)
          : Math.max(0, current - 1);
    rows[index]?.focus();
  }

  confirmScope(): void {
    if (!this.pendingResponse) return;
    const scope: InvitationRecurrenceScope = this.scopeSeriesTarget.checked
      ? 'entire_series'
      : 'this_occurrence';
    const response = this.pendingResponse;
    const focus = this.pendingResponseButton;
    this.closeScopeDialog(false);
    void this.submitInvitationResponse(response, scope, focus);
  }

  cancelScope(): void {
    this.closeScopeDialog(true);
  }

  trapScopeDialog(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeScopeDialog(true);
      return;
    }
    trapDialogFocus(this.scopeDialogTarget, event);
  }

  private selectedItem(): NotificationItemDto | null {
    return this.items.find((item) => item.id === this.selectedId) ?? null;
  }

  private selectItem(id: string, row: HTMLButtonElement): void {
    this.selectedId = id;
    this.returnRowId = id;
    this.listScrollTop = this.listTarget.scrollTop;
    this.render();
    if (this.isMobile()) {
      this.element.classList.add('notifications-view--detail');
      this.detailTarget.querySelector<HTMLElement>('[data-notification-detail-heading]')?.focus();
    }
    row.setAttribute('aria-selected', 'true');
  }

  private async handleAction(control: HTMLElement): Promise<void> {
    const action = control.dataset.notificationAction;
    const item = this.selectedItem();
    if (action === 'back') {
      this.showMobileList();
      return;
    }
    if (!item || this.busyItemId) return;

    if (action === 'open-event' && item.kind === 'calendar_invitation') {
      void this.openEventPreview(item.canonical_event_id);
      return;
    }
    if (action === 'open-task' && item.kind === 'task_reminder') {
      this.navigateToSource('tasks', item.task_id);
      return;
    }
    if (
      action?.startsWith('respond-')
      && item.kind === 'calendar_invitation'
      && item.status === 'active'
      && item.capabilities.can_respond
    ) {
      const response = action.slice('respond-'.length) as InvitationChoice;
      if (!['allow', 'maybe', 'refuse'].includes(response)) return;
      const button = control as HTMLButtonElement;
      if (item.capabilities.recurrence_scopes.length > 1) {
        this.openScopeDialog(response, button, item.capabilities.recurrence_scopes);
      } else {
        const scope = item.capabilities.recurrence_scopes[0] ?? null;
        await this.submitInvitationResponse(response, scope, button);
      }
      return;
    }
    if (
      action === 'retry-rsvp'
      && item.kind === 'calendar_invitation'
      && item.status === 'active'
      && item.capabilities.can_respond
      && item.action_error?.retryable === true
      && item.requested_action !== null
      && ['allow', 'maybe', 'refuse'].includes(item.requested_action)
    ) {
      await this.runMutation(
        () => retryCalendarInvitation({
          item_id: item.id,
          expected_item_version: item.version,
          operation_id: newOperationId('calendar-rsvp-retry'),
        }),
        invitationResponseSuccessMessage,
        control,
        false,
        item.requested_action as InvitationChoice,
      );
      return;
    }
    if (
      action === 'complete-task'
      && item.kind === 'task_reminder'
      && item.status === 'active'
      && item.capabilities.can_complete_task
    ) {
      await this.runMutation(
        () => completeNotificationTask({
          item_id: item.id,
          expected_item_version: item.version,
          operation_id: newOperationId('complete-notification-task'),
        }),
        async () => {
          try {
            const updatedTask = await getTaskById(item.task_id);
            const effect = updatedTask.recurrence_effect;
            return effect?.next_occurrence_id && effect.next_due
              ? eventMessageFormat('notificationTaskDoneNext', {
                title: item.title,
                due: formatTaskDue(effect.next_due, resolveEventLocale()),
              })
              : eventMessageFormat('notificationTaskDone', { title: item.title });
          } catch {
            // Completion succeeded; a read failure must not recast it as an action failure.
            return eventMessageFormat('notificationTaskDone', { title: item.title });
          }
        },
        control as HTMLElement,
        true,
      );
      return;
    }
    if (action === 'toggle-read' && item.capabilities.can_mark_read) {
      const read = !item.read_at;
      await this.runMutation(
        () => setNotificationRead({ item_id: item.id, read, expected_version: item.version }),
        eventMessageFormat(read ? 'notificationMarkedRead' : 'notificationMarkedUnread', { title: item.title }),
        control as HTMLElement,
      );
      return;
    }
    if (
      action === 'defer-custom'
      && item.status === 'active'
      && item.capabilities.can_defer
    ) {
      this.openCustomDefer(item, control);
      return;
    }
    if (
      ['defer', 'defer-tomorrow'].includes(action ?? '')
      && item.status === 'active'
      && item.capabilities.can_defer
    ) {
      let visibleAfter: Date;
      if (action === 'defer-tomorrow') {
        visibleAfter = new Date();
        visibleAfter.setDate(visibleAfter.getDate() + 1);
        visibleAfter.setHours(9, 0, 0, 0);
      } else {
        visibleAfter = new Date(Date.now() + 60 * 60 * 1000);
      }
      await this.runMutation(
        () => deferNotificationItem({
          item_id: item.id,
          visible_after: visibleAfter.toISOString(),
          expected_version: item.version,
        }),
        eventMessageFormat(
          action === 'defer-tomorrow' ? 'notificationDeferredTomorrow' : 'notificationDeferredHour',
          { title: item.title },
        ),
        control,
      );
      return;
    }
    if (action === 'dismiss' && item.status === 'active' && item.capabilities.can_dismiss) {
      await this.runMutation(
        () => dismissNotificationItem({ item_id: item.id, expected_version: item.version }),
        eventMessageFormat('notificationDismissed', { title: item.title }),
        control as HTMLElement,
      );
    }
  }

  private openCustomDefer(item: NotificationItemDto, control: HTMLElement): void {
    const dialog = document.querySelector<HTMLDialogElement>('#jin-due-date-dialog');
    if (!dialog) {
      this.announce(eventMessage('notificationDatePickerUnavailable'));
      return;
    }
    const editor = this.application.getControllerForElementAndIdentifier(
      dialog,
      'temporal-editor',
    ) as TemporalEditorController | null;
    if (!editor) {
      this.announce(eventMessage('notificationDatePickerUnavailable'));
      return;
    }
    editor.open({
      initialDue: null,
      presentation: 'notification',
      requireDate: true,
      requireTime: true,
      restoreFocusTo: control,
      validate: validateNotificationDeferTime,
      onCommit: (result) => {
        if (result.kind !== 'set') return;
        const visibleAfter = new Date(result.due);
        void this.runMutation(
          () => deferNotificationItem({
            item_id: item.id,
            visible_after: visibleAfter.toISOString(),
            expected_version: item.version,
          }),
          eventMessageFormat('notificationDeferredCustom', { title: item.title }),
          control,
        );
      },
    });
  }

  private async submitInvitationResponse(
    response: InvitationChoice,
    scope: InvitationRecurrenceScope | null,
    focus: HTMLElement | null,
  ): Promise<void> {
    const item = this.selectedItem();
    if (
      !item
      || item.kind !== 'calendar_invitation'
      || item.status !== 'active'
      || !item.capabilities.can_respond
    ) return;
    await this.runMutation(
      () => respondCalendarInvitation({
        item_id: item.id,
        expected_item_version: item.version,
        operation_id: newOperationId('calendar-rsvp'),
        response,
        recurrence_scope: scope,
      }),
      invitationResponseSuccessMessage,
      focus,
      false,
      response,
    );
  }

  private async runMutation(
    mutate: () => Promise<NotificationItemDto>,
    successMessage: string | ((updated: NotificationItemDto) => string | Promise<string>),
    focus: HTMLElement | null,
    tasksChanged = false,
    pendingInvitationChoice: InvitationChoice | null = null,
  ): Promise<void> {
    const item = this.selectedItem();
    if (!item) return;
    const actedItemId = item.id;
    this.busyItemId = item.id;
    this.pendingInvitationChoice = pendingInvitationChoice;
    this.render();
    this.announce(pendingInvitationChoice === 'allow'
      ? eventMessageFormat('notificationSendingAccept', { title: item.title })
      : pendingInvitationChoice === 'maybe'
        ? eventMessageFormat('notificationSendingMaybe', { title: item.title })
        : pendingInvitationChoice === 'refuse'
          ? eventMessageFormat('notificationSendingDecline', { title: item.title })
          : eventMessage('notificationWorking'), pendingInvitationChoice ? 'pending' : 'neutral');
    try {
      const updated = await mutate();
      this.replaceItem(updated);
      if (tasksChanged) this.dispatch('tasks-changed', { prefix: 'jin', bubbles: true });
      const message = typeof successMessage === 'function' ? await successMessage(updated) : successMessage;
      const feedback = pendingInvitationChoice
        ? invitationResponseFeedback(updated, pendingInvitationChoice, true)
        : { message, tone: 'success' as const, animate: true };
      this.announce(feedback.message, feedback.tone, feedback.animate);
      if (updated.kind === 'calendar_invitation' && updated.status === 'acted' && updated.action_state === 'succeeded') {
        this.dispatch('events-mutated', { prefix: 'jin', bubbles: true });
      }
      await this.refresh();
    } catch (error: unknown) {
      if (isNotificationError(error) && error.item) this.replaceItem(error.item);
      await this.refresh();
      const message = isNotificationError(error) ? error.message : eventMessage('notificationActionFailedUnknown');
      this.announce(eventMessageFormat('notificationActionFailed', { title: item.title, message }), 'error');
    } finally {
      this.busyItemId = null;
      this.pendingInvitationChoice = null;
      this.render();
      const action = focus?.dataset.notificationAction;
      if (this.selectedId === actedItemId) restoreNotificationFocus(this.detailTarget, action ?? null);
      else if (this.selectedId) {
        const nextHeading = this.detailTarget.querySelector<HTMLElement>('[data-notification-detail-heading]');
        const nextRow = Array.from(this.listTarget.querySelectorAll<HTMLElement>('[data-notification-select]'))
          .find((row) => row.dataset.notificationSelect === this.selectedId) ?? null;
        (this.isMobile() ? nextHeading : nextRow ?? nextHeading)?.focus({ preventScroll: true });
      }
      else if (this.selectedId === null && this.isMobile()) this.activeFilterControl()?.focus();
    }
  }

  private replaceItem(updated: NotificationItemDto): void {
    const index = this.items.findIndex((item) => item.id === updated.id);
    if (index >= 0) this.items[index] = updated;
    else this.items.unshift(updated);
  }

  private render(): void {
    const empty = this.items.length === 0;
    this.workspaceTarget.classList.toggle('notifications-workspace--empty', empty);
    renderNotificationList(this.listTarget, this.items, {
      selectedId: this.selectedId,
      busyItemId: this.busyItemId,
      pendingInvitationChoice: this.pendingInvitationChoice,
      timezones: this.timezones,
    });
    renderNotificationDetail(this.detailTarget, this.selectedItem(), {
      selectedId: this.selectedId,
      busyItemId: this.busyItemId,
      pendingInvitationChoice: this.pendingInvitationChoice,
      timezones: this.timezones,
    });
    initIcons(this.element);
  }

  private localizeShell(): void {
    this.element.setAttribute('aria-label', eventMessage('notificationCenter'));
    this.element.querySelectorAll<HTMLElement>('[data-notification-copy]').forEach((target) => {
      const key = target.dataset.notificationCopy as EventMessageKey | undefined;
      if (key) target.textContent = eventMessage(key);
    });
    const filters = this.element.querySelector<HTMLElement>('[data-notification-filter-group]');
    if (filters) filters.setAttribute('aria-label', eventMessage('notificationFilter'));
    const unreadFilter = this.filterTargets.find((target) => target.dataset.notificationFilter === 'unread');
    if (unreadFilter) unreadFilter.textContent = eventMessage('notificationUnreadFilter');
    const cancel = this.scopeDialogTarget.querySelector<HTMLButtonElement>('[data-action*="cancelScope"]');
    if (cancel) cancel.textContent = eventMessage('cancel');
    this.scopeConfirmTarget.textContent = eventMessage('notificationConfirm');
  }

  private async loadTimezones(): Promise<void> {
    try {
      const config = await appConfig();
      if (!this.element.isConnected) return;
      this.timezones = config;
      this.render();
    } catch {
      // The notification and RSVP surfaces stay available if preferences fail.
    }
  }

  private setLoading(loading: boolean): void {
    this.loadingTarget.classList.toggle('hidden', !loading);
    this.element.setAttribute('aria-busy', String(loading));
  }

  private renderError(message: string | null): void {
    this.errorTarget.textContent = message ?? '';
    this.errorTarget.classList.toggle('hidden', !message);
  }

  private renderPartialErrors(
    errors: Array<{
      source_kind: 'calendar_invitation' | 'task_reminder';
      source_key: string;
      code: string;
      message: string;
      updated_at: string;
    }>,
    total: number,
  ): void {
    if (total === 0) {
      this.partialErrorTarget.replaceChildren();
      this.partialErrorTarget.classList.add('hidden');
      return;
    }
    const summary = notificationSourceErrorSummary(errors, total);
    const heading = document.createElement('strong');
    heading.textContent = summary.heading;
    const detail = document.createElement('span');
    detail.textContent = ` ${summary.detail}`;
    this.partialErrorTarget.replaceChildren(heading, detail);
    this.partialErrorTarget.classList.remove('hidden');
  }

  private announce(
    message: string,
    tone: FeedbackTone = 'neutral',
    animate = false,
  ): void {
    announceNotification(this.liveTarget, message);
    this.liveTarget.classList.toggle('hidden', message.length === 0);
    this.liveTarget.dataset.feedbackTone = tone;
    this.liveTarget.dataset.state = tone;
    if (!animate) {
      this.liveTarget.classList.remove('jin-action-feedback--arrived');
      return;
    }
    this.liveTarget.classList.remove('jin-action-feedback--arrived');
    // Restart the one-shot cue for each completed action. The persisted item
    // itself never determines this ephemeral presentation state.
    void this.liveTarget.offsetWidth;
    this.liveTarget.classList.add('jin-action-feedback--arrived');
    window.setTimeout(() => this.liveTarget.classList.remove('jin-action-feedback--arrived'), 320);
  }

  private updateBadge(count: number): void {
    updateSidebarUtilities(document, count);
  }

  private navigateToSource(kind: 'events' | 'tasks', id: string): void {
    this.element.dispatchEvent(new CustomEvent('jin:navigate', {
      bubbles: true,
      detail: { kind, id },
    }));
  }

  private isMobile(): boolean {
    if (typeof window.matchMedia === 'function') {
      return window.matchMedia('(max-width: 700px)').matches;
    }
    return window.innerWidth <= 700;
  }

  private showMobileList(): void {
    this.element.classList.remove('notifications-view--detail');
    this.listTarget.scrollTop = this.listScrollTop;
    const row = this.returnRowId
      ? Array.from(this.listTarget.querySelectorAll<HTMLElement>('[data-notification-select]'))
        .find((candidate) => candidate.dataset.notificationSelect === this.returnRowId) ?? null
      : null;
    row?.focus();
  }

  private activeFilterControl(): HTMLButtonElement | null {
    return this.filterTargets.find(
      (target) => target.dataset.notificationFilter === this.filter,
    ) ?? this.filterTargets[0] ?? null;
  }

  private openScopeDialog(
    response: InvitationChoice,
    button: HTMLButtonElement,
    scopes: InvitationRecurrenceScope[],
  ): void {
    this.pendingResponse = response;
    this.pendingResponseButton = button;
    const responseLabel = response === 'allow'
      ? eventMessage('notificationScopeAccept')
      : response === 'maybe' ? eventMessage('notificationScopeMaybe') : eventMessage('notificationScopeDecline');
    this.scopeTitleTarget.textContent = eventMessageFormat('notificationScopeTitle', { action: responseLabel });

    const supported = scopes.filter(
      (scope): scope is 'this_occurrence' | 'entire_series' =>
        scope === 'this_occurrence' || scope === 'entire_series',
    );
    const fieldset = renderRecurrenceScope({
      scopes: supported,
      value: 'this_occurrence',
      name: 'notification-recurrence-scope',
      legend: eventMessage('notificationScopeLegend'),
      className: 'notification-scope-dialog__choices',
      inputAttributes: (scope) =>
        scope === 'this_occurrence'
          ? { 'data-notifications-target': 'scopeThis' }
          : { 'data-notifications-target': 'scopeSeries' },
    });
    // Keep legend visually hidden for the existing dialog chrome.
    const legend = fieldset.querySelector('legend');
    if (legend) legend.classList.add('sr-only');

    const existing =
      this.scopeDialogTarget.querySelector('.notification-scope-dialog__choices')
      ?? this.scopeDialogTarget.querySelector('fieldset');
    if (existing) existing.replaceWith(fieldset);
    else this.scopeTitleTarget.insertAdjacentElement('afterend', fieldset);

    if (typeof this.scopeDialogTarget.showModal === 'function') this.scopeDialogTarget.showModal();
    else this.scopeDialogTarget.setAttribute('open', '');
    this.announce(eventMessageFormat('notificationScopePrompt', { action: responseLabel }));
    const focusInput =
      fieldset.querySelector<HTMLInputElement>('input[value="this_occurrence"]')
      ?? this.scopeThisTarget;
    focusInput.focus();
  }


  private async openEventPreview(eventId: string): Promise<void> {
    try {
      const detail = await getEventDetailById(eventId);
      this.ensureEventCompanion();
      this.eventCompanion?.setContentBox(
        Math.min(this.workspaceTarget.getBoundingClientRect().width || 720, 900),
      );
      this.eventCompanion?.openPreview(detail, {
        recurrenceScopes: (detail.capabilities.recurrence_scopes ?? []).filter(
          (scope): scope is 'this_occurrence' | 'entire_series' =>
            scope === 'this_occurrence' || scope === 'entire_series',
        ),
      });
    } catch {
      announceNotification(this.liveTarget, eventMessage('notificationOpenEventFailed'));
    }
  }

  private ensureEventCompanion(): void {
    if (this.eventCompanion) return;
    this.eventCompanion = new EventCompanion({
      workspace: this.workspaceTarget,
      presentation: 'modal',
      field: this.detailTarget,
      locale: resolveEventLocale(),
      onOpenFullDetails: (id) => {
        this.eventCompanion?.close(true);
        this.eventCompanion = null;
        this.navigateToSource('events', id);
      },
      onClose: () => {
        this.eventCompanion = null;
      },
    });
  }

  private closeScopeDialog(restoreFocus: boolean): void {
    if (this.scopeDialogTarget.hasAttribute('open')) {
      if (typeof this.scopeDialogTarget.close === 'function') this.scopeDialogTarget.close();
      else this.scopeDialogTarget.removeAttribute('open');
    }
    const focus = this.pendingResponseButton;
    this.pendingResponse = null;
    this.pendingResponseButton = null;
    if (restoreFocus) focus?.focus();
  }
}
