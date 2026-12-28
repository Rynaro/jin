import { openEventPrepNote } from '../lib/ui/linked_creation';
import { saveSettingsPane } from '../lib/settings/navigation';
/**
 * EventsController — event detail actions shared by Calendar and linked views.
 *
 * Data flow (detail):
 *   getEventById(id) → EventDto → renderEventDetail()
 *
 * Cross-object navigation from detail:
 *   - derived_from task → dispatches jin:navigate { kind: 'tasks', id }
 *   - prep notes via backlinks → dispatches jin:navigate { kind: 'notes', id }
 *
 * Connect pattern: data-controller="events" on the events <section> element.
 * Required <template> elements in the document:
 *   #tmpl-backlink-row      — link/backlink item shell (shared)
 *
 * Targets:
 *   detailPanel         — wraps the detail content area
 *   detailLoadingState  — shown while detail invoke is in-flight
 *   detailNotFoundState — shown when get_event returns not-found
 *   detailContent       — populated by renderEventDetail()
 *
 * Actions:
 *   events#showList    — back button in detail panel
 *   events#openDetail  — jin:open-detail event handler (from RouterController)
 */

import { Controller } from '@hotwired/stimulus';
import {
  getEventDetailById,
  editEventDelta,
  editRoutedEventDelta,
  newOperationId,
  respondCalendarInvitation,
  refreshGoogleEventDetails,
  syncCalendarEvent,
  appConfig,
  eventTemporalPreview,
} from '../invoke';
import { isJinErrorDto, toSyntheticErrorDto } from '../types/error';
import type { EventDetailDto } from '../types/dto';
import {
  type EventsViewElements,
  type EventsTemplates,
  renderEventDetail,
} from '../lib/events/render';
import { invitationResponseFeedback, type InvitationResponseChoice } from '../lib/events/invitation';
import { initIcons } from '../lib/icons';
import { ConfirmDialog } from '../lib/ui/confirm_dialog';
import { eventMessage, resolveEventLocale } from '../lib/events/locale';
import {
  draftFromEvent,
  editPayloadFromDraft,
  routedEditPayloadFromDraft,
  setConferenceIntent,
  validateDraft,
  type EventDraft,
} from '../lib/events/draft';
import { EventCompanion, type CompanionSaveResult } from '../lib/ui/companion';
import type { SupportedRecurrenceScope } from '../lib/events/recurrence_scope';
import { createEventRemovalDialog } from '../lib/events/removal';
import { eventTimeComparisonRows, renderEventTimeComparison } from '../lib/events/time_comparison';

function invitationResponseStatus(detail: EventDetailDto): { message: string; tone: 'pending' | 'success' | 'error' } {
  const invitation = detail.capabilities.collaboration?.invitation;
  if (!invitation) return { message: 'Google response state was updated.', tone: 'error' };
  const response = invitation.provider_response === 'accepted' ? 'Accepted'
    : invitation.provider_response === 'tentative' ? 'Maybe'
      : invitation.provider_response === 'declined' ? 'Declined' : null;
  if (invitation.state === 'confirmed' && response) return { message: `Google confirmed: ${response}.`, tone: 'success' };
  if ((invitation.state === 'queued' || invitation.state === 'sending') && invitation.requested_response) {
    return { message: 'Response is pending Google confirmation.', tone: 'pending' };
  }
  return { message: 'Google has not confirmed your response yet.', tone: 'error' };
}

function invitationResponseErrorMessage(error: unknown): string {
  if (isJinErrorDto(error)) return error.message || 'Response needs review.';
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message || 'Response needs review.';
  }
  return 'Could not send your response.';
}

export default class EventsController extends Controller {
  // ── Targets ───────────────────────────────────────────────────────────────
  static targets = [
    'detailPanel',
    'detailLoadingState',
    'detailNotFoundState',
    'detailContent',
  ];

  declare detailPanelTarget: HTMLElement;
  declare detailLoadingStateTarget: HTMLElement;
  declare detailNotFoundStateTarget: HTMLElement;
  declare detailContentTarget: HTMLElement;
  private currentDetail: EventDetailDto | null = null;
  private removalDialog: ConfirmDialog | null = null;
  private returnScrollTop = 0;
  private returnFocusId: string | null = null;
  private pendingContextSuccessId: string | null = null;
  private companion: EventCompanion | null = null;
  private guestUpdateDialog: ConfirmDialog | null = null;
  private detailTimeComparisonGeneration = 0;
  private detailRestoreFocusSelector: string | null = null;
  private detailRestoreLinkedResourceId: string | null = null;

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  connect(): void {
    this.localeChanged();
  }

  disconnect(): void {
    this.companion?.close(true);
    this.companion = null;
    this.removalDialog?.destroy();
    this.guestUpdateDialog?.destroy();
  }

  // ── Detail ────────────────────────────────────────────────────────────────

  /**
   * openDetail — handle jin:open-detail event from RouterController.
   * data-action="jin:open-detail->events#openDetail" on the section element.
   */
  openDetail(event: Event): void {
    const ce = event as CustomEvent<{ id: string }>;
    if (!ce.detail?.id) return;
    void this.loadDetail(ce.detail.id);
  }

  activateSection(event: Event): void {
    const id = (event as CustomEvent<{ id?: string | null }>).detail?.id;
    if (!id) this.showList();
  }

  /**
   * showList — go back to the list view (back button).
   * data-action="click->events#showList" on the back button.
   */
  showList(): void {
    this.companion?.close(true);
    this.companion = null;
    this.detailPanelTarget.classList.add('hidden');
    this.currentDetail = null;
    this.setGlobalAddHidden(false);
    this.dispatch('calendar-return', {
      detail: { scrollTop: this.returnScrollTop, focusEventId: this.returnFocusId },
      prefix: 'jin',
      bubbles: true,
    });
  }

  localeChanged(): void {
    const locale = resolveEventLocale();
    const back = this.detailPanelTarget.querySelector<HTMLElement>('.calendar-back-btn');
    back?.setAttribute('aria-label', `${eventMessage('back', locale)} ${eventMessage('calendar', locale)}`);
    const label = back?.querySelector('span');
    if (label) label.textContent = eventMessage('calendar', locale);
    this.detailLoadingStateTarget.textContent = eventMessage('loading', locale);
    this.detailNotFoundStateTarget.textContent = eventMessage('notFound', locale);
    if (this.currentDetail && !(this.companion?.isOpen())) {
      this.renderDetail(this.currentDetail);
    }
  }

  handleMutation(event?: Event): void {
    if ((event as CustomEvent<{ source?: string }> | undefined)?.detail?.source === 'events') return;
    if (this.currentDetail) {
      void this.loadDetail(this.currentDetail.event.id, undefined, this.companion?.isOpen() === true);
    }
  }

  contextAttached(event: Event): void {
    const { id, linkedId } = (event as CustomEvent<{ id?: string; linkedId?: string }>).detail ?? {};
    if (!id || id !== this.currentDetail?.event.id) return;
    this.detailRestoreLinkedResourceId = linkedId ?? null;
    if (!linkedId) this.detailRestoreFocusSelector = '.event-tools-menu__trigger';
    if (this.currentDetail.event.source.toLowerCase() === 'google') this.pendingContextSuccessId = id;
    void this.loadDetail(id);
  }

  contextDismissed(event: Event): void {
    const id = (event as CustomEvent<{ id?: string }>).detail?.id;
    if (!id || id !== this.currentDetail?.event.id) return;
    this.detailRestoreLinkedResourceId = null;
    this.detailRestoreFocusSelector = '.event-tools-menu__trigger';
    this.detailContentTarget.querySelector<HTMLElement>(this.detailRestoreFocusSelector)?.focus();
    this.detailRestoreFocusSelector = null;
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private async loadDetail(id: string, successMessage?: string, background = false): Promise<void> {
    const el = this.viewElements;

    const active = document.activeElement as HTMLElement | null;
    if (active?.dataset.eventId) this.returnFocusId = active.dataset.eventId;
    // Month scroll belongs to the route section. Week and Day preserve their
    // own chronological scroll in CalendarViewController.
    this.returnScrollTop = this.element.scrollTop;

    this.element.querySelectorAll<HTMLElement>('.calendar-month-view, .calendar-day-view')
      .forEach(panel => panel.classList.add('hidden'));
    this.detailPanelTarget.classList.remove('hidden');
    this.setGlobalAddHidden(true);

    el.detailLoadingState.classList.toggle('hidden', background);
    el.detailNotFoundState.classList.add('hidden');
    if (!background) el.detailContent.classList.add('hidden');

    try {
      const detail = await getEventDetailById(id);
      this.currentDetail = detail;

      el.detailLoadingState.classList.add('hidden');
      el.detailContent.classList.remove('hidden');

      if (this.companion?.isOpen()) {
        this.companion.applyRecoveredDetail(detail);
      } else {
        this.renderDetail(detail);
      }
      const contextualSuccess = this.pendingContextSuccessId === id
        ? eventMessage('attachedOnly')
        : undefined;
      if (contextualSuccess) this.pendingContextSuccessId = null;
      if (successMessage ?? contextualSuccess) this.showOperationStatus(successMessage ?? contextualSuccess ?? '');

      initIcons();
    } catch (err: unknown) {
      el.detailLoadingState.classList.add('hidden');
      if (isJinErrorDto(err) && err.code === 3) {
        el.detailNotFoundState.classList.remove('hidden');
      } else {
        this.dispatch('error', {
          detail: { message: eventMessage('failedLoadEvent') }, prefix: 'app', bubbles: true,
        });
      }
    }
  }

  private renderDetail(detail: EventDetailDto): void {
    renderEventDetail(
      this.viewElements,
      this.viewTemplates,
      detail,
      (kind, targetId) => { this.navigateTo(kind, targetId); },
      (noteId, targetId) => { this.rememberDetailToolsFocus(); this.openAttachDialog(noteId, targetId); },
      (sourceId, targetId) => { this.rememberDetailToolsFocus(); this.openLinkDialog(sourceId, targetId); },
      {
        locale: resolveEventLocale(),
        onEdit: (current) => this.beginEdit(current),
        onCreatePrepNote: current => openEventPrepNote(current, note => this.navigateTo('notes', note.id)),
        onRemove: (current) => { this.confirmRemoval(current); },
        onRespondInvitation: (current, choice, control) => { void this.respondToInvitation(current, choice, control); },
        onManageMeet: (current, action) => { void this.manageMeet(current, action); },
        onRefreshGoogleDetails: (current) => { void this.refreshGoogleDetails(current); },
        onSyncEvent: (current) => { void this.syncEvent(current); },
        onReviewSync: () => {
          saveSettingsPane('calendars');
          this.dispatch('navigate', { prefix: 'jin', bubbles: true, detail: { kind: 'settings' } });
        },
      },
    );
    this.refreshDetailTimeComparison(detail);
    initIcons();
    if (this.detailRestoreLinkedResourceId) {
      const linkedId = this.detailRestoreLinkedResourceId;
      this.detailRestoreLinkedResourceId = null;
      const linkedResource = [...this.detailContentTarget.querySelectorAll<HTMLElement>('[data-link-id]')]
        .find(element => element.dataset.linkId === linkedId);
      if (linkedResource) {
        linkedResource.focus();
        this.detailRestoreFocusSelector = null;
        return;
      }
    }
    if (this.detailRestoreFocusSelector) {
      const selector = this.detailRestoreFocusSelector;
      this.detailRestoreFocusSelector = null;
      this.detailContentTarget.querySelector<HTMLElement>(selector)?.focus();
    }
  }

  private rememberDetailToolsFocus(): void {
    const active = document.activeElement as HTMLElement | null;
    const tool = active?.closest<HTMLElement>('.event-tools-menu__item[data-tool]')?.dataset.tool;
    this.detailRestoreFocusSelector = tool
      ? `.event-tools-menu__item[data-tool="${tool}"]`
      : '.event-tools-menu__trigger';
  }

  private refreshDetailTimeComparison(detail: EventDetailDto): void {
    const generation = ++this.detailTimeComparisonGeneration;
    const region = this.detailContentTarget.querySelector<HTMLElement>('[data-event-time-comparison-region]');
    const event = detail.event;
    if (!region || event.is_all_day || event.floating) return;
    void Promise.all([
      Promise.resolve().then(() => eventTemporalPreview({
        start: event.start, end: event.end, is_all_day: event.is_all_day, floating: event.floating,
        start_tzid: event.start_tzid, end_tzid: event.end_tzid,
      })),
      Promise.resolve().then(() => appConfig()),
    ]).then(([temporal, config]) => {
      if (generation !== this.detailTimeComparisonGeneration || this.currentDetail?.event.id !== event.id || !region.isConnected) return;
      const rows = eventTimeComparisonRows({
        startUtc: temporal.start_utc, endUtc: temporal.end_utc, sourceTzid: temporal.start_tzid,
        displayTz: config.display_tz, comparisonTzs: config.comparison_tzs, locale: resolveEventLocale(),
      });
      const primary = rows[0];
      if (primary) {
        this.renderPrimaryDetailTime(temporal.start_utc, temporal.end_utc, primary, resolveEventLocale());
      }
      region.replaceChildren(renderEventTimeComparison(rows.slice(1), { compact: true }) ?? '');
    }).catch(() => {
      if (generation === this.detailTimeComparisonGeneration && region.isConnected) region.replaceChildren();
    });
  }

  private renderPrimaryDetailTime(
    startUtc: string | null | undefined,
    endUtc: string | null | undefined,
    primary: { label: string; timeZone: string; ariaLabel: string },
    locale: ReturnType<typeof resolveEventLocale>,
  ): void {
    if (!startUtc || !endUtc || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(startUtc) || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(endUtc)) return;
    const start = new Date(startUtc);
    const end = new Date(endUtc);
    if (Number.isNaN(start.valueOf()) || Number.isNaN(end.valueOf())) return;
    try {
      const date = new Intl.DateTimeFormat(locale, {
        timeZone: primary.timeZone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      }).format(start);
      const timeFormat = new Intl.DateTimeFormat(locale, {
        timeZone: primary.timeZone, hour: 'numeric', minute: '2-digit',
      });
      const dateEl = this.detailContentTarget.querySelector<HTMLElement>('.event-detail__date');
      const timeEl = this.detailContentTarget.querySelector<HTMLElement>('.event-detail__time');
      const tzEl = this.detailContentTarget.querySelector<HTMLElement>('.event-detail__tz');
      if (dateEl) dateEl.textContent = date;
      if (timeEl) {
        timeEl.textContent = `${timeFormat.format(start)} – ${timeFormat.format(end)}`;
        timeEl.setAttribute('aria-label', primary.ariaLabel);
      }
      if (tzEl) {
        const city = primary.timeZone.split('/').at(-1)?.replaceAll('_', ' ') || primary.timeZone;
        tzEl.textContent = `${primary.label} · ${city}`;
        tzEl.title = primary.timeZone;
      }
    } catch {
      // The canonical temporal table remains available when a platform locale
      // cannot format a valid provider timezone.
    }
  }

  private async respondToInvitation(
    detail: EventDetailDto,
    choice: InvitationResponseChoice,
    _control: HTMLButtonElement,
  ): Promise<void> {
    const invitation = detail.capabilities.collaboration?.invitation;
    if (!invitation || !invitation.can_respond) return;
    const allControls = this.detailContentTarget.querySelectorAll<HTMLButtonElement>('[data-response]');
    const submit = async (scope: 'this_occurrence' | 'entire_series' | null): Promise<void> => {
      allControls.forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.response === choice));
      });
      allControls.forEach(button => { button.disabled = true; });
      const group = this.detailContentTarget.querySelector<HTMLElement>('[aria-label="Invitation response"]');
      group?.setAttribute('aria-busy', 'true');
      const state = this.detailContentTarget.querySelector<HTMLElement>('.invitation-response__state');
      const sendingMessage = choice === 'allow'
        ? 'Sending your acceptance to Google Calendar…'
        : choice === 'maybe'
          ? 'Sending your Maybe response to Google Calendar…'
          : 'Sending your decline to Google Calendar…';
      if (state) {
        state.textContent = sendingMessage;
        state.dataset.responseState = 'sending';
        state.closest<HTMLElement>('.invitation-response')?.setAttribute('data-response-state', 'sending');
      }
      this.showOperationStatus(sendingMessage, 'pending');
      try {
        const response = await respondCalendarInvitation({
          item_id: invitation.action_ref.notification_item_id,
          expected_item_version: invitation.action_ref.expected_item_version,
          operation_id: newOperationId('calendar-rsvp'),
          response: choice,
          recurrence_scope: scope,
        });
        // Calendar peers refresh from this mutation while this detail retains
        // its just-settled cue through the background detail refresh below.
        this.dispatch('events-mutated', { detail: { source: 'events' }, prefix: 'jin', bubbles: true });
        if (this.currentDetail?.event.id !== detail.event.id) return;
        const feedback = invitationResponseFeedback(response, choice);
        this.showOperationStatus(feedback.message, feedback.tone);
        await this.loadDetail(detail.event.id, undefined, true);
        // The detail may have changed while the provider request was in flight.
        // Never put the old event's result onto whichever event is now open.
        if (this.currentDetail?.event.id !== detail.event.id) return;
        const renderedFeedback = invitationResponseStatus(this.currentDetail);
        this.showOperationStatus(
          renderedFeedback.message,
          renderedFeedback.tone,
          feedback.animate && renderedFeedback.tone === 'success',
        );
      } catch (error: unknown) {
        if (this.currentDetail?.event.id !== detail.event.id) return;
        await this.loadDetail(detail.event.id, undefined, true);
        if (this.currentDetail?.event.id !== detail.event.id) return;
        this.showOperationStatus(invitationResponseErrorMessage(error), 'error');
      }
    };
    if (invitation.recurrence_scopes.length > 1) {
      const dialog = new ConfirmDialog({
        title: 'Respond to recurring invitation',
        message: 'Choose whether this response applies to this occurrence or the entire series.',
        confirmLabel: 'Respond',
        cancelLabel: eventMessage('cancel', resolveEventLocale()),
        checkboxLabel: eventMessage('entireSeries', resolveEventLocale()),
        onConfirm: (entireSeries) => { void submit(entireSeries ? 'entire_series' : 'this_occurrence'); },
      });
      dialog.open();
      return;
    }
    await submit(invitation.recurrence_scopes[0] ?? null);
  }

  private manageMeet(
    detail: EventDetailDto,
    action: 'add' | 'retry' | 'remove',
  ): void {
    const route = detail.event.sync_context;
    const capability = detail.capabilities.collaboration;
    if (!route || !capability || (action === 'remove' ? !capability.can_remove_conference : !capability.can_add_conference)) return;
    const notifyGuests = capability.has_notifiable_guests === true;
    if (!notifyGuests) {
      void this.performMeetMutation(detail, action, 'all');
      return;
    }
    this.guestUpdateDialog?.destroy();
    const locale = resolveEventLocale();
    this.guestUpdateDialog = new ConfirmDialog({
      title: action === 'remove' ? 'Remove Google Meet?' : 'Update Google Meet?',
      message: detail.event.title,
      confirmLabel: action === 'remove' ? 'Remove Google Meet' : 'Update Google Meet',
      cancelLabel: eventMessage('cancel', locale),
      variant: action === 'remove' ? 'danger' : 'default',
      icon: action === 'remove' ? 'trash-2' : undefined,
      selectLabel: eventMessage('notifyGuests', locale),
      selectOptions: [
        { value: 'all', label: eventMessage('notifyAllGuests', locale) },
        { value: 'external_only', label: eventMessage('notifyExternalGuests', locale) },
        { value: 'none', label: eventMessage('notifyNoGuests', locale) },
      ],
      onConfirm: (_checked, policy) => {
        const guestUpdatePolicy = policy === 'external_only' || policy === 'none' ? policy : 'all';
        void this.performMeetMutation(detail, action, guestUpdatePolicy);
      },
    });
    this.guestUpdateDialog.open();
  }

  private async performMeetMutation(
    detail: EventDetailDto,
    action: 'add' | 'retry' | 'remove',
    guestUpdatePolicy: 'all' | 'external_only' | 'none',
  ): Promise<void> {
    const route = detail.event.sync_context;
    if (!route) return;
    try {
      const draft = draftFromEvent(detail.event, detail.edit_token);
      draft.guest_update_policy = guestUpdatePolicy;
      setConferenceIntent(
        draft,
        action === 'remove'
          ? { kind: 'remove' }
          : { kind: 'add', solution_type: 'hangoutsMeet' },
      );
      await editRoutedEventDelta(
        routedEditPayloadFromDraft(
          draft,
          { account_id: route.account_id, calendar_id: route.calendar_id },
          newOperationId(`meet-${action}`),
        ),
      );
      await this.loadDetail(detail.event.id);
      this.dispatch('events-mutated', { prefix: 'jin', bubbles: true });
      this.showOperationStatus(action === 'remove' ? 'Google Meet removal queued.' : 'Google Meet request queued.');
    } catch (error: unknown) {
      this.showOperationStatus(isJinErrorDto(error) ? error.message || 'Google Meet needs review.' : 'Could not update Google Meet.');
    }
  }

  private async syncEvent(detail: EventDetailDto): Promise<void> {
    this.showOperationStatus(eventMessage('syncingEvent'));
    let message = eventMessage('syncEventDone');
    try {
      await syncCalendarEvent(detail.event.id);
    } catch (error: unknown) {
      message = isJinErrorDto(error) ? error.message || eventMessage('syncEventFailed')
        : toSyntheticErrorDto(error, eventMessage('syncEventFailed')).message;
      if (this.currentDetail?.event.id === detail.event.id) {
        this.showOperationStatus(message);
        const button = this.detailContentTarget.querySelector<HTMLButtonElement>('.event-detail__sync');
        if (button) button.disabled = false;
      }
      return;
    } finally {
      window.dispatchEvent(new CustomEvent('jin:google-state-changed'));
    }
    // This controller refreshes the open detail once, including the result.
    // Other views still need the mutation notification, but must not navigate.
    if (this.currentDetail?.event.id === detail.event.id) {
      await this.loadDetail(detail.event.id, message, true);
    }
    this.dispatch('events-mutated', { detail: { source: 'events' }, prefix: 'jin', bubbles: true });
  }

  private async refreshGoogleDetails(detail: EventDetailDto): Promise<void> {
    const route = detail.event.sync_context;
    if (!route) return;
    try {
      await refreshGoogleEventDetails({ event_id: detail.event.id, account_id: route.account_id, calendar_id: route.calendar_id });
      await this.loadDetail(detail.event.id);
      this.showOperationStatus('Google event details refreshed.');
    } catch (error: unknown) {
      this.showOperationStatus(isJinErrorDto(error) ? error.message || 'Could not refresh Google event details.' : 'Could not refresh Google event details.');
    }
  }

  private beginEdit(detail: EventDetailDto): void {
    if (!detail.capabilities.can_edit) return;
    if (this.companion?.getOperationState() === 'persisting') return;
    this.currentDetail = detail;
    const draft = draftFromEvent(detail.event, detail.edit_token);
    const scopes = (detail.capabilities.recurrence_scopes ?? []).filter(
      (scope): scope is SupportedRecurrenceScope =>
        scope === 'this_occurrence' || scope === 'entire_series',
    );
    this.ensureCompanion();
    this.companion?.setContentBox(this.detailPanelTarget.getBoundingClientRect().width || 720);
    this.companion?.openEdit(draft, detail, {
      recurrenceScopes: scopes,
      recurrencePatternSupported: detail.capabilities.recurrence_pattern_supported === true,
    });
  }

  private ensureCompanion(): void {
    if (this.companion) return;
    const workspace = this.detailPanelTarget;
    this.companion = new EventCompanion({
      workspace,
      presentation: 'modal',
      field: this.detailContentTarget,
      locale: resolveEventLocale(),
      onSave: async (draft) => this.saveCompanionDraft(draft),
      onClose: () => {
        if (this.currentDetail) {
          this.renderDetail(this.currentDetail);
          this.focusEdit();
        }
      },
    });
    // Full detail always hosts Composer as a modal (compact density).
    this.companion.setContentBox(Math.min(workspace.getBoundingClientRect().width || 720, 900));
  }

  private async saveCompanionDraft(draft: EventDraft): Promise<CompanionSaveResult> {
    const validation = validateDraft(draft);
    if (!validation.valid) {
      throw new Error(eventMessage('editValidation'));
    }
    const operationId = newOperationId('edit');
    const route = this.currentDetail?.event.sync_context;
    let noOp = false;
    if (route?.provider === 'google' && route.account_id && route.calendar_id) {
      await editRoutedEventDelta(
        routedEditPayloadFromDraft(
          draft,
          { account_id: route.account_id, calendar_id: route.calendar_id },
          operationId,
        ),
      );
    } else {
      const result = await editEventDelta(editPayloadFromDraft(draft, operationId));
      noOp = result.no_op === true;
    }
    if (!draft.event_id) throw new Error(eventMessage('failedSaveEvent'));
    const canonical = await getEventDetailById(draft.event_id);
    this.currentDetail = canonical;
    if (!noOp) {
      this.dispatch('event-edited', { detail: { event: canonical.event }, prefix: 'jin', bubbles: true });
      this.dispatch('refresh-today', { prefix: 'jin', bubbles: true });
      this.showOperationStatus(eventMessage('eventSaved'));
    }
    return {
      detail: canonical,
      outcome: route?.provider === 'google' ? 'sync_pending' : 'local',
      closeAfterSave: true,
    };
  }

  private focusEdit(): void {
    queueMicrotask(() => {
      this.detailContentTarget.querySelector<HTMLButtonElement>('.event-detail__edit')?.focus();
    });
  }

  private confirmRemoval(detail: EventDetailDto): void {
    this.removalDialog?.destroy();
    const locale = resolveEventLocale();
    this.removalDialog = createEventRemovalDialog({
      detail,
      locale,
      onRemoved: async () => {
        await this.loadDetail(detail.event.id);
        this.dispatch('events-mutated', { prefix: 'jin', bubbles: true });
        this.dispatch('tasks-changed', { prefix: 'jin', bubbles: true });
        this.showList();
      },
      onRefreshFailure: () => {
        this.showList();
        this.dispatch('error', {
          detail: { message: eventMessage('removalRefreshFailed', locale) },
          prefix: 'app',
          bubbles: true,
        });
      },
      onFailure: async (error) => {
        const details = isJinErrorDto(error) ? error.details : undefined;
        if (details?.type === 'operation_conflict') {
          await this.loadDetail(detail.event.id);
          this.showOperationStatus(eventMessage('removalConflict', locale));
        } else if (details?.type === 'operation_blocked') {
          this.showOperationStatus(eventMessage('removalBlocked', locale));
        } else {
          this.showOperationStatus(eventMessage('failedRemoveEvent', locale));
        }
      },
    });
    this.removalDialog.open();
  }

  private showOperationStatus(
    message: string,
    tone: 'neutral' | 'pending' | 'success' | 'error' = 'neutral',
    animate = false,
  ): void {
    const status = this.detailContentTarget.querySelector<HTMLElement>('.event-detail__operation-status');
    if (!status) return;
    status.textContent = message;
    status.classList.remove('hidden');
    status.dataset.feedbackTone = tone;
    status.dataset.state = tone;
    if (!animate) {
      status.classList.remove('jin-action-feedback--arrived');
      return;
    }
    status.classList.remove('jin-action-feedback--arrived');
    void status.offsetWidth;
    status.classList.add('jin-action-feedback--arrived');
    window.setTimeout(() => status.classList.remove('jin-action-feedback--arrived'), 320);
  }


  private setGlobalAddHidden(hidden: boolean): void {
    const button = this.element.querySelector<HTMLButtonElement>('.calendar-global-add');
    if (!button) return;
    button.classList.toggle('hidden', hidden);
    button.toggleAttribute('hidden', hidden);
    button.setAttribute('aria-hidden', String(hidden));
    button.disabled = hidden;
  }

  private navigateTo(kind: 'notes' | 'tasks' | 'events', id: string): void {
    this.dispatch('navigate', {
      detail: { kind, id },
      prefix: 'jin',
      bubbles: true,
    });
  }

  private openAttachDialog(noteId: string, targetId: string): void {
    this.dispatch('open-attach', {
      detail: {
        noteId,
        targetId,
        targetTitle: this.currentDetail?.event.title,
        context: 'event-prep',
      },
      prefix: 'jin',
      bubbles: true,
    });
  }

  private openLinkDialog(sourceId: string, targetId: string): void {
    this.dispatch('open-link', {
      detail: {
        sourceId,
        targetId,
        sourceTitle: this.currentDetail?.event.title,
        context: 'event-related',
      },
      prefix: 'jin',
      bubbles: true,
    });
  }

  private get viewElements(): Pick<EventsViewElements, 'detailPanel' | 'detailLoadingState' | 'detailNotFoundState' | 'detailContent'> {
    return {
      detailPanel: this.detailPanelTarget,
      detailLoadingState: this.detailLoadingStateTarget,
      detailNotFoundState: this.detailNotFoundStateTarget,
      detailContent: this.detailContentTarget,
    };
  }

  private get viewTemplates(): Pick<EventsTemplates, 'backlinkRow'> {
    const backlinkRow = document.getElementById('tmpl-backlink-row') as HTMLTemplateElement | null;
    if (!backlinkRow) throw new Error('[EventsController] #tmpl-backlink-row is required.');
    return { backlinkRow };
  }
}
