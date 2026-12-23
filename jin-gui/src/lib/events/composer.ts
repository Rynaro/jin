/**
 * Shared Event Composer — DOM around EventDraft with progressive sections.
 * Does not own submit routing or create a second role=status live region.
 */

import type { AppConfigDto, EventAttendeeDto, EventConferenceDataDto, EventTemporalPreviewDto, EventTemporalPreviewInput } from '../../types/dto';
import type { JinColor } from '../ui/color_picker';
import { createJinCheckbox } from '../ui/checkbox';
import { applyCalendarColor } from '../calendar/colors';
import {
  dirtyFields,
  draftRangeSummary,
  isDirty,
  setAttendees,
  setConferenceIntent,
  setRecurrence,
  setRecurrenceScope,
  temporalPreviewInputFromDraft,
  validateDraft,
  type EventDraft,
  type GuestUpdatePolicy,
} from './draft';
import { appConfig, eventTemporalPreview } from '../../invoke';
import { eventTimeComparisonRows, renderEventTimeComparison } from './time_comparison';
import {
  eventMessage,
  eventMessageFormat,
  resolveEventLocale,
  type EventLocaleKey,
} from './locale';
import { recurrenceFromRepeatValue, recurrenceLabel, recurrenceUiCopy } from './recurrence';
import {
  renderRecurrenceScope,
  type SupportedRecurrenceScope,
} from './recurrence_scope';
import type { EventOperationState } from './operation_state';
import { isBusy } from './operation_state';
import { enhanceTimezonePicker } from '../timezones/picker';

export interface ComposerDestination {
  name: string;
  alias?: string;
  color?: JinColor;
  /** Exact Google route when creating into a writable connected calendar. */
  accountId?: string;
  calendarId?: string;
  /** Empty means the provider did not advertise types; provider still decides. */
  allowedConferenceSolutionTypes?: readonly string[];
}

export interface ComposerChangeSummary {
  before: string;
  after: string;
}

export interface ComposerRenderOptions {
  draft: EventDraft;
  destination?: ComposerDestination;
  destinations?: readonly ComposerDestination[];
  onDestinationChange?: (destination: ComposerDestination) => void;
  conferenceData?: EventConferenceDataDto | null;
  existingMeetingHref?: string | null;
  conferenceCapabilities?: { can_add_conference: boolean; can_remove_conference: boolean };
  /** Core's authoritative answer for the persisted event and active recurrence scope. */
  guestUpdateAvailable?: boolean;
  /** Core's authoritative answer for the series master when that scope is selected. */
  seriesGuestUpdateAvailable?: boolean;
  /** The active provider route permits schedule edits, including new guests. */
  guestUpdateEditable?: boolean;
  /** The current authority permits changing the attendee set itself. */
  attendeeEditingAllowed?: boolean;
  /** The current detail is the recurrence master, so occurrence eligibility applies to the series. */
  eventIsSeriesMaster?: boolean;
  recurrenceScopes?: readonly SupportedRecurrenceScope[];
  /** When true and entire_series is selected, expose series-pattern editor (AC-032). */
  recurrencePatternSupported?: boolean;
  /** Before → after schedule summary for move/resize (AC-019). */
  changeSummary?: ComposerChangeSummary | null;
  operationState?: EventOperationState;
  locale?: EventLocaleKey;
  /** Optional local adapter for hosts that cannot invoke the Tauri preview bridge. */
  temporalPreview?: (input: EventTemporalPreviewInput) => Promise<EventTemporalPreviewDto>;
  /** Optional local display-zone adapter paired with temporalPreview. */
  timezoneConfig?: () => Promise<Pick<AppConfigDto, 'display_tz' | 'comparison_tzs'>>;
  onCancel?: () => void;
  onSave?: () => void;
  onDraftChange?: () => void;
}

export interface ComposerView {
  root: HTMLElement;
  footer: HTMLElement;
  refresh(): void;
  setOperationState(state: EventOperationState): void;
  /** True when multi-scope Apply-to still needs an explicit choice. */
  scopeResolved(): boolean;
  showValidation(): void;
  requireDestinationChoice(): void;
  setInteractionSuspended(suspended: boolean): void;
}

function clockSummary(draft: EventDraft, locale: EventLocaleKey): string {
  const range = draftRangeSummary(draft, locale);
  const t = draft.temporal;
  if (!range) return '';
  if (t.is_all_day) {
    return `${range} · ${eventMessage('allDay', locale)}`;
  }
  const zone = t.floating ? '' : ` · ${t.timezone}`;
  return `${range} · ${t.start_time} → ${t.end_time}${zone}`;
}

function guestPolicyLabel(policy: GuestUpdatePolicy, locale: EventLocaleKey): string {
  if (locale === 'pt-BR') {
    if (policy === 'none') return 'Não notificar';
    if (policy === 'external_only') return 'Notificar externos';
    return 'Notificar todos';
  }
  if (policy === 'none') return 'Notify none';
  if (policy === 'external_only') return 'Notify external';
  return 'Notify all';
}

function preserveAttendeeMetadata(
  emails: string[],
  baseline: readonly EventAttendeeDto[],
): EventAttendeeDto[] {
  const wanted = new Set(emails.map(email => email.toLocaleLowerCase()));
  const byEmail = new Map(
    baseline
      .filter(attendee => attendee.email)
      .map(attendee => [attendee.email!.toLocaleLowerCase(), attendee]),
  );
  const edited = emails.map(email => ({ ...(byEmail.get(email.toLocaleLowerCase()) ?? {}), email }));
  // Google may include the signed-in person, organizer, and rooms in the
  // attendee list. They are provider-managed entries and must survive text
  // edits even when their address is not present in the editable guest field.
  const protectedEntries = baseline.filter(attendee =>
    Boolean(attendee.self || attendee.organizer || attendee.resource)
    && (!attendee.email || !wanted.has(attendee.email.toLocaleLowerCase())),
  );
  return [...edited, ...protectedEntries];
}

function primaryLabel(draft: EventDraft, locale: EventLocaleKey): string {
  const dirty = dirtyFields(draft);
  if (!draft.event_id) {
    const hasGuests = (draft.attendees?.length ?? 0) > 0;
    return eventMessage(hasGuests ? 'createInvitation' : 'createEvent', locale);
  }
  if (dirty.length === 1 && dirty[0] === 'attendees') {
    return eventMessage('updateGuests', locale);
  }
  return eventMessage('saveChanges', locale);
}

function syncDetailsAria(details: HTMLDetailsElement): void {
  const summary = details.querySelector('summary');
  if (summary) summary.setAttribute('aria-expanded', details.open ? 'true' : 'false');
}

function makeSection(
  title: string,
  open: boolean,
  collapsedSummary: () => string,
  bodyBuild: (body: HTMLElement) => void,
  icon?: string,
): HTMLDetailsElement {
  const details = document.createElement('details');
  details.className = 'event-composer__section';
  details.open = open;

  const summary = document.createElement('summary');
  summary.className = 'event-composer__section-summary tap-target';
  summary.dataset.companionFocus = `section-${title}`;

  const titleEl = document.createElement('span');
  titleEl.className = 'event-composer__section-title';
  if (icon) {
    const glyph = document.createElement('i');
    glyph.className = 'event-composer__section-icon';
    glyph.dataset.lucide = icon;
    glyph.setAttribute('aria-hidden', 'true');
    titleEl.appendChild(glyph);
  }
  titleEl.append(title);

  const hint = document.createElement('span');
  hint.className = 'event-composer__section-hint text-footnote';
  hint.textContent = open ? '' : collapsedSummary();

  summary.appendChild(titleEl);
  summary.appendChild(hint);
  const chevron = document.createElement('span');
  chevron.className = 'jin-chevron jin-chevron--disclosure';
  chevron.dataset.direction = 'right';
  chevron.setAttribute('aria-hidden', 'true');
  summary.appendChild(chevron);
  details.appendChild(summary);

  const body = document.createElement('div');
  body.className = 'event-composer__section-body';
  bodyBuild(body);
  details.appendChild(body);

  const refreshHint = (): void => {
    hint.textContent = details.open ? '' : collapsedSummary();
    syncDetailsAria(details);
  };
  details.addEventListener('toggle', refreshHint);
  details.addEventListener('composer-refresh', refreshHint);
  syncDetailsAria(details);

  return details;
}

/** Render shared Composer around an existing EventDraft object (identity preserved). */
export function renderEventComposer(options: ComposerRenderOptions): ComposerView {
  const locale = options.locale ?? resolveEventLocale();
  const draft = options.draft;
  const operationRef = { state: options.operationState ?? ('draft' as EventOperationState) };
  const copy = recurrenceUiCopy(locale);
  const scopes = [...(options.recurrenceScopes ?? [])].filter(
    (s): s is SupportedRecurrenceScope =>
      s === 'this_occurrence' || s === 'entire_series',
  );

  let scopeChosen = scopes.length <= 1;
  if (scopes.length === 1) {
    draft.recurrence_scope = scopes[0];
  }

  const root = document.createElement('div');
  root.className = 'event-composer';
  let selectedDestination = options.destination;
  let destinationResolved = Boolean(options.destination) || !options.destinations?.length;
  let destinationSelect: HTMLSelectElement | null = null;
  const destinationHelp = document.createElement('p');
  destinationHelp.className = 'event-composer__destination-help';
  const touched = new Set<string>();
  let submitted = false;
  let interactionSuspended = false;
  const markTouched = (field: string): void => {
    if (interactionSuspended || !root.isConnected) return;
    touched.add(field);
    refresh();
  };
  const labeled = (label: string, control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, id: string): HTMLLabelElement => {
    control.id = id;
    const wrapper = document.createElement('label');
    wrapper.className = 'event-composer__field';
    wrapper.htmlFor = id;
    const caption = document.createElement('span');
    caption.className = 'form-label';
    caption.textContent = label;
    wrapper.append(caption, control);
    return wrapper;
  };

  // The title is the visual anchor; calendar identity is one compact row.
  const header = document.createElement('header');
  header.className = 'event-composer__header';

  const destination = document.createElement('div');
  destination.className = 'event-composer__destination';
  const swatch = document.createElement('span');
  swatch.className = 'event-composer__color';
  swatch.setAttribute('aria-hidden', 'true');
  swatch.hidden = !options.destination;
  if (options.destination?.color) applyCalendarColor(swatch, options.destination.color);
  destination.appendChild(swatch);

  const destText = document.createElement('div');
  const destName = document.createElement('p');
  destName.className = 'event-composer__calendar-name';
  destName.textContent = options.destination?.name ?? eventMessage('calendar', locale);
  destText.appendChild(destName);
  if (options.destination?.alias && options.destination.alias !== destName.textContent) {
    const alias = document.createElement('p');
    alias.className = 'event-composer__account-alias text-footnote';
    alias.textContent = options.destination.alias;
    destText.appendChild(alias);
  }
  destination.appendChild(destText);
  if (!draft.event_id && options.destinations && (options.destinations.length > 1 || !options.destination)) {
    const select = document.createElement('select');
    select.className = 'form-select event-composer__destination-select';
    select.dataset.companionFocus = 'composer-destination';
    destinationSelect = select;
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = eventMessage('chooseCalendar', locale);
    placeholder.disabled = true;
    select.appendChild(placeholder);
    options.destinations.forEach((choice, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = choice.alias ? `${choice.alias} · ${choice.name}` : choice.name;
      select.appendChild(option);
    });
    const selected = options.destinations.findIndex(choice =>
      choice.accountId === options.destination?.accountId
      && choice.calendarId === options.destination?.calendarId,
    );
    select.value = selected >= 0 && options.destination ? String(selected) : '';
    select.addEventListener('change', () => {
      const choice = options.destinations?.[Number(select.value)];
      if (!choice) return;
      destName.textContent = choice.name;
      const aliasEl = destText.querySelector('.event-composer__account-alias');
      if (choice.alias && choice.alias !== choice.name) {
        if (aliasEl) aliasEl.textContent = choice.alias;
        else {
          const p = document.createElement('p');
          p.className = 'event-composer__account-alias text-footnote';
          p.textContent = choice.alias;
          destText.appendChild(p);
        }
      } else aliasEl?.remove();
      applyCalendarColor(swatch, choice.color ?? 'accent');
      swatch.hidden = false;
      selectedDestination = choice;
      destinationResolved = true;
      options.onDestinationChange?.(choice);
      refresh();
    });
    const calendarRow = labeled(eventMessage('calendar', locale), select, 'event-composer-destination');
    calendarRow.classList.add('event-composer__calendar-row');
    calendarRow.prepend(swatch);
    header.appendChild(calendarRow);
    destination.hidden = true;
  }

  const titleField = document.createElement('div');
  titleField.className = 'event-composer__field';
  const titleLabel = document.createElement('label');
  titleLabel.htmlFor = 'event-composer-title';
  titleLabel.className = 'form-label';
  titleLabel.textContent = eventMessage('title', locale);
  const titleInput = document.createElement('input');
  titleInput.id = 'event-composer-title';
  titleInput.type = 'text';
  titleInput.className = 'form-input event-composer__title-input';
  titleInput.placeholder = eventMessage('eventTitle', locale);
  titleInput.value = draft.title;
  titleInput.dataset.companionFocus = 'composer-title';
  titleInput.addEventListener('input', () => {
    draft.title = titleInput.value;
    options.onDraftChange?.();
    refresh();
  });
  titleInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    submitted = true;
    refresh();
    if (!save.disabled) options.onSave?.();
  });
  titleField.appendChild(titleLabel);
  titleField.appendChild(titleInput);
  header.prepend(titleField);
  if (!destination.hidden) {
    const calendarRow = document.createElement('div');
    calendarRow.className = 'event-composer__calendar-row';
    const label = document.createElement('span');
    label.className = 'form-label';
    label.textContent = eventMessage('calendar', locale);
    calendarRow.append(label, destination);
    header.appendChild(calendarRow);
  }
  header.appendChild(destinationHelp);

  const rangeSummary = document.createElement('p');
  rangeSummary.className = 'event-composer__range-summary';
  rangeSummary.dataset.companionFocus = 'composer-range';

  // This is intentionally a small replaceable region. Resolving a changed wall
  // time is async, but must not replace the composer or steal an input's focus.
  const timeComparison = document.createElement('div');
  timeComparison.className = 'event-composer__time-comparison';
  timeComparison.dataset.eventTimeComparisonRegion = 'true';
  const temporalNote = document.createElement('p');
  temporalNote.className = 'event-composer__temporal-note text-footnote';
  temporalNote.dataset.eventTemporalNote = 'true';
  let temporalPreviewGeneration = 0;
  let latestTemporalPreview: EventTemporalPreviewDto | null = null;
  let temporalPreviewPending = false;
  // Several hosts intentionally do not expose configuration (and test doubles
  // may leave this invoke unset). Start it behind a promise boundary so the
  // optional enhancement can never break the composer itself.
  const timezoneConfig = Promise.resolve().then(() => options.timezoneConfig?.() ?? appConfig()).catch(() => null);
  const refreshTimeComparison = (): void => {
    const generation = ++temporalPreviewGeneration;
    if (draft.temporal.is_all_day || draft.temporal.floating) {
      temporalPreviewPending = false;
      latestTemporalPreview = null;
      timeComparison.replaceChildren();
      temporalNote.textContent = '';
      refresh();
      return;
    }
    latestTemporalPreview = null;
    let previewRequest: Promise<EventTemporalPreviewDto>;
    try {
      // Keep the pending gate synchronous for a genuine bridge request, while
      // still failing open when an older host/mock has no such command.
      previewRequest = (options.temporalPreview ?? eventTemporalPreview)(temporalPreviewInputFromDraft(draft));
      if (!previewRequest || typeof previewRequest.then !== 'function') throw new Error('temporal preview unavailable');
      temporalPreviewPending = true;
      refresh();
    } catch {
      temporalPreviewPending = false;
      refresh();
      return;
    }
    void Promise.all([previewRequest, timezoneConfig])
      .then(([preview, config]) => {
        if (generation !== temporalPreviewGeneration) return;
        temporalPreviewPending = false;
        latestTemporalPreview = preview;
        temporalNote.textContent = [preview.start_note, preview.end_note].filter(Boolean).join(' ');
        if (!config || !preview.start_utc || !preview.end_utc) {
          timeComparison.replaceChildren();
          refresh();
          return;
        }
        const rows = eventTimeComparisonRows({
          startUtc: preview.start_utc,
          endUtc: preview.end_utc,
          sourceTzid: preview.start_tzid,
          displayTz: config.display_tz,
          comparisonTzs: config.comparison_tzs,
          locale,
        });
        // The composer is deliberately narrow. Compact values avoid repeating
        // a full date in every row while the accessible label keeps the complete
        // localized range, timezone identity, and cross-day context.
        timeComparison.replaceChildren(renderEventTimeComparison(rows, { compact: true }) ?? '');
        refresh();
      })
      .catch(() => {
        if (generation === temporalPreviewGeneration) {
          temporalPreviewPending = false;
          latestTemporalPreview = null;
          timeComparison.replaceChildren();
          temporalNote.textContent = '';
          refresh();
        }
      });
  };

  let changeSummaryEl: HTMLElement | null = null;
  if (options.changeSummary) {
    changeSummaryEl = document.createElement('div');
    changeSummaryEl.className = 'event-composer__change-summary';
    changeSummaryEl.dataset.companionFocus = 'composer-change-summary';
    const heading = document.createElement('p');
    heading.className = 'event-composer__change-summary-title';
    heading.textContent = eventMessage('changeSummary', locale);
    const before = document.createElement('p');
    before.className = 'event-composer__change-before text-footnote';
    before.textContent = `${eventMessage('changeBefore', locale)}: ${options.changeSummary.before}`;
    const after = document.createElement('p');
    after.className = 'event-composer__change-after';
    after.textContent = `${eventMessage('changeAfter', locale)}: ${options.changeSummary.after}`;
    changeSummaryEl.append(heading, before, after);
    header.appendChild(changeSummaryEl);
  }

  root.appendChild(header);

  const body = document.createElement('div');
  body.className = 'event-composer__body';

  // When (open by default)
  const startDate = document.createElement('input');
  startDate.type = 'date';
  startDate.className = 'form-input';
  startDate.value = draft.temporal.start_date;
  startDate.dataset.companionFocus = 'composer-start-date';
  const endDate = document.createElement('input');
  endDate.type = 'date';
  endDate.className = 'form-input';
  endDate.value = draft.temporal.end_date;
  endDate.dataset.companionFocus = 'composer-end-date';
  const startTime = document.createElement('input');
  startTime.type = 'time';
  startTime.className = 'form-input';
  startTime.value = draft.temporal.start_time;
  startTime.dataset.companionFocus = 'composer-start-time';
  const endTime = document.createElement('input');
  endTime.type = 'time';
  endTime.className = 'form-input';
  endTime.value = draft.temporal.end_time;
  endTime.dataset.companionFocus = 'composer-end-time';
  const allDayControl = createJinCheckbox(eventMessage('allDay', locale), 'event-composer__all-day');
  const allDay = allDayControl.input;
  allDay.checked = draft.temporal.is_all_day;
  const timezone = document.createElement('input');
  timezone.type = 'text';
  timezone.className = 'form-input';
  timezone.value = draft.temporal.timezone;
  timezone.autocomplete = 'off';
  timezone.spellcheck = false;
  timezone.dataset.companionFocus = 'composer-timezone';

  const syncTemporal = (): void => {
    draft.temporal.start_date = startDate.value;
    draft.temporal.end_date = endDate.value;
    draft.temporal.start_time = startTime.value || draft.temporal.start_time;
    draft.temporal.end_time = endTime.value || draft.temporal.end_time;
    draft.temporal.is_all_day = allDay.checked;
    const previousStartTimezone = draft.temporal.timezone;
    const nextTimezone = timezone.value || previousStartTimezone;
    const shouldMirrorEndTimezone = !draft.temporal.end_timezone || draft.temporal.end_timezone === previousStartTimezone;
    draft.temporal.timezone = nextTimezone;
    if (shouldMirrorEndTimezone) draft.temporal.end_timezone = nextTimezone;
    options.onDraftChange?.();
    refreshTimeComparison();
    refresh();
  };
  for (const el of [startDate, endDate, startTime, endTime, timezone]) {
    el.addEventListener('input', syncTemporal);
  }
  for (const el of [startDate, startTime]) el.addEventListener('blur', () => markTouched('start'));
  for (const el of [endDate, endTime]) el.addEventListener('blur', () => markTouched('end'));
  timezone.addEventListener('blur', () => markTouched('start'));
  allDay.addEventListener('change', syncTemporal);

  const temporal = document.createElement('div');
  temporal.className = 'event-composer__temporal';
  temporal.appendChild(allDayControl.element);
  const timeRow = (label: string, date: HTMLInputElement, time: HTMLInputElement, dateLabel: string, timeLabel: string, id: string): HTMLElement => {
    const row = document.createElement('div');
    row.className = 'event-composer__time-row';
    const title = document.createElement('span');
    title.className = 'event-composer__time-row-label';
    title.textContent = label;
    const dateField = labeled(dateLabel, date, `event-composer-${id}-date`);
    const timeField = labeled(timeLabel, time, `event-composer-${id}-time`);
    dateField.classList.add('event-composer__temporal-field');
    timeField.classList.add('event-composer__temporal-field');
    row.append(title, dateField, timeField);
    return row;
  };
  temporal.append(
    timeRow(eventMessage('start', locale), startDate, startTime, eventMessage('startDate', locale), eventMessage('startTime', locale), 'start'),
    timeRow(eventMessage('end', locale), endDate, endTime, eventMessage('endDate', locale), eventMessage('endTime', locale), 'end'),
  );
  temporal.append(timeComparison, temporalNote);
  const zoneSection = makeSection(eventMessage('timeZone', locale), false, () => draft.temporal.timezone, section => {
    const timezoneField = labeled(eventMessage('timeZone', locale), timezone, 'event-composer-timezone');
    section.appendChild(timezoneField);
    enhanceTimezonePicker(timezone);
  }, 'clock');
  zoneSection.classList.add('event-composer__zone');
  temporal.appendChild(zoneSection);
  body.appendChild(temporal);

  // Guests
  const guestsText = document.createElement('textarea');
  guestsText.className = 'form-textarea event-composer__guests-input';
  guestsText.dataset.companionFocus = 'composer-guests';
  guestsText.placeholder = 'a@example.com, b@example.com';
  const attendeeBaseline = draft.attendee_baseline ?? [];
  const displayedAttendees = draft.attendees ?? attendeeBaseline;
  guestsText.value = displayedAttendees
    .filter(attendee => !attendee.self && !attendee.organizer && !attendee.resource)
    .map((attendee) => attendee.email ?? '')
    .filter(Boolean)
    .join(', ');
  const isGoogleRoute = (): boolean => Boolean(selectedDestination?.accountId && selectedDestination?.calendarId);
  const attendeeEditingAllowed = (): boolean => !draft.event_id || (isGoogleRoute() && options.attendeeEditingAllowed === true);
  guestsText.disabled = draft.attendees_omitted === true || !attendeeEditingAllowed();
  guestsText.addEventListener('input', () => {
    const emails = guestsText.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    // Only mark attendees dirty when the user edits this control.
    setAttendees(draft, preserveAttendeeMetadata(emails, attendeeBaseline));
    options.onDraftChange?.();
    refresh();
  });
  guestsText.addEventListener('blur', () => markTouched('attendees'));

  const guestCount = (): number => (draft.attendees ?? attendeeBaseline)
    .filter(attendee => !attendee.self && !attendee.organizer && !attendee.resource).length;
  const validGuestEmail = (email: string | undefined): boolean => Boolean(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
  const baselineEmails = new Set(attendeeBaseline
    .map(attendee => attendee.email?.toLocaleLowerCase())
    .filter((email): email is string => Boolean(email)));
  const draftHasNewHumanGuest = (): boolean => draft.attendees?.some(attendee =>
    !attendee.self
    && !attendee.organizer
    && !attendee.resource
    && validGuestEmail(attendee.email)
    && !baselineEmails.has(attendee.email!.toLocaleLowerCase()),
  ) === true;
  const hasGuestUpdates = (): boolean => {
    const canEditGoogleGuests = isGoogleRoute() && options.guestUpdateEditable === true;
    if (!isGoogleRoute()) return false;
    if (!draft.event_id) return draft.attendees?.some(attendee =>
      !attendee.self && !attendee.organizer && !attendee.resource && validGuestEmail(attendee.email),
    ) === true;
    const persistedGuestUpdateAvailable = draft.recurrence_scope === 'entire_series'
      ? options.seriesGuestUpdateAvailable ?? (options.eventIsSeriesMaster ? options.guestUpdateAvailable : undefined)
      : options.guestUpdateAvailable;
    if (persistedGuestUpdateAvailable !== undefined) {
      return persistedGuestUpdateAvailable || (canEditGoogleGuests && draftHasNewHumanGuest());
    }
    return canEditGoogleGuests && draftHasNewHumanGuest();
  };
  // Delivery is part of the pending Google edit, so never hide it behind a
  // collapsed disclosure when core knows the event has affected guests.
  const guestsOpen = hasGuestUpdates();
  let guestUpdatesField: HTMLElement | null = null;
  const guestsSection = makeSection(
      eventMessage('guestsAndUpdates', locale),
      guestsOpen,
      () => {
        const count = guestCount();
        const summary = eventMessageFormat('guestSummary', { count }, locale);
        return hasGuestUpdates()
          ? `${summary} · ${guestPolicyLabel(draft.guest_update_policy, locale)}`
          : summary;
      },
      (section) => {
        section.appendChild(labeled(eventMessage('attendees', locale), guestsText, 'event-composer-guests'));
        if (draft.attendees_omitted) {
          const limited = document.createElement('p');
          limited.className = 'form-help';
          limited.textContent = eventMessage('attendeeListLimited', locale);
          section.appendChild(limited);
        }
        const updates = document.createElement('select');
        updates.className = 'form-select event-composer__guest-updates';
        updates.dataset.companionFocus = 'composer-guest-updates';
        updates.append(
          new Option(eventMessage('notifyAllGuests', locale), 'all'),
          new Option(eventMessage('notifyExternalGuests', locale), 'external_only'),
          new Option(eventMessage('notifyNoGuests', locale), 'none'),
        );
        updates.value = draft.guest_update_policy;
        updates.addEventListener('change', () => {
          draft.guest_update_policy = updates.value === 'external_only' || updates.value === 'none'
            ? updates.value
            : 'all';
          options.onDraftChange?.();
          refresh();
        });
        guestUpdatesField = labeled(eventMessage('notifyGuests', locale), updates, 'event-composer-guest-updates');
        section.appendChild(guestUpdatesField);
      },
      'users-round',
  );
  body.appendChild(guestsSection);

  // Google Meet
  const meetSelect = document.createElement('select');
  meetSelect.className = 'form-select';
  meetSelect.dataset.companionFocus = 'composer-meet';
  const hasMeeting = Boolean(options.conferenceData || options.existingMeetingHref);
  const canAddMeet = (): boolean => {
    if (options.conferenceCapabilities) return options.conferenceCapabilities.can_add_conference;
    const types = selectedDestination?.allowedConferenceSolutionTypes;
    return Boolean(selectedDestination?.accountId) && (!types?.length || types.includes('hangoutsMeet'));
  };
  const canRemove = options.conferenceCapabilities?.can_remove_conference ?? hasMeeting;
  for (const [value, label, enabled] of [
    ['preserve', hasMeeting ? eventMessage('keepMeeting', locale) : eventMessage('noVideoMeeting', locale), true],
    ['add', eventMessage('requestMeet', locale), canAddMeet()],
    ['remove', eventMessage('removeMeeting', locale), canRemove],
  ] as const) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    opt.disabled = !enabled && draft.conference_intent.kind !== value;
    meetSelect.appendChild(opt);
  }
  meetSelect.value = draft.conference_intent.kind;
  meetSelect.addEventListener('change', () => {
    if (meetSelect.value === 'add') setConferenceIntent(draft, { kind: 'add', solution_type: 'hangoutsMeet' });
    else if (meetSelect.value === 'remove') setConferenceIntent(draft, { kind: 'remove' });
    else setConferenceIntent(draft, { kind: 'preserve' });
    options.onDraftChange?.();
    refresh();
  });

  const meetSummary = (): string => {
    if (draft.conference_intent.kind === 'add') return eventMessage('meetRequested', locale);
    if (draft.conference_intent.kind === 'remove') return eventMessage('meetRemovalRequested', locale);
    if (options.conferenceData?.pendingCreateRequest || options.conferenceData?.createRequest?.status?.statusCode === 'pending') {
      return eventMessage('creatingMeet', locale);
    }
    return eventMessage(hasMeeting ? 'existingMeeting' : 'noVideoMeeting', locale);
  };
  const meetOpen =
    draft.conference_intent.kind !== 'preserve';
  body.appendChild(
    makeSection(eventMessage('googleMeet', locale), meetOpen, meetSummary, (section) => {
      section.appendChild(labeled(eventMessage('googleMeet', locale), meetSelect, 'event-composer-meet'));
    }, 'video'),
  );

  // Repeat — gated by recurrence scope + pattern support (AC-031/032)
  const patternSupported = options.recurrencePatternSupported === true;
  const isCreate = !draft.event_id;
  const repeatSelect = document.createElement('select');
  repeatSelect.className = 'form-select';
  repeatSelect.dataset.companionFocus = 'composer-repeat';
  for (const [value, label] of [
    ['none', copy.none],
    ['daily', copy.daily],
    ['weekly', copy.weekly],
    ['monthly', copy.monthly],
    ['yearly', copy.yearly],
  ] as const) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    repeatSelect.appendChild(opt);
  }
  if (draft.recurrence) {
    repeatSelect.value = draft.recurrence.frequency;
  } else {
    repeatSelect.value = 'none';
  }
  repeatSelect.addEventListener('change', () => {
    setRecurrence(draft, recurrenceFromRepeatValue(repeatSelect.value));
    options.onDraftChange?.();
    refresh();
  });
  const repeatSection = makeSection(
    isCreate ? copy.repeat : eventMessage('seriesPattern', locale),
    Boolean(draft.recurrence) || draft.recurrence_changed,
    () => (draft.recurrence ? recurrenceLabel(draft.recurrence, locale) : copy.none),
    (section) => {
      section.appendChild(labeled(copy.repeat, repeatSelect, 'event-composer-repeat'));
    },
    'repeat',
  );
  body.appendChild(repeatSection);

  function syncPatternAvailability(): void {
    if (isCreate) {
      repeatSection.hidden = false;
      repeatSelect.disabled = false;
      return;
    }
    // Existing event without recurrence scopes: keep ordinary repeat controls.
    if (scopes.length === 0) {
      repeatSection.hidden = false;
      repeatSelect.disabled = false;
      return;
    }
    // AC-031: this_occurrence → master pattern unavailable.
    const scope = scopeChosen ? draft.recurrence_scope : null;
    if (!scopeChosen || scope === 'this_occurrence') {
      repeatSection.hidden = true;
      repeatSelect.disabled = true;
      return;
    }
    // AC-032: entire_series + recurrence_pattern_supported → expose editor.
    if (scope === 'entire_series' && patternSupported) {
      repeatSection.hidden = false;
      repeatSelect.disabled = false;
      return;
    }
    repeatSection.hidden = true;
    repeatSelect.disabled = true;
  }

  // Location & notes
  const locationInput = document.createElement('input');
  locationInput.type = 'text';
  locationInput.className = 'form-input';
  locationInput.value = draft.location;
  locationInput.dataset.companionFocus = 'composer-location';
  locationInput.addEventListener('input', () => {
    draft.location = locationInput.value;
    options.onDraftChange?.();
    refresh();
  });
  const notesInput = document.createElement('textarea');
  notesInput.className = 'form-textarea';
  notesInput.value = draft.description;
  notesInput.dataset.companionFocus = 'composer-notes';
  notesInput.addEventListener('input', () => {
    draft.description = notesInput.value;
    options.onDraftChange?.();
    refresh();
  });
  const locationOpen = Boolean(draft.location || draft.description);
  body.appendChild(
    makeSection(
      eventMessage('locationAndNotes', locale),
      locationOpen,
      () => {
        const parts: string[] = [];
        if (draft.location) parts.push(draft.location);
        if (draft.description) parts.push(eventMessage('notesAdded', locale));
        return parts.join(' · ') || eventMessage('location', locale);
      },
      (section) => {
        section.appendChild(labeled(eventMessage('location', locale), locationInput, 'event-composer-location'));
        section.appendChild(labeled(eventMessage('description', locale), notesInput, 'event-composer-notes'));
      },
      'map-pin',
    ),
  );

  // Apply-to when more than one scope
  let scopeField: HTMLElement | null = null;
  if (scopes.length > 1) {
    scopeField = renderRecurrenceScope({
      scopes,
      value: scopeChosen ? draft.recurrence_scope : null,
      name: 'event-composer-recurrence-scope',
      legend: eventMessage('applyTo', locale),
      className: 'event-composer__apply-to',
      locale,
      onChange: (scope) => {
        setRecurrenceScope(draft, scope);
        scopeChosen = true;
        options.onDraftChange?.();
        refresh();
      },
    });
    body.appendChild(scopeField);
  }

  root.appendChild(body);

  // Field errors
  const errorsEl = document.createElement('ul');
  errorsEl.className = 'event-composer__errors';
  errorsEl.id = 'event-composer-errors';
  root.appendChild(errorsEl);

  // Footer: Cancel + primary (status owned by companion shell)
  const footer = document.createElement('footer');
  footer.className = 'event-composer__footer';

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn-secondary tap-target event-composer__cancel';
  cancel.textContent = eventMessage('cancel', locale);
  cancel.dataset.companionFocus = 'composer-cancel';
  cancel.addEventListener('click', () => options.onCancel?.());
  footer.appendChild(cancel);

  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'btn-primary tap-target event-composer__save';
  save.dataset.companionFocus = 'composer-save';
  save.addEventListener('click', () => {
    submitted = true;
    refresh();
    if (!save.disabled) options.onSave?.();
  });
  footer.appendChild(save);

  root.appendChild(footer);

  function refresh(): void {
    rangeSummary.textContent = clockSummary(draft, locale);
    syncPatternAvailability();
    guestsText.disabled = draft.attendees_omitted === true || !attendeeEditingAllowed();
    startTime.disabled = draft.temporal.is_all_day;
    endTime.disabled = draft.temporal.is_all_day;
    timezone.disabled = draft.temporal.is_all_day || draft.temporal.floating;
    const addOption = meetSelect.querySelector<HTMLOptionElement>('option[value="add"]');
    if (addOption) addOption.disabled = !canAddMeet() && draft.conference_intent.kind !== 'add';

    const busy = isBusy(operationRef.state);
    cancel.disabled = busy || operationRef.state === 'persisting';
    save.textContent = primaryLabel(draft, locale);

    const validation = validateDraft(draft, latestTemporalPreview ?? undefined);
    const emails = draft.attendees?.map(attendee => attendee.email ?? '').filter(Boolean) ?? [];
    const invalidEmail = emails.find(email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    const guestError = invalidEmail
      ? eventMessageFormat('invalidGuestEmail', { email: invalidEmail }, locale)
      : emails.length > 200 ? eventMessage('tooManyGuests', locale) : null;
    const requiresGoogle = !draft.event_id && (
      emails.length > 0 || draft.conference_intent.kind !== 'preserve' || Boolean(draft.recurrence)
    );
    const destinationError = requiresGoogle && !selectedDestination?.accountId
      ? eventMessage('googleDestinationRequired', locale) : null;
    destinationHelp.textContent = destinationError ?? '';
    errorsEl.replaceChildren();
    titleInput.removeAttribute('aria-invalid');
    titleInput.removeAttribute('aria-describedby');
    for (const control of [startDate, startTime, endDate, endTime, timezone]) {
      control.removeAttribute('aria-invalid');
      control.removeAttribute('aria-describedby');
    }
    for (const error of validation.errors) {
      const relevant = error.field === 'duration' ? ['start', 'end'] : [error.field];
      if (!submitted && !relevant.some(field => touched.has(field))) continue;
      const item = document.createElement('li');
      item.textContent = error.field === 'title' && error.code === 'required'
        ? eventMessage('titleRequired', locale)
        : error.message;
      item.dataset.field = error.field;
      errorsEl.appendChild(item);
      const controls = error.field === 'title' ? [titleInput]
        : error.field === 'start' ? [startDate, startTime]
          : error.field === 'end' ? [endDate, endTime]
            : error.field === 'duration' ? [endDate, endTime]
              : error.field === 'start_tzid' || error.field === 'end_tzid' ? [timezone] : [];
      for (const control of controls) {
        control.setAttribute('aria-invalid', 'true');
        control.setAttribute('aria-describedby', errorsEl.id);
      }
    }
    if (guestError && (submitted || touched.has('attendees'))) {
      const item = document.createElement('li');
      item.textContent = guestError;
      errorsEl.appendChild(item);
      guestsText.setAttribute('aria-invalid', 'true');
      guestsText.setAttribute('aria-describedby', errorsEl.id);
    } else {
      guestsText.removeAttribute('aria-invalid');
      guestsText.removeAttribute('aria-describedby');
    }
    root.querySelectorAll<HTMLDetailsElement>('.event-composer__section').forEach(section => {
      section.dispatchEvent(new Event('composer-refresh'));
    });
    if (guestUpdatesField) {
      guestUpdatesField.hidden = !hasGuestUpdates();
      if (!guestUpdatesField.hidden) guestsSection.open = true;
    }

    const scopeOk = scopes.length <= 1 || scopeChosen;
    save.disabled =
      busy
      || temporalPreviewPending
      || !validation.valid
      || Boolean(guestError)
      || Boolean(destinationError)
      || !scopeOk
      || !destinationResolved
      || (!isDirty(draft) && Boolean(draft.event_id));
  }

  refreshTimeComparison();

  refresh();

  return {
    root,
    footer,
    refresh,
    setOperationState(state: EventOperationState) {
      operationRef.state = state;
      refresh();
    },
    scopeResolved: () => scopes.length <= 1 || scopeChosen,
    showValidation: () => { submitted = true; refresh(); },
    requireDestinationChoice: () => {
      destinationResolved = false;
      if (destinationSelect) {
        destinationSelect.selectedOptions[0].disabled = true;
        destinationSelect.value = '';
        destinationSelect.focus({ preventScroll: true });
      }
      refresh();
    },
    setInteractionSuspended: (suspended: boolean) => { interactionSuspended = suspended; },
  };
}
