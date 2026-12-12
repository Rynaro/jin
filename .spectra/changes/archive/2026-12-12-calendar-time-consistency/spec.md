# Calendar time consistency

Jin uses one validated IANA display zone for the calendar grid, navigation,
current date and now marker. New GUI workspaces use the detected device zone
when available. Existing choices, including UTC, stay in place until the user
chooses another zone. Changing the display zone preserves event instants,
source `start_tzid` and `end_tzid`, floating values and all-day dates.

## Time comparisons

Save an ordered list of optional comparison zones alongside the display zone.
Calculate comparisons for the event date so daylight saving changes are
honored. A 09:00 meeting in Denver falls at 13:00 in São Paulo in January
and at 12:00 in July. Fold matching rows together when a comparison zone
coincides with the event zone.

Show the requested time alongside the user's time when an invitation
includes a source zone. Indicate when the original zone is unavailable.
Never infer it from the organizer or the device. Keep floating times on the
wall clock and all-day dates on their original day.

## Acceptance checks

- **AC-1** Given valid primary and ordered comparison zones, when settings are saved, Jin shall persist zones and preserve event instants. Invalid or duplicate inputs shall retain prior settings.
- **AC-2** Given a primary zone that differs from the device, when Calendar opens or navigates, Jin shall use that zone for dates, grid and current time, and offer the device zone without silently changing existing choices.
- **AC-3** Given an anchored São Paulo and Denver meeting, when it is viewed on the calendar and event surfaces, Jin shall compare the same instant at the meeting date using the correct winter and summer offsets.
- **AC-4** Given a timed event draft, when date, time or zone changes, Jin shall update the scheduling preview, honor core DST warnings and block invalid saves.
- **AC-5** Given an invitation, when a response is reviewed, Jin shall show the original zone when supplied and the corresponding display time, without inventing missing zone information or changing meeting times.
- **AC-6** Given all-day dates or floating wall times, when the calendar displays comparisons, Jin shall preserve those dates and wall times without a fabricated conversion.

## Ownership and verification

Core owns preference validation and persistence. Settings owns editing.
Calendar owns clock geometry and navigation. Shared event presentation
helpers serve preview, detail and the composer. Notification rendering
owns the invitation metadata. Keep layout in the respective feature
stylesheets. Verify both English and Brazilian Portuguese controls and
shared event semantics across entry points.

Use core temporal and projection tests, controller and time-grid tests,
composer and cross-entry draft tests, and notification and RSVP tests.
Cover invalid inputs, duplicate zones, winter and summer, a missing source
zone, date rollover, floating and all-day events, and DST gaps and overlaps.

The previous UTC default can explain late times in São Paulo. The affected
workspace's configuration was not inspected.
