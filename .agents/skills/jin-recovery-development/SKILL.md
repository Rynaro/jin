---
name: jin-recovery-development
description: Implement and verify Jin database recovery or storage migration features. Use when changes touch operational SQLite state, recovery receipts, or legacy-to-portable migration.
---

# Jin recovery development

Build recovery features that keep canonical owner files sovereign and make every
operational-state change explicit, narrow, reversible, and testable.

## Invariants

- Keep Markdown and YAML canonical. Treat indexes as rebuildable projections.
- Keep notification, reminder, credentials, sync outbox, recovery history, and
  tokens device-local unless an existing storage contract explicitly says
  otherwise. Exports must exclude them.
- Do not contact a provider, send, retry, cancel, complete, or supersede a
  response as part of diagnosis, repair, migration, or verification.
- Require an explicit confirmation immediately before a mutation. A plan is
  root-bound, one-use, short-lived, and invalid after relevant state drift.
- Back up with SQLite's online consistent-copy mechanism, reopen the private
  backup, compare expected schema and table digests, check integrity findings,
  and apply restrictive permissions before modifying the live database.
- A repair may touch only an explicitly recognized corruption shape. Recheck
  eligibility under writer reservations and roll back every mutation on any
  failure.
- Refuse active work by default. The only exception is one stable, matched
  `queued` notification attempt and `pending` calendar outbox pair held under
  both relevant reservations. Refuse absent, duplicated, sending, preparing,
  claimed, changed, completed-without-reconciliation, or ambiguous work.

## Recovery receipt and recurrence

Store repair receipts outside a synced workspace. Bind them to an opaque
workspace fingerprint and contract version. Store only sanitized counts,
backup-reference metadata, and opaque fingerprints of repaired rows. During a
later full check, report a matched fingerprint as returned damage without
attributing it to a provider or process. Ignore malformed, foreign-workspace,
or unsupported receipts.

## Migration

Legacy-to-portable migration uses a new empty destination. Preview before
writing and reject aliases, symlinks, nested destinations, nonempty targets,
insufficient space, duplicate canonical identities, and nonterminal operational
work. Export and verify canonical content, initialize portable storage, import,
rebuild device-local projections, compare canonical manifests, then offer an
explicit workspace switch. Preserve the original source and do not copy
credentials, operational databases, tokens, or recovery history.

## Test anchors

Use temporary workspaces and isolated `JIN_STATE_DIR` only. Include real SQLite
corruption fixtures, recovery backup checks, rollback failpoints, queue/outbox
pair drift, no-network and no-scheduler assertions, canonical-tree byte
digests, export exclusion, migration path aliases, and failed-switch recovery.

Run checks through `python3 scripts/dev_storage.py run`.

| Change | Minimum checks |
| --- | --- |
| Core repair or receipt | `cargo test --locked -p jin-core --lib database_health -- --test-threads=1` and `cargo test --locked -p jin-core --test notification_center --test invitation_rsvp -- --test-threads=1` |
| Bridge or commands | `cargo test --locked -p jin-gui --lib -- --test-threads=1` |
| Settings surface | `npm --prefix jin-gui test -- database_health_settings.test.ts` and `npm --prefix jin-gui run lint:css` |
| Migration or storage boundary | `cargo test --locked -p jin-core --test vg1_rebuild_equivalence --test vg4_no_direct_sqlite --test vg6_additive_write -p jin --test s8_export_sovereignty -- --test-threads=1` |

Run `cargo fmt --all -- --check`, `git diff --check`, and the proportional
visual review for changed UI. Read `jin-development-storage`,
`jin-gui-visual-qa`, `docs/adr/0002-storage-format.md`,
`jin-core/src/ops/database_health.rs`,
`jin-core/src/ops/database_health/notification_repair.rs`,
`jin-core/src/ops/export.rs`, and `jin-core/src/ops/init.rs` when their domains
apply.
