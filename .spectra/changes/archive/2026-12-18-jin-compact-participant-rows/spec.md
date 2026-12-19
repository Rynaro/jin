# Compact participant rows

## Decision

Refine the event-preview participant disclosure for dense meetings. Email-only
attendees should remain scannable in a short row while RSVP information stays
available to every user.

## Agreed changes

- Keep an email-only identity on one compact row whenever its available width
  permits it.
- Present RSVP state as a restrained trailing glyph on narrow previews, with a
  localized accessible name and hover title. Show the readable label at wider
  widths.
- Preserve a quiet, distinct organizer treatment and retain the existing
  organizer and attendee data.
- Keep one preview-body scroll surface and allow genuinely long identities to
  wrap without clipping.

## Acceptance checks

- A compact preview renders ordinary email-only attendees at roughly 36–40 px
  per row and does not create a nested participant scroller.
- Accepted, tentative, declined, awaiting-response, and organizer states have
  meaningful localized accessible names at every width.
- Named attendees retain their secondary email address and long identities
  wrap within the preview rather than causing horizontal overflow.
