# Database health in Jin

Jin keeps Markdown and YAML files as the source of truth. Its local SQLite
stores support search, notifications, reminders, and calendar connection state.
Open **Settings → Database health**, beside **Files & backups**, when you need
to understand or check those local stores.

## Start with the inventory

The first view is a read-only inventory. It shows each store separately, its
main database, WAL and shared-memory sizes, total bytes, and useful counts such
as notes, tasks, events, active notifications, scheduled reminders, and pending
calendar operations. A store that has not been created yet is shown separately
from one that cannot be read.

Portable workspaces keep runtime databases on the device. Legacy workspaces can
keep them inside the workspace folder. A custom storage location is not, by
itself, evidence that it caused a problem. SQLite may also manage temporary
journal files while Jin reads a database.

## Run a full check

Choose **Check databases** to run SQLite integrity and foreign-key checks. The
result is per store, so one unavailable or damaged store does not hide healthy
results from the others. Before this check finishes, Jin does not claim that a
database is healthy.

If a legacy workspace is inside a file-sync folder, pause external syncing
before a repair and close any other Jin window using the same database. A
portable database stays on this device, so the legacy file-sync warning does
not apply to it. If the check reports pending local notification or calendar
work, let that work settle or use the existing calendar and notification
screens to reconcile it before trying a repair. Do not retry an invitation
response from this page.

## Supported recovery actions

Jin offers a recovery action only after a full check identifies a narrowly
supported condition.

- **Rebuild local search index** rebuilds derived search data from canonical
  notes, tasks, and events. It preserves those files and writes the validated
  projection through SQLite's backup API.
- **Repair Notification Center** rebuilds affected notification indexes. When
  redundant diagnostics are safe to remove, the confirmation names the bounded
  number of older records. Invitations and response history remain outside that
  deletion. Jin normally waits for notification and calendar work to settle. It
  can preserve one exact, stable queued RSVP only when the local notification
  attempt and pending calendar outbox row match. A refreshed invitation may
  qualify when it still needs a response and its account, calendar, event,
  provider event, recurrence scope, response target, and generations still
  match that queued work. The response remains queued
  throughout the repair and is not sent, retried, cancelled, completed, or
  changed. Supported duplicate diagnostics are homogeneous calendar-invitation
  groups with code `organizer_owned` or `mapping_missing`, one meaningful
  message, valid timestamps, and one unique newest row. Jin keeps that newest
  row and removes only older equivalents. Orphaned, duplicated, sending,
  paused, claimed, changed, ambiguous, or otherwise uncertain work blocks the
  action.

Every successful new Notification Center repair creates and validates a private
device-local backup before changing the live database. On macOS, the recovery
folder is under
`~/Library/Application Support/jin/recovery/notification-center/<workspace-hash>`.
The successful result names Jin's private recovery folder and creation time.
The backup is the original local state, which may still contain the corruption.
It is not a clean replacement database. A local receipt contains only an
opaque workspace-bound fingerprint and sanitized counts so a later check can
recognize the same repaired damage if it returns. An older backup by itself
does not prove that a repair succeeded. Jin cannot identify whether a restore,
sync tool, or another local process brought old bytes back, so the report does
not assign blame.

## Keep databases on this device

Legacy workspaces can be copied into a new portable workspace so canonical
files can continue to sync while operational databases stay on each device.
This flow does not convert the legacy folder in place.

In **Settings → Database health**, finish **Check databases**, then open
**Keep databases on this device** and choose **Choose new empty folder…**. Jin
previews the selected folder without writing either location. The preview
counts notes, tasks, events, lists, tags, collections, and attachments, and
lists the excluded search index, Notification Center history, reminder
delivery, calendar connection state, credentials, sync queue, and recovery
history. The destination must be outside the current workspace, empty, free of
aliases and symlinks, and have enough verified space. Migration is available
only after notification and calendar work is settled.

Before **Copy and verify**, pause external file sync for the legacy folder and
close other Jin instances. Keep sync paused until the cutover is complete. Jin
exports and verifies the canonical files in a private staging folder beside
the selected destination, then compares the source and candidate manifests.
Markdown, YAML, and attachments are copied. Operational databases, queues,
credentials, and recovery history are left out. Before promotion, a failure or
source change leaves the selected destination empty and the legacy source
selected. If valid files have already been promoted but device-local index
preparation fails, those verified files remain at the destination while the
original workspace stays selected.

After a successful copy, check storage and open the verified copy through
**Settings → Files & backups**. Jin does not switch or reconnect accounts at
this stage. Use the separate **Switch to this workspace** action when you are
ready. The switch proof is one-use, tied to the current session, expires after
10 minutes, and rechecks the source, destination, pending work, and local
index before persisting the new pointer. If files change, keep the original
workspace selected, compare the folders, and start another copy. After a
successful switch Jin restarts into the new portable folder, keeps the
original legacy workspace as a recovery source, and requires calendar accounts
to be connected again. The portable migration currently requires the Unix
storage-space check used by Jin's supported desktop builds.

Unsupported or unavailable stores need manual support. Jin does not attempt
general SQLite salvage, repair credentials, contact a provider, or send an
RSVP from this page.

If a repair or migration is blocked, keep the source folder available, note the
sanitized reason shown in Settings, and resolve the named local work or folder
condition first. Do not retry an RSVP from this page. Use **Copy report** to
share the redacted diagnostic with support. A blocked check or pre-promotion
migration does not create a destination, switch the workspace, or contact a
provider.

## Share a private report

Choose **Copy report** after the inventory or full check. The report contains
store labels, storage mode, sizes, safe counts, health states, scan time, and
issue counts. It omits filesystem paths, SQL, record values, event details,
notification content, account identifiers, provider identifiers, tokens, and
confirmation handles. If clipboard access is unavailable, Jin reveals the same
redacted text in a selectable local field for manual copying.

This follows the support-report pattern used by [Firefox's Troubleshooting
Information page](https://support.mozilla.org/en-US/kb/use-troubleshooting-information-page-fix-firefox),
while keeping Jin's local database details on the device until you choose to
share them.
