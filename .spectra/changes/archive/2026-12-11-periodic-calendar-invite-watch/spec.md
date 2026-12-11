# Periodic calendar invitation watch

## Intent

Keep connected Google Calendar invitations timely in Jin while the desktop app
is open, without turning a background check into a calendar publication or an
automatic RSVP.

## Acceptance checks

1. Given at least one connected and enabled calendar, when Jin starts and once
   per successful minute thereafter, then it performs an inbound-only
   incremental pull for each enabled route.
2. Given an inbound pull imports or cancels an event, when the calendar view is
   open, then it refreshes from the persisted projection without changing event
   time-zone, all-day, recurrence, or route identities.
3. Given an incoming invitation, when the pull completes, then it is reconciled
   into the durable notification center and delivered by the existing scheduler
   when native notifications are allowed.
4. Given pending local publication work or an invitation response, when the
   watch runs, then it does not drain the outbox, send provider mutations, or
   change the response.
5. Given one account or provider request fails, when another enabled route is
   healthy, then the healthy route continues at the one-minute cadence. When no
   route succeeds, retries back off from two to five minutes.

## Boundaries

The watch is active only while the desktop app is running. It uses the existing
per-destination pull locks and account/route generation guards. Native delivery
remains optional and a calendar refresh still occurs when notifications are
disabled.
