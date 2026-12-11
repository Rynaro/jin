---
eidolon: ramza
kind: spec
version: 1
created_at: 2026-12-11
---

# Personal schedule visibility and quiet event metadata

## Scope

Intent class: CHANGE.

This change lets a person remove an individual event or an entire calendar from Jin's Today and Calendar surfaces without changing, declining, deleting, or unsubscribing from anything in Google Calendar. The preference is personal and device-local. Every exclusion is reversible from Calendar's existing calendar-management area.

The existing calendar visibility map remains the calendar-level source of truth and becomes shared by Today and Calendar. A companion hidden-event map stores exact Jin event IDs plus enough inert display metadata to restore an item when its date is outside the currently loaded Calendar range. Missing, corrupt, or unknown preference data fails open. Newly discovered calendars and events remain visible unless explicitly hidden.

Today remains backend-authoritative. The GUI sends a typed visibility filter with the date request. Core applies it before producing agenda buckets, active events, the next event, and the relationships from which Connected work is rendered. Calendar applies the same two dimensions to month, week, day, Agenda, and overflow projections. Legacy CLI and API callers that supply no filter retain the current unfiltered behavior.

The Today metadata line is refined locally. A restrained calendar-color cue and calendar name replace the bright provider pill; recurring remains a quiet secondary status. The redundant `Event` label is omitted while meaningful kinds such as task time block and working location remain available. Shared global badge styling is not broadened in this change.

Complexity: human-loop. The change crosses device-local preference migration, Tauri request typing, the core Today projection, Calendar filtering, two preview entry points, restoration UI, localized copy, and responsive visual presentation.

## Approach

Extend the established device-local calendar visibility preference with exact event exclusions, pass the combined preference into the Today projection as typed identities, and reuse it across all Calendar render paths. Keep all provider and canonical data untouched. Refine only Today-owned metadata presentation, using existing calendar colors and semantic tokens.

## Architecture

### Preference contract

- Continue reading `jin:calendar-visibility:v1`, where explicit `false` means hidden and absence means visible.
- Add a versioned event-visibility record keyed by the exact Jin event ID. Each hidden record carries the event title and calendar membership label/key needed by the restore list. These fields are display snapshots and never become event authority.
- Keep event and calendar exclusions independent. Showing a calendar again does not silently show events that the person separately hid. A reset-all action clears both dimensions.
- Preserve unknown keys so a temporarily disconnected or unavailable calendar stays hidden when it returns. Prune a hidden event only through an explicit Show/Forget action, never because it is absent from the current range.
- Dispatch one shared visibility-changed event after a successful save so open Today and Calendar controllers refresh from the same state. Storage failure keeps the current screen usable and does not claim success.

### Core Today filter

Define a typed optional filter at the core/Tauri boundary containing exact hidden event IDs and structured calendar identities. Google identity is provider + account ID + calendar ID. Jin identity is the local Jin calendar. Do not parse presentation labels to identify a calendar.

Core first forms one coherent index snapshot, resolves provider destinations using the established sync-state route, and excludes matching rows before final projection. The resulting agenda is the only source for displayed counts and Connected work. Active/next selection receives only visible timed rows. A missing filter is equivalent to an empty filter, preserving CLI, tests, and older callers.

### User controls

- Event preview in Today and Calendar exposes `Hide this event` and `Hide this calendar` in its secondary actions. Calendar-level wording includes the calendar name before commitment.
- Hiding takes effect immediately in both routes and closes a preview whose event just became hidden. The action never invokes an event mutation or provider sync command.
- Calendar's existing filter area continues to show all known calendars, including discovered calendars with no event in the loaded range. A `Hidden events` subsection lists stored event snapshots with Show controls and an empty state when appropriate.
- The all-hidden Calendar state remains recoverable through the existing reset control, expanded to restore calendars and events.
- Individual hidden records remain reachable only from the restore surface or an explicit detail/deep link. They are excluded from schedule browsing.

### Visual contract

- Today keeps one continuous schedule rail and current time geometry.
- The calendar membership cue uses the assigned calendar color as a small supplementary mark, a neutral text label, and a truthful accessible name including provider/account context when available.
- Recurring uses the same compact baseline, neutral fill/border, radius, spacing, and text scale as the calendar cue. It never competes with the title or time.
- The generic `Event` label is removed. Today keeps `Task time block` and overlap cues. Working locations remain excluded from Today and keep their distinct status treatment in Calendar.
- Metadata wraps at large text and narrow widths, preserves visible focus, and never creates horizontal page overflow. Light, dark, forced-colors, reduced-transparency, and reduced-motion presentations remain legible.

## Stories

### Story 1: Hide organizational noise

As a person planning my day, I want to hide one irrelevant appointment or its company calendar so that Today and Calendar emphasize commitments I can act on.

Timebox: 3d. Risk tag: P0. Executor hint: frontier tier; reuse exact event and calendar identities and keep provider sync untouched.

### Story 2: Restore personal choices

As a person whose responsibilities change, I want one place to review and restore hidden calendars and events so that visibility choices remain understandable and reversible.

Timebox: 2d. Risk tag: P1. Executor hint: frontier tier; preserve preferences for unloaded and temporarily unavailable records.

### Story 3: Calm Today metadata

As a person scanning a dense day, I want calendar and recurrence metadata to feel quiet and coherent with Jin so that titles and times retain visual priority.

Timebox: 2d. Risk tag: P1. Executor hint: standard tier; keep styling owned by Today and reuse semantic tokens and calendar colors.

## Acceptance Criteria

### AC-VIS-01 (event-driven)
GIVEN a visible event is opened from Today or Calendar
WHEN the person chooses `Hide this event`
THEN Jin SHALL persist that exact Jin event ID locally, remove it from Today and every Calendar browsing view, and SHALL NOT mutate the canonical event or send a provider write
VERIFY: shared preview/controller tests and a bridge spy that observes no event mutation or sync write

### AC-VIS-02 (event-driven)
GIVEN a routed calendar event is opened
WHEN the person chooses `Hide this calendar`
THEN Jin SHALL persist the structured calendar membership locally and exclude every event in that calendar from Today and Calendar while provider synchronization remains enabled
VERIFY: paired multi-account fixtures with identical calendar names and distinct account/calendar IDs

### AC-VIS-03 (state-driven)
GIVEN an event ID is hidden but its calendar is visible
WHEN Today builds a projection for a date containing that event
THEN the event SHALL be absent from all-day/timed agenda buckets, displayed event counts, active focus, next-event focus, and Connected work derived from that event
VERIFY: core projection regression with an active hidden event, a later hidden event, and linked task/note relationships

### AC-VIS-04 (state-driven)
GIVEN a calendar is hidden
WHEN Today builds a projection containing events from that calendar and another visible calendar
THEN only the visible calendar's events SHALL contribute to agenda, active/next focus, counts, and relationship context
VERIFY: core/Tauri contract test using exact provider/account/calendar identity

### AC-VIS-05 (unwanted-behavior)
GIVEN no visibility filter is supplied by a legacy CLI, API, or Tauri test caller
WHEN Today is projected
THEN all otherwise eligible events SHALL retain their existing behavior
VERIFY: existing Today suites plus explicit empty/missing-filter parity

### AC-VIS-06 (event-driven)
GIVEN a hidden event falls outside the currently loaded Calendar range or its provider calendar is temporarily unavailable
WHEN Calendar's visibility manager is opened
THEN the hidden item SHALL remain listed using stored display metadata and offer a Show action
VERIFY: preference unit test and controller test with no matching event in memory

### AC-VIS-07 (event-driven)
GIVEN an event or calendar is hidden
WHEN the person chooses Show from the visibility manager
THEN Jin SHALL remove only that exclusion, refresh Today and Calendar, and preserve every independent exclusion
VERIFY: cross-controller restoration test covering a hidden calendar plus an individually hidden event

### AC-VIS-08 (state-driven)
GIVEN a newly discovered event or calendar has no explicit stored exclusion
WHEN either route renders it
THEN it SHALL be visible by default
VERIFY: default-visible preference tests for new and unknown identities

### AC-VIS-09 (unwanted-behavior)
GIVEN visibility preference storage is missing, malformed, or contains unknown fields
WHEN the preference is loaded
THEN Jin SHALL ignore invalid entries, preserve valid entries, and fail open for unrecognized events and calendars
VERIFY: versioned parser tests with corrupt JSON and mixed valid/invalid entries

### AC-VIS-10 (state-driven)
GIVEN the same calendar label exists in two Google accounts
WHEN one calendar is hidden
THEN the other account's calendar SHALL remain visible
VERIFY: exact-key regression using encoded account and calendar IDs

### AC-VIS-11 (event-driven)
GIVEN Today renders ordinary Google and Jin appointments
WHEN metadata is displayed
THEN the generic `Event` label SHALL be absent and calendar membership plus recurring state SHALL use quiet semantic styling with title and time as the dominant information
VERIFY: DOM assertions and visual comparison at 390, 760, and 1280 pixels

### AC-VIS-12 (state-driven)
GIVEN an ordinary appointment, a task time block, an overlapping appointment, and a working location
WHEN Today and Calendar apply the revised metadata presentation
THEN Today SHALL omit the generic `Event` label while retaining task-block and overlap cues, and the working location SHALL remain absent from Today and distinct in Calendar
VERIFY: paired ordinary, task-block, overlap, and working-location cross-view fixtures

### AC-VIS-13 (state-driven)
GIVEN large text, dark mode, forced colors, reduced transparency, or reduced motion
WHEN schedule metadata and visibility controls render
THEN labels and controls SHALL remain readable, keyboard operable, focus visible, and free of horizontal page overflow
VERIFY: browser accessibility/geometry pass with console inspection

## Rejected Alternatives

- Filtering Today only in TypeScript would require the browser to recompute active and next focus, violating the authoritative Today projection.
- Editing, declining, deleting, or unsubscribing from Google would turn a presentation preference into an external calendar mutation.
- Matching on calendar name would collide across accounts and after renames.
- Using only the currently loaded range as the hidden-event registry would make old choices impossible to restore.
- Applying a global `.jin-badge` redesign would broaden visual risk beyond the Today problem shown by the user.
- Hiding an entire recurring series through `iCalUID` is deferred because the requested individual action has exact-event semantics and series identity varies across provider/import paths.

## Risks

| Risk | Tag | Mitigation |
|---|---|---|
| Hidden event still wins active/next focus | P0 | Apply visibility inside core before focus selection and add active/later regressions. |
| Calendar names collide across accounts | P0 | Carry structured provider/account/calendar identity across the bridge. |
| Local preference accidentally changes Google | P0 | Keep storage in GUI preferences and prove no mutation/sync write is invoked. |
| Unloaded event cannot be restored | P1 | Persist inert title/calendar snapshots alongside exact IDs. |
| Existing Calendar filter choices are lost | P1 | Continue reading and writing the existing calendar visibility map. |
| Hidden linked event leaves misleading context | P1 | Derive Connected work only from the filtered agenda. |
| Badge cleanup affects unrelated surfaces | P1 | Own styles under Today selectors and reuse existing semantic tokens. |

## Confidence

The requested behavior maps onto the existing route-local calendar visibility map, exact event IDs, shared preview, and backend-authoritative Today projection. The principal implementation risk is ensuring provider destination lookup occurs inside the same coherent Today snapshot. Scripted exact-identity and focus regressions make that boundary testable.
