---
eidolon: ramza
kind: spec
version: 1
created_at: 2026-12-11
---

# Responsive action feedback for invitations and notifications

## Scope

Intent class: CHANGE.

Jin should make a completed action feel immediately acknowledged without implying that Google has confirmed an RSVP before it has. Notification Center and Event detail already expose truthful sending, queued, confirmed, and failed states. This change adds restrained motion and state styling to those existing contracts.

The shared Notification Center mutation path covers invitation responses, Retry, Mark read, Defer, Dismiss, and Mark done. Those actions receive the same interaction rhythm when they complete locally. Invitation confirmation remains provider-authoritative. Event detail receives the same RSVP pending and confirmed treatment.

The change is presentation-only. It does not alter RSVP delivery, recurrence scope, retry eligibility, notification persistence, provider writes, or calendar state. Motion is transient interaction state and is never inferred from a persisted acted item when the view is opened later.

Complexity: standard. The work is bounded to the shared invitation renderer, the two owning controllers, their closest styles, and focused tests.

## Approach

Use the existing button pressed state, `aria-busy`, live regions, `.jin-status-message`, semantic feedback colors, and Jin motion tokens as one sequence:

1. Activation gives the chosen control a small tactile press and immediately changes the inline status to the named operation in progress.
2. Pending delivery keeps a compact activity cue beside the truthful status text. The cue does not block browsing or obscure the controls.
3. A successful mutation produces one short completion cue in the route feedback area. The message names the action and, where the originating row may disappear, its invitation or notification title.
4. Confirmed RSVP styling is derived only from the returned provider response. Accepted, Maybe, and Declined are all neutral completed outcomes, with semantic success reserved for completion rather than the chosen response meaning.
5. Queued and failed states settle into readable static feedback. Retry remains a normal focusable control when the existing capability permits it.

The one-shot completion cue is controller-owned ephemeral state keyed to the operation that just returned. It clears after presentation or navigation and does not replay from stored notification status. Shared controls expose state through data attributes or typed render options rather than text-matching selectors.

`prefers-reduced-motion` and Jin's explicit reduced-motion setting remove translation, scale, spinning, and pulsing. The same state change remains visible through text, pressed state, border or outline, and semantic color. Forced-colors presentation uses system outlines and text rather than color-only feedback.

## Stories

### Story 1: Feel the click land

As a person responding to an invitation, I want immediate tactile and progress feedback so I know Jin received my choice.

Timebox: 1d. Risk tag: P1. Executor hint: standard tier; extend the existing state renderer and controller operation identity.

### Story 2: Recognize the confirmed outcome

As a person waiting for Google, I want a calm completion cue when the response is confirmed so the final state is unmistakable even if the invitation leaves the inbox.

Timebox: 1d. Risk tag: P0. Executor hint: standard tier; derive success from the returned provider-confirmed item and retain the originating label in ephemeral feedback.

### Story 3: Keep every notification action coherent

As a person handling Notification Center, I want Mark read, Defer, Dismiss, Mark done, and Retry to share the same completion rhythm so the screen feels consistent.

Timebox: 1d. Risk tag: P1. Executor hint: standard tier; reuse the shared mutation path without changing action semantics.

## Acceptance Criteria

### AC-MOTION-01 (event-driven)
GIVEN an enabled RSVP choice is visible in Notification Center or Event detail
WHEN the person activates Accept, Maybe, or Decline
THEN Jin SHALL immediately render the chosen control as pressed with a visible in-progress cue
VERIFY: controller DOM test with a deferred native promise before resolution

### AC-MOTION-02 (state-driven)
GIVEN an RSVP operation is waiting for provider confirmation
WHEN the pending state is rendered
THEN Jin SHALL display a compact activity cue beside text that names the requested response as awaiting confirmation
VERIFY: shared invitation-render test plus desktop and 390-pixel browser snapshots

### AC-MOTION-03 (event-driven)
GIVEN Google returns a matching confirmed attendee response
WHEN the RSVP operation resolves
THEN Jin SHALL present one transient completion cue that names the confirmed response and originating invitation
VERIFY: delayed scripted-success controller test after the acted invitation leaves the current list

### AC-MOTION-04 (unwanted-behavior)
GIVEN a persisted invitation was completed before the current view opened
WHEN Notification Center or Event detail renders that stored state
THEN Jin SHALL NOT replay the transient completion motion
VERIFY: initial-render regression for an acted provider-confirmed invitation

### AC-MOTION-05 (state-driven)
GIVEN an RSVP remains queued or fails before provider confirmation
WHEN the operation settles
THEN Jin SHALL retain the last provider-confirmed response with static queued or error feedback
VERIFY: offline and retryable-error controller tests asserting no completion state or animation marker

### AC-MOTION-06 (event-driven)
GIVEN Mark read, Defer, Dismiss, Mark done, or Retry is invoked from Notification Center
WHEN the shared mutation path succeeds
THEN Jin SHALL use the same one-shot completion treatment with action-specific text
VERIFY: parameterized Notification Center controller tests across the shared action classes

### AC-MOTION-07 (state-driven)
GIVEN the originating notification disappears or a different row is selected while an action runs
WHEN its result arrives
THEN Jin SHALL keep the completion or failure message attributed to the originating title without changing the current selection
VERIFY: delayed-result race test using real row and filter interactions

### AC-MOTION-08 (state-driven)
GIVEN reduced motion is enabled through the operating system or Jin preference
WHEN pending or completion feedback is shown
THEN Jin SHALL replace transform and continuous animation with an immediate static state cue
VERIFY: computed-style browser check for both reduced-motion mechanisms

### AC-MOTION-09 (state-driven)
GIVEN keyboard navigation, large text, forced colors, or a 390-pixel viewport
WHEN action feedback is rendered
THEN Jin SHALL preserve readable status text, visible focus, accessible names, and horizontal containment
VERIFY: Playwright accessibility and geometry pass with console inspection

## Confidence

The interaction already has explicit sending, queued, confirmed, and failed states, a shared RSVP renderer, a shared Notification Center mutation path, semantic status styling, and established motion tokens. The preferred design adds ephemeral presentation at those boundaries. A global toast was rejected because it separates feedback from the action and provides weak context after selection changes. A decorative celebration overlay was rejected because it would overstate routine calendar actions and complicate reduced-motion behavior.
