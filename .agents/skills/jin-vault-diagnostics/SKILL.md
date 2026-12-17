---
name: jin-vault-diagnostics
description: Investigate a Jin vault incident after sync, database, or queued-response trouble. Use for read-only evidence collection and recovery decisions, never for repair or provider actions.
---

# Jin vault diagnostics

Use this skill to establish what happened in a Jin vault without changing it.

## Read-only boundary

Classify the requested work before opening anything. Canonical notes, tasks, and
events are owner data. Search indexes are derived data. Notification, reminder,
and calendar-sync databases are device-local operational state. Do not make a
database authoritative or infer that a provider caused damage without evidence.

Use read-only file metadata first. Treat a main database plus its WAL, SHM, and
journal as one snapshot. A snapshot is stable only when all relevant files have
the same metadata before and after capture and the WAL is empty or included in
the capture. Do not invoke SQLite on the source if it could create coordination
sidecars. Inspect a previously authorized, private snapshot or an isolated
memory copy instead. If neither is available, report that structural evidence
is unavailable. Never assume a stable main file alone proves a stable database.

## Evidence procedure

1. Record the resolved workspace root, storage mode, device-local runtime root,
   and relevant file timestamps. Distinguish birth time from modification and
   metadata-change times. Normalize timestamps and state the timezone.
2. Inspect each store independently. Keep aggregate facts separate when one
   store is unreadable or active.
3. For SQLite, treat `integrity_check` row numbers as scan ordinals unless a
   table scan proves a row identity. Compare indexed access with `NOT INDEXED`
   only in an isolated read-only fixture or a stable read-only snapshot.
4. Treat repeated iCalUID values as recurrence evidence, not duplicate-event
   proof. Use the provider, account, calendar, remote event, and recurrence
   identities before making a duplication claim.
5. Pair notification attempts with calendar outbox work by opaque identifiers
   and state. A finalized operation journal records a local queue write. It is
   not evidence that a provider received the response. Do not replay, cancel,
   complete, or supersede queued work while diagnosing it.
6. Compare recovery backups only after proving they belong to the same workspace
   and are stable. Use opaque fingerprints and counts in reports. Do not expose
   paths, event text, account identifiers, source keys, tokens, SQL text, or
   diagnostic messages.

## Reporting

State observed facts, supported inferences, and unknowns separately. A later
database modification can prove change after a repair. It cannot identify the
writer by itself. Recommend preserving the source, pausing external sync only
when the owner authorizes it, and taking a verified export before any recovery
plan.

Read `docs/adr/0002-storage-format.md`, `jin-core/src/config.rs`, and
`jin-core/src/ops/database_health.rs` when storage classification or health
semantics matter. Use `jin-core/src/ops/database_health/notification_repair.rs`
for the repair contract and `jin-core/src/sync/state.rs` for outbox semantics.
