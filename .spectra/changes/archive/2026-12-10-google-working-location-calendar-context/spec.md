---
eidolon: ramza
kind: spec
version: 1
created_at: 2026-12-10
---

# Google working locations in Today and Calendar

## Scope

Intent class: CHANGE.

This change preserves Google Calendar's provider-defined `eventType` for working-location status records, keeps those records out of every Today agenda and focus calculation, and presents them as location status in Calendar month, week, day, and preview surfaces.

The durable contract is an optional exact provider discriminator. Existing Jin events and ordinary Google events, including appointments titled `Home`, retain their current meaning. A scoped, restart-safe reconciliation enriches already imported Google mirrors during the next normal sync. Other Google status-event types retain their existing behavior.

Complexity: human-loop. The behavior crosses provider mapping, operational sync state, canonical event storage, derived index projection, Today projection, shared event DTOs, and three Calendar render paths.

## Approach

Map Google `eventType: "workingLocation"` into the optional durable event type and carry it through rebuilds and DTOs. When Google omits a summary, derive the display title from `workingLocationProperties` using Home, the office label, or the custom label. Classification always uses the provider field together with Google source identity.

Filter typed working locations before Today constructs agenda rows, counts, active events, or the next event. Calendar retains the record and renders its location title first, accompanied by a restrained location cue and localized `Working location` or `Local de trabalho` status. The shared preview exposes the same status while retaining dates and calendar source.

On a legacy destination with a sync cursor, the next normal scoped sync performs an idempotent provider read for working locations. It upgrades bound clean mirrors even when the remote etag is unchanged, preserves canonical identity and the normal cursor, and records completion only after all pages succeed. Dirty mirrors or active outbox work remain untouched and keep the reconciliation retryable.

## Stories

### Story 1: Productive Today

As a person planning my day, I want location status removed from Today so that event counts, active focus, and next-event guidance represent commitments.

Timebox: 2d. Risk tag: P1. Executor hint: frontier tier, preserve the single shared Today projection funnel.

### Story 2: Contextual Calendar

As a person scanning Calendar, I want working locations to read as status with the place still prominent so that I can distinguish them from appointments at a glance.

Timebox: 2d. Risk tag: P1. Executor hint: frontier tier, reuse the shared event discriminator across month, week, day, and preview.

### Story 3: Existing Google mirrors

As an existing Google Calendar user, I want unchanged recurring working locations corrected on my next sync so that previously imported `Home` records gain the new behavior without losing sync state.

Timebox: 3d. Risk tag: P0. Executor hint: frontier tier, use scoped operational state and scripted HTTP seams.

## Acceptance Criteria

### AC-WLOC-01 (event-driven)
GIVEN Google returns an event whose `eventType` is `workingLocation`
WHEN the resource is mapped into Jin
THEN the canonical event SHALL retain the exact `workingLocation` discriminator through index rebuild and EventDto projection
VERIFY: focused Google mapping, index rebuild, and cross-language DTO parity tests

### AC-WLOC-02 (event-driven)
GIVEN a typed working location has an empty summary and valid `workingLocationProperties`
WHEN the resource is mapped into Jin
THEN its display title SHALL resolve to Home, the office label, or the custom label represented by those properties
VERIFY: mapping fixtures for homeOffice, officeLocation, and customLocation

### AC-WLOC-03 (unwanted-behavior)
GIVEN an ordinary Jin or Google event is titled `Home`
WHEN Today and Calendar classify the event
THEN the event SHALL retain ordinary appointment behavior
VERIFY: paired ordinary-Home and typed-working-location regression fixtures

### AC-WLOC-04 (event-driven)
GIVEN all-day, timed, or recurring Google working locations overlap the selected date
WHEN Today builds its projection
THEN no working location SHALL appear in its agenda rows or displayed event count
VERIFY: core Today projection test covering all-day and timed typed records

### AC-WLOC-05 (event-driven)
GIVEN a typed working location overlaps the current time or begins later today
WHEN Today selects active and next events
THEN the working location SHALL be absent from both focus outcomes
VERIFY: core Today active-event and next-event assertions

### AC-WLOC-06 (event-driven)
GIVEN a typed working location is present in a Calendar month cell
WHEN the month view renders the chip at narrow and normal cell widths
THEN the place title SHALL remain the primary visible text with a distinct location-status cue
VERIFY: month-view DOM and browser geometry assertions in English and Portuguese

### AC-WLOC-07 (event-driven)
GIVEN a typed working location appears in Calendar week or day data
WHEN timed or all-day rows render
THEN the row SHALL expose localized working-location status while retaining the place title and calendar color identity
VERIFY: focused time-grid renderer tests for timed and all-day records

### AC-WLOC-08 (event-driven)
GIVEN a typed working location is opened from Calendar
WHEN the shared event preview renders
THEN the preview SHALL identify it as a localized working location while retaining its title, date span, and calendar source
VERIFY: shared event preview test in en-US and pt-BR

### AC-WLOC-09 (state-driven)
GIVEN a scoped Google destination contains legacy bound mirrors without an event type
WHEN its next successful normal sync reconciles working locations
THEN eligible mirrors SHALL gain the typed discriminator even when their remote etag is unchanged
VERIFY: scripted multi-account HTTP test covering standalone and recurring working locations

### AC-WLOC-10 (unwanted-behavior)
GIVEN a legacy reconciliation page fails or the process restarts before completion
WHEN the next scoped normal sync runs
THEN reconciliation SHALL retry from an incomplete state without advancing its completion marker
VERIFY: paginated failure and restart test against operational sync state

### AC-WLOC-11 (state-driven)
GIVEN a bound mirror has local edits or active outbox work
WHEN legacy working-location reconciliation encounters it
THEN the mirror SHALL retain its canonical bytes and pending operation state
VERIFY: dirty-mirror and active-outbox scripted sync regressions

### AC-WLOC-12 (event-driven)
GIVEN reconciliation upgrades a clean legacy mirror
WHEN the scoped sync completes
THEN its Jin identity, Google binding, normal sync cursor, recurrence identity, and calendar route SHALL remain stable
VERIFY: before-and-after scoped state assertions for a recurring working location

### AC-WLOC-13 (state-driven)
GIVEN Google returns a default event or another provider event type
WHEN the revised mapping, Today projection, and Calendar renderers process it
THEN its existing behavior SHALL remain unchanged
VERIFY: regression fixtures for default, focusTime, and outOfOffice records

## Confidence

`ramza-score --rubric confidence`: 94.5% → AUTO_PROCEED. The implementation follows existing provider mapping, canonical frontmatter, derived-index, Today projection, and Calendar renderer boundaries. The paginated legacy reconciliation still requires scripted proof of cursor and dirty-state preservation.

## Rejected Alternatives

- Title-based recognition of `Home` cannot distinguish appointments from provider status and varies by locale.
- Filtering transparent all-day events from Today would remove legitimate events and conflate availability with provider type.
- Clearing normal sync cursors for every account would increase traffic and broaden the migration beyond working-location mirrors.
- Removing working locations from Jin entirely would discard useful Calendar context.

## Risks

| Risk | Tag | Mitigation |
|---|---|---|
| Legacy typed status never reappears on the incremental stream | P0 | Run one scoped, restart-safe reconciliation on the next normal sync. |
| Backfill overwrites local or queued work | P0 | Enrich only clean bound Google mirrors and keep incomplete state retryable. |
| Recurrence expansion creates an unbounded provider query | P1 | Reconcile unexpanded status resources and reuse the bounded occurrence path. |
| Status styling hides the actual place at narrow widths | P1 | Keep the place title first and move the full localized type to accessible or secondary presentation. |
