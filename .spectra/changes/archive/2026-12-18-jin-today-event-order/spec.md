# Today schedule ordering

## Decision

Keep the core agenda projection as the single chronological authority. The GUI
copies timed-event order and never compares source wall-clock strings. Floating
events resolve in the configured display zone, including imported data that
retains a timezone identifier.

## Acceptance checks

- An anchored 13:15 São Paulo event, a floating 14:00 event, and a 12:00
  Edmonton event on January 15th appear in chronological order.
- A January 15th 12:00 Edmonton event displays as 16:00 in São Paulo.
- Floating agenda entries retain absent start_utc and end_utc values.
- Today focus continues to identify the event selected by the core projection.
