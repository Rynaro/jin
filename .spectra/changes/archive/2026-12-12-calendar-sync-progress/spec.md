---
eidolon: ramza
kind: spec
version: 1
created_at: 2026-12-12
---

# Calendar refresh progress and contention

## Outcome

Jin SHALL make calendar refresh activity visible while preventing overlapping
refresh work from becoming an authentication warning. Automatic and manual
refreshes SHALL share one observable operation state. When another trigger
arrives during that operation, Jin SHALL keep the existing refresh and report
that calendars are already refreshing.

## Scope

In scope are Google inbound refresh coordination, refresh-lock lifecycle,
classification of contention, the Tauri-to-GUI activity contract, Calendar
connections presentation, localization, accessibility and regression tests.

The UI SHALL use a compact status line with restrained motion while refresh is
active. Manual refresh controls SHALL be unavailable during the shared
operation. The status SHALL remain understandable without animation and SHALL
respect reduced-motion preferences. Completion, partial failure, cancellation
and panic-safe cleanup SHALL all clear the busy state.

A live lock SHALL never be stolen. A lock artifact left by a terminated process
MAY be recovered only after ownership and liveness checks establish that no
active owner can still use it. Lock contention and orphan-lock recovery SHALL
not be classified as OAuth failure or mark an account as requiring
authorization. Genuine authentication failures retain the existing reconnect
flow.

## Boundaries

- Preserve Google credential, token, authority, route, outbox and audit
  boundaries.
- Preserve existing inbound and explicit full-sync semantics. This change does
  not add provider writes or drain an outbox from the background watcher.
- Do not expose local paths, lock details, account IDs, calendar IDs or raw
  provider errors in user-facing status.
- Do not simulate progress percentages. Presentation reflects operation
  lifecycle only.
- Do not introduce a new external dependency for animation or locking.

## Acceptance criteria

### AC-SYNC-01 — one shared refresh

GIVEN an automatic or manual calendar refresh is active
WHEN another refresh trigger arrives
THEN Jin SHALL keep exactly one underlying refresh active, avoid a second
provider request sequence, and return a non-authentication already-refreshing
outcome
VERIFY: concurrent scripted-HTTP regression with request counts

### AC-SYNC-02 — visible lifecycle

GIVEN Calendar connections is visible
WHEN a manual or automatic refresh starts and finishes
THEN Jin SHALL present localized refreshing status for the real operation
lifetime, disable duplicate refresh controls, and restore controls on every
completion path
VERIFY: controller tests for success, partial failure, cancellation and thrown
errors

### AC-SYNC-03 — accessible restrained motion

GIVEN refresh status is active
WHEN the interface renders with ordinary or reduced-motion preferences
THEN Jin SHALL expose a stable accessible status, use subtle animation only
when motion is allowed, and preserve a non-motion busy indication
VERIFY: DOM, stylesheet and reduced-motion browser checks

### AC-SYNC-04 — safe orphan recovery

GIVEN a refresh lock artifact exists
WHEN ownership and liveness checks prove its owner is no longer active
THEN Jin SHALL recover the orphan, perform one refresh, and clean up the new
ownership record
VERIFY: isolated lock tests for terminated owners and ownership replacement

### AC-SYNC-05 — active lock protection

GIVEN a refresh owner is still active
WHEN another process or trigger attempts refresh
THEN Jin SHALL not remove or replace the active lock and SHALL report
already-refreshing without an authentication classification
VERIFY: two-owner lock test with identity and request-count assertions

### AC-SYNC-06 — honest authentication

GIVEN refresh contention or a stale lock
WHEN Jin summarizes the operation
THEN Jin SHALL not instruct the user to reconnect, while genuine OAuth
authorization failures SHALL continue to produce the reconnect state
VERIFY: error-mapping tests covering contention, orphan recovery and OAuth
failure

### AC-SYNC-07 — privacy and localization

GIVEN refresh activity or failure is shown
WHEN status text is rendered in each supported locale
THEN Jin SHALL use localized human-readable text without raw identifiers,
paths, lock errors or provider payloads
VERIFY: locale snapshot assertions with identifier and path leak checks

### AC-SYNC-08 — preserved sync boundaries

GIVEN the automatic watcher and manual refresh paths
WHEN the coordination change is exercised
THEN Jin SHALL preserve inbound-only background behavior, existing explicit
full-sync behavior, route isolation, credential storage boundaries and outbox
rules
VERIFY: existing sync safety suites plus new concurrent seam tests
