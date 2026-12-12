---
eidolon: ramza
kind: spec
version: 1
created_at: 2026-12-12
---

# Complete Calendar time zone catalog

## Outcome

Every Calendar time zone picker SHALL list the complete set of 597 IANA identifiers accepted by Jin core. A person SHALL be able to browse or search the catalog in Calendar Settings, event creation, and event editing. Browser and native rendering SHALL consume the same deterministic bundled catalog.

## Scope

In scope are the primary and comparison zone fields in Calendar Settings, the event composer zone, the existing-event editor zone, one shared accessible picker, a catalog generated from `chrono_tz::TZ_VARIANTS`, and a Rust parity test against the core catalog.

Out of scope are additional comparison slots, provider synchronization, invitations, recurrence behavior, schema changes, and any change to event instants, source TZIDs, all-day dates, floating wall times, DST resolution, or save-time validation.

## Implementation contract

- The bundled frontend catalog contains every string in `chrono_tz::TZ_VARIANTS`, including `UTC` and aliases accepted by Jin core, in deterministic presentation order with no popular-zone subset or region filtering.
- A Rust parity test proves the bundle has the same 597 distinct identifiers as the core catalog. The bundle is the single source used by browser and native UI paths.
- One shared picker is wired to all five fields across Settings, event creation, and event editing. It supports keyboard navigation, an accessible name, visible focus, browsing, search by full identifier or meaningful identifier segment, and exact selection.
- Selecting or opening a picker preserves the field's current exact TZID. No alias rewriting, offset inference, device-zone substitution, or temporal conversion occurs.
- Existing core validation remains authoritative when settings or events are saved.

## Acceptance Criteria

### AC-TZCAT-01 (state-driven)
GIVEN the bundled frontend catalog and `chrono_tz::TZ_VARIANTS`
WHEN the Rust parity test compares their identifier sets
THEN the bundle SHALL contain exactly the same 597 distinct TZIDs in deterministic presentation order
VERIFY: focused Rust parity test asserting count, uniqueness, exact set equality, `UTC`, `America/Denver`, `America/Phoenix`, `Asia/Kathmandu`, and aliases

### AC-TZCAT-02 (state-driven)
GIVEN Calendar Settings, event creation, or event editing is open
WHEN a time zone field renders
THEN each of the five fields SHALL use the same complete shared picker catalog
VERIFY: DOM and controller tests covering primary, both comparison, composer, and editor fields plus a 597-item catalog assertion

### AC-TZCAT-03 (event-driven)
GIVEN the shared time zone picker has focus
WHEN a person browses or searches by region, city, or exact TZID
THEN the picker SHALL expose all matching catalog identifiers with keyboard-operable exact selection
VERIFY: focused interaction tests for representative regions, UTC, aliases, empty search, keyboard movement, selection, Escape, and focus restoration

### AC-TZCAT-04 (event-driven)
GIVEN a field contains a selected, stored, or imported TZID
WHEN its picker opens, closes, or another catalog item is inspected
THEN Jin SHALL preserve the exact field value until the person explicitly selects a replacement
VERIFY: frontend regressions using canonical, alias, and legacy values

### AC-TZCAT-05 (event-driven)
GIVEN a person selects any catalog TZID and saves settings or a timed event
WHEN existing core validation and temporal projection run
THEN Jin SHALL preserve the exact TZID and existing instant, DST, all-day, and floating-time semantics
VERIFY: representative settings, composer, editor, temporal, and round-trip regressions

### AC-TZCAT-06 (state-driven)
GIVEN the shared picker is rendered in browser and native contexts
WHEN the complete catalog is browsed or searched at desktop and narrow widths
THEN it SHALL remain readable, keyboard operable, focus visible, free of page overflow, and free of console errors
VERIFY: browser QA at 1280×800 and 390×844, production frontend build, and native macOS build smoke

## Handoff

Maker: Vivi. Checker: VIGIL. This lite change has one behavior. The checker should first prove exact catalog parity, then verify every picker entry point and temporal preservation.
