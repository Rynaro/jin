# Notification center design and actions

## Intent

Bring the Notification Center into Jin's calm, adaptive workspace language while
keeping invitation and reminder behavior unchanged. The inbox should make source,
time, unread status, and the next useful action immediately scannable; its detail
view should present a calendar invitation with viewer-local time first and
supporting calendar metadata without exposing provider implementation detail.

## Scope

- A responsive master/detail inbox with an accessible compact drill-in view.
- Localized English and Brazilian Portuguese notification labels and action copy.
- A warm, restrained notification identity for invitation, reminder, unread,
  pending, error, and completed states that is never color-only.
- Clear source navigation and a composable action toolset for RSVP, defer, read,
  dismiss, task completion, and existing permission/capability gates.

## Invariants

- Do not change notification, RSVP, defer, dismissal, sync, or navigation APIs.
- Preserve every notification type, status, callback, focus behavior, and error
  surface. Disabled actions remain truthful and accessible.
- Use core-resolved instants and the shared event time formatter; never infer a
  timezone for offsetless provider values.
- Reflow from 320px through desktop, dark/light appearance, enlarged text, and
  reduced-motion/forced-color fallback without document overflow.
