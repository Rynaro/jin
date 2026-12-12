---
eidolon: ramza
kind: spec
version: 1
created_at: 2026-12-12
---

# Preserve imported calendar instants

## Outcome

Jin SHALL treat an offset-bearing Google `dateTime` as the authoritative instant and its named `timeZone` as the source zone used to project that instant. This applies consistently to imported starts, ends, and persisted temporal data. For example, `2026-01-15T16:00:00-03:00` with `America/Edmonton` represents `19:00Z`: it is `12:00` in Edmonton in winter and `16:00` in Sao Paulo, not `16:00` Edmonton and `20:00` Sao Paulo. Named-zone projections SHALL use the event date's DST rules.

## Scope and constraints

In scope are Google timed-event import, normal synchronization, recurrence occurrences, and repair of affected clean Google mirrors from fresh authoritative provider data. Date-only values, floating wall times, and offset-only timed values retain their existing semantics. Recurrence identity and linkage remain unchanged.

Repair SHALL occur during normal sync even when an ETag is unchanged and when a recurring occurrence would otherwise be skipped as an already-matched record. Repair is limited to clean provider mirrors: Jin SHALL preserve local edits, pending outbox work, local/provider IDs, recurrence identity, and event body/content. The correction SHALL not write to Google, recreate events, or apply a blind fixed-hour shift. Reprocessing already-correct data SHALL be idempotent.

## Acceptance criteria

### AC-CLK-01 — authoritative instant

GIVEN a Google timed event whose offset-bearing `dateTime` and named `timeZone` have different wall clocks
WHEN Jin imports its start, end, and temporal data
THEN Jin SHALL preserve the instants encoded by the offsets and persist the named zones as source TZIDs without relabeling the encoded wall clocks
VERIFY: import and temporal round-trip tests using the `19:00Z` / Edmonton / Sao Paulo example for both start and end

### AC-CLK-02 — DST projection

GIVEN equivalent imported instants in winter and summer with a named IANA zone
WHEN Jin projects them in the source zone and a display zone
THEN Jin SHALL use the applicable date's DST rules while preserving each instant and event duration
VERIFY: focused winter/summer and DST-boundary projection tests

### AC-CLK-03 — unchanged temporal classes

GIVEN date-only, floating, or offset-only provider values
WHEN they are imported or synchronized
THEN Jin SHALL retain their existing date, wall-time, and offset-only semantics without inventing a TZID or conversion
VERIFY: regression fixtures for all three temporal classes

### AC-CLK-04 — recurrence-safe repair

GIVEN an affected clean existing Google mirror, including a recurring occurrence with an unchanged ETag or an already-matched occurrence
WHEN normal sync receives fresh authoritative event data
THEN Jin SHALL correct its start, end, and temporal data while preserving provider/local IDs, recurrence identity, linkage, and body/content
VERIFY: sync integration tests for single events and recurring masters/occurrences, including same-ETag and skipped-match paths

### AC-CLK-05 — protected state and no outbound mutation

GIVEN an affected event with local edits or pending outbox work
WHEN normal sync processes provider data
THEN Jin SHALL not overwrite that protected local state, emit a Google write, recreate the event, or apply a blanket fixed-hour adjustment
VERIFY: dirty-mirror and outbox integration tests with outbound-write assertions

### AC-CLK-06 — idempotence

GIVEN corrected or already-correct imported data
WHEN normal sync processes the same authoritative data repeatedly
THEN Jin SHALL produce no further temporal, identity, content, outbox, or provider-side change
VERIFY: repeated-sync regression comparing persisted records and asserting zero outbound Google writes

## Handoff

Maker: Vivi. Checker: VIGIL. Verification should establish import correctness first, then repair eligibility and recurrence coverage, and finally protected-state, outbound-write, and repeated-sync invariants.
