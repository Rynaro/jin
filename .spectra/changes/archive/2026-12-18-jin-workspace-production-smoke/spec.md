# Production workspace smoke

## Scope

Keep the production-browser smoke aligned with Jin's visible event and Notes
tools. It exercises event tools to start a meeting note, creating a task from a
selection, the actual Notes actions menu, and focus restoration after cancelled
or closed popovers.

## Acceptance

1. The smoke reaches New meeting note through the visible Jin tools menu and
   continues through the real note and task workflow without changing user
   actions.
2. The smoke opens and closes the actual Notes actions menu using accessible
   names and verifies its connected action is visible.
3. Browser smoke coverage verifies accessible focus restoration after the Link
   cancellation fix and closed popovers, with the full production smoke suite
   passing.
4. At 390px wide with accessibility text enlarged to 310%, the Day calendar
   keeps its date identity, time-zone clock, view controls, and Add Event
   affordance in separate reachable rows. Timeline events remain reachable by
   pointer without a sticky day header or all-day rail intercepting the click.
5. At 320px wide with 310% accessibility text, Notification recovery detail
   content, including its Back control and actions, remains within the detail
   pane without horizontal scrolling or reduced text scale.
