---
eidolon: ramza
kind: spec
version: 1
created_at: 2026-12-11
---

# Immediate, provider-confirmed invitation responses

## Scope

Intent class: BUG_SPEC.

When a person chooses Accept, Maybe, or Decline from Notification Center or Event detail, Jin must acknowledge the click immediately, durably record the exact intent, and attempt delivery to Google in the same command. The immediate UI state describes an operation in progress. Jin reports a completed response only after Google returns and Jin imports a matching self-attendee response.

The delivery scope is one RSVP operation on one routed event, account, and calendar. Existing credential, route-generation, ETag, recurrence, and idempotency guards remain authoritative. Unrelated event edits and other outbox operations are outside the command's write scope. Tests use scripted HTTP only.

## Approach

Extend the existing native respond and retry commands from “enqueue only” to “enqueue, deliver this operation, import provider state, return the refreshed item.” Keep the durable outbox as the recovery boundary. Extend the shared invitation controls with an explicit sending state and derive all terminal copy from the returned provider and action state.

## Interaction and delivery contract

1. On activation, the chosen control becomes visibly selected, all response controls become disabled, and inline live feedback names the requested response as sending.
2. Core persists the RSVP intent before attempting provider delivery. The native command then drains only that operation through the established Google delivery guard.
3. A successful command result requires an acted notification with a succeeded action attempt and a provider response matching the requested self-attendee status. Jin imports that provider response before refreshing Notification Center, Event detail, Today, and Calendar facts.
4. A durable but unconfirmed intent remains pending or retryable. The UI states that Google has not confirmed it and offers Retry when eligible. It never presents the requested response as the current provider response.
5. Stale versions, changed routes or credentials, provider conflicts, missing invitations, and mismatched provider responses surface their latest truthful item state. They do not become generic success.
6. Recurring invitations retain the scope chooser. Keyboard activation, focus recovery, selection changes, duplicate activation, and retry use the same state contract in Notification Center and Event detail.

## Stories

### Story 1: A response that visibly starts

As an invitee, I want the chosen response to react immediately so I know Jin received my click.

### Story 2: Confirmation that reflects Google

As an invitee, I want Accepted, Maybe, or Declined to appear only after Google confirms it so Jin never misrepresents my calendar state.

### Story 3: Recover without duplicate responses

As an invitee, I want a clear retry path after network or provider failure so I can finish the response safely without sending unrelated changes.

## Acceptance Criteria

### AC-RSVP-01 (event-driven)
GIVEN an eligible invitation awaits a response
WHEN the person activates Accept, Maybe, or Decline
THEN Jin SHALL immediately show the chosen response as sending, disable duplicate response actions, and expose the progress through visible inline text and a polite live region
VERIFY: Notification Center and Event detail controller tests covering mouse and keyboard activation before the native promise resolves

### AC-RSVP-02 (event-driven)
GIVEN a response intent has been persisted for a routed Google invitation
WHEN the native response command continues
THEN Jin SHALL deliver only that operation to its exact account, calendar, event, recurrence identity, and route generation without draining unrelated outbox work
VERIFY: scripted HTTP integration with a second pending operation on the same event and another destination

### AC-RSVP-03 (state-driven)
GIVEN Google acknowledges the requested RSVP and a follow-up provider read contains the matching self-attendee response
WHEN the command completes
THEN Jin SHALL import the confirmed provider state, mark the action succeeded, return the refreshed acted notification, and show the confirmed response across Notification Center and Event detail
VERIFY: scripted PATCH and confirmation-read test plus cross-surface DTO/render assertions

### AC-RSVP-04 (unwanted-behavior)
GIVEN the RSVP is durably queued but Google cannot be reached or has not confirmed the requested response
WHEN delivery returns offline, retryable, or mismatched state
THEN Jin SHALL NOT claim Accepted, Maybe, or Declined as confirmed and SHALL show that confirmation failed or remains queued with a usable Retry action when eligible
VERIFY: offline, non-2xx, mismatched-response, and retry-success tests asserting returned structured item state and inline copy

### AC-RSVP-05 (state-driven)
GIVEN the invitation version, ETag, credential generation, route generation, self attendee, recurrence identity, or provider response changes during delivery
WHEN Jin validates or reconciles the operation
THEN Jin SHALL preserve the established conflict and eligibility guards, display the latest truthful response or actionable error, and leave unrelated canonical and outbox state unchanged
VERIFY: stale-version, 412, reauthentication, changed-route, cancelled or ended invitation, and superseded-response scripted regressions

### AC-RSVP-06 (event-driven)
GIVEN a recurring invitation supports more than one response scope
WHEN the person chooses a response
THEN Jin SHALL require an explicit occurrence-or-series choice before enqueueing and SHALL restore focus without sending when the dialog is cancelled
VERIFY: mouse and keyboard dialog tests for confirm, cancel, Escape, and focus return

### AC-RSVP-07 (unwanted-behavior)
GIVEN the same operation is retried or activated twice
WHEN Jin processes its operation ID and current item state
THEN Jin SHALL remain idempotent, prevent duplicate provider writes, and keep controls unavailable after an acted response until a new provider response cycle exists
VERIFY: duplicate-operation, concurrent-activation, acted-item, and new-response-cycle tests

### AC-RSVP-08 (state-driven)
GIVEN response delivery succeeds, fails, or remains retryable while the person changes notification selection or filter
WHEN the asynchronous result arrives
THEN Jin SHALL update the correct invitation, preserve valid selection and focus, and expose zero silent failures or stale success messages
VERIFY: controller race tests, accessibility snapshot, responsive browser pass, and console inspection

## Rejected Alternatives

- Waiting for an unrelated full calendar sync leaves the response indefinitely ambiguous.
- Showing the requested response as confirmed before Google acknowledgement creates false calendar state.
- Draining every pending operation for the event broadens a single RSVP into unrelated writes.
- Requiring a second confirmation for a non-recurring invitation adds latency without resolving provider uncertainty.

## Risks

| Risk | Tag | Mitigation |
|---|---|---|
| UI claims acceptance before provider confirmation | P0 | Separate sending, queued, and confirmed states and require matching provider facts for success. |
| Targeted RSVP sends unrelated changes | P0 | Drain by operation ID and assert untouched neighboring outbox rows. |
| Network delay freezes the WebView | P0 | Run native delivery on the blocking worker and render pending state immediately. |
| Stale async response updates the wrong notification | P1 | Reconcile by item and operation identity, then reload the latest item. |
| Retry produces duplicate writes | P1 | Preserve operation-id idempotency and existing sending recovery. |

## Confidence

The failure maps directly to an established durable RSVP outbox whose native command previously stopped after enqueueing. Jin already has guarded provider delivery, provider-state import, structured notification errors, and shared RSVP controls. The change is bounded to invoking that delivery immediately and making its explicit state machine visible.
