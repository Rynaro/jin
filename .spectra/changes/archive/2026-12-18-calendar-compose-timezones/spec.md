# Calendar composer time-zone comparison

## Intent

Keep the new-event time-zone comparison readable inside the compact Calendar
composer, including Portuguese labels and multiple comparison zones.

## Acceptance checks

1. Given a timed new event at 320–390 pixels or 160% text, when its time-zone
   comparison appears, then labels and values remain readable without
   per-character wrapping, clipping, page overflow, or nested scrolling.
2. Given a Portuguese event whose display and source zones match, when Jin
   renders the combined role, then it retains that meaning without collapsing
   the range value.
3. Given zones with the same local date, when the composer uses compact copy,
   then it may show a time and offset visually while its accessible name retains
   the full localized date, range, offset, and zone.
4. Given a zone whose local date differs, when the composer renders it, then
   its visible range retains the applicable date.
5. Given a DST boundary, when a comparison renders, then it uses the existing
   temporal-preview values, offset, and IANA zone identity without browser
   inference.
6. Given an all-day or floating draft, when the composer refreshes, then it
   retains its existing comparison behavior.
7. Given a composer with a comparison, when a person selects, edits, validates,
   creates, cancels, or tabs through it, then payloads, focus order, and
   accessible labels remain unchanged.
8. Focused tests, CSS lint, core projection tests, and responsive 320, 390,
   and 760 pixel checks pass without console or document-overflow findings.

## Boundaries

This is a presentation-only change. Core remains the source of instants,
timezone identity, and DST interpretation. All-day and floating drafts retain
their existing behavior.
