# Calendar and event-preview polish

## Decision

Bring the event preview and Calendar interaction surfaces into the established Jin visual language while preserving existing data, keyboard behavior, and responsive layouts.

## Agreed changes

1. Replace the wrapping “Mais” treatment with a compact, accessible disclosure control.
2. Present participants as structured, concise content within the preview’s single scroll surface.
3. Keep the current-time tracker visibly above idle timed event backgrounds in Day and Week views, with its dot fully inside the grid column.
4. Open an Agenda event from its matching visible grid occurrence when one exists. When it does not, use the exact clicked Agenda button as the anchor. In both cases restore focus to that exact Agenda button when dismissed.
5. Rebuild the expanded Agenda list as a compact, localized schedule with date grouping, time ranges, calendar identity, continuation context, and clear interactive states.

## Acceptance checks

- Existing event-preview actions, disclosure controls, and long participant lists remain keyboard accessible without creating nested scrolling.
- The Day and Week current-time marker remains visible across adjacent events at a shared boundary and cannot intercept event interaction.
- An Agenda row opens the companion from its matching visible grid occurrence. If that occurrence is unavailable, its clicked row remains the anchor, and dismissal restores focus to that exact row.
- Agenda rows use real calendar data and localized labels, retain the existing Agenda scroller, and work at compact widths.
