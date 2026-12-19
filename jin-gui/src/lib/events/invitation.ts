/** Shared RSVP control contract for Event detail and Notification Center. */

import type { NotificationItemDto } from '../../types/dto';
import { eventMessage, eventMessageFormat } from './locale';

export type InvitationResponseChoice = 'allow' | 'maybe' | 'refuse';

export type InvitationResponseFeedback = {
  message: string;
  tone: 'pending' | 'success' | 'error';
  animate: boolean;
};

export interface InvitationResponseControlState {
  confirmedResponse: string;
  requestedResponse: string | null;
  pending: boolean;
  /** A request dispatched during this rendered interaction, not a durable queue. */
  sending?: boolean;
  available: boolean;
  disabledReason?: string | null;
}

export interface InvitationResponseControlOptions {
  onRespond?: (choice: InvitationResponseChoice, control: HTMLButtonElement) => void;
  actionPrefix?: string;
}

const choices: Array<{ choice: InvitationResponseChoice; label: string; response: string }> = [
  { choice: 'allow', label: 'Accept', response: 'accepted' },
  { choice: 'maybe', label: 'Maybe', response: 'tentative' },
  { choice: 'refuse', label: 'Decline', response: 'declined' },
];

function responseLabel(response: string): string {
  switch (response) {
    case 'needsAction': return 'Awaiting your response';
    case 'accepted': return 'Accepted';
    case 'tentative': return 'Maybe';
    case 'declined': return 'Declined';
    default: return response;
  }
}

function responseSubmissionLabel(response: string): string {
  switch (response) {
    case 'accepted': return 'acceptance';
    case 'tentative': return 'Maybe response';
    case 'declined': return 'decline';
    default: return 'response';
  }
}

/** Provider-authoritative terminal feedback shared by both RSVP surfaces. */
export function invitationResponseFeedback(
  item: NotificationItemDto,
  choice: InvitationResponseChoice,
  includeTitle = false,
): InvitationResponseFeedback {
  const expected = choice === 'allow' ? 'accepted' : choice === 'maybe' ? 'tentative' : 'declined';
  if (
    item.kind === 'calendar_invitation'
    && item.status === 'acted'
    && item.action_state === 'succeeded'
    && item.provider_response_status === expected
  ) {
    const label = expected === 'accepted' ? eventMessage('notificationResponseAccepted')
      : expected === 'tentative' ? eventMessage('notificationResponseMaybe') : eventMessage('notificationResponseDeclined');
    return {
      message: includeTitle
        ? eventMessageFormat('notificationGoogleConfirmed', { response: label, title: item.title })
        : eventMessageFormat('notificationGoogleConfirmedShort', { response: label }),
      tone: 'success',
      animate: true,
    };
  }
  if (item.kind === 'calendar_invitation' && (item.status === 'action_pending' || item.action_state === 'queued' || item.action_state === 'sending')) {
    return { message: eventMessage('notificationResponsePending'), tone: 'pending', animate: false };
  }
  return {
    message: eventMessage('notificationNoConfirmation'),
    tone: 'error',
    animate: false,
  };
}

/**
 * Render one truthful RSVP group. The parent owns dispatch and recurrence
 * scope selection; this primitive owns labels, selected state and pending copy.
 */
export function renderInvitationResponseControls(
  state: InvitationResponseControlState,
  options: InvitationResponseControlOptions = {},
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'invitation-response';
  const responseState = state.sending ? 'sending'
    : state.pending ? 'queued'
      : state.confirmedResponse === 'needsAction' ? 'idle' : 'confirmed';
  section.dataset.responseState = responseState;
  const heading = document.createElement('h3');
  heading.className = 'invitation-response__title';
  heading.textContent = 'Respond';
  section.appendChild(heading);
  const group = document.createElement('div');
  group.className = 'notifications-rsvp-actions invitation-response__actions';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Invitation response');
  const busy = state.pending || state.sending === true;
  group.setAttribute('aria-busy', String(busy));
  for (const item of choices) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = item.choice === 'allow' ? 'btn-primary tap-target' : 'btn-secondary tap-target';
    button.textContent = item.label;
    button.dataset.notificationAction = `${options.actionPrefix ?? 'respond'}-${item.choice}`;
    button.dataset.response = item.choice;
    // An attempted response is only selected while it is actively in flight
    // or durably queued. Once it has failed or completed, provider truth wins.
    const selected = ((state.sending === true || state.pending) && state.requestedResponse === item.response)
      || (!state.pending && state.sending !== true && state.confirmedResponse === item.response);
    button.setAttribute('aria-pressed', String(selected));
    button.disabled = !state.available || busy;
    button.addEventListener('click', () => options.onRespond?.(item.choice, button));
    group.appendChild(button);
  }
  section.appendChild(group);
  const copy = document.createElement('p');
  copy.className = 'invitation-response__state';
  copy.dataset.responseState = responseState;
  copy.setAttribute('role', 'status');
  copy.setAttribute('aria-live', 'polite');
  if (state.sending && state.requestedResponse) {
    copy.textContent = `Sending your ${responseSubmissionLabel(state.requestedResponse)} to Google Calendar. Awaiting confirmation.`;
  } else if (state.pending && state.requestedResponse) {
    copy.textContent = `Response queued: ${responseLabel(state.requestedResponse)}. Awaiting Google confirmation.`;
  } else if (state.disabledReason) {
    copy.textContent = `Response unavailable: ${state.disabledReason}`;
  } else {
    copy.textContent = `Current response: ${responseLabel(state.confirmedResponse)}.`;
  }
  section.appendChild(copy);
  return section;
}
