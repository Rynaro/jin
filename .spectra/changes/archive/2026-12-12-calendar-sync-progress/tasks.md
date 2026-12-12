# Implementation and verification

1. Consolidate scheduler and GUI refresh entry points behind one observable
   coordinator and typed already-refreshing outcome.
2. Make lock ownership cleanup scoped and panic-safe; add conservative orphan
   detection without reclaiming live or ambiguous owners.
3. Preserve authentication errors as a separate typed result and keep raw
   lock/provider details out of user-facing summaries.
4. Expose lifecycle state through the existing Tauri signaling boundary.
5. Render a localized accessible Calendar connections busy state, disable
   duplicate triggers, and add reduced-motion styling.
6. Add concurrent backend, error-mapping, controller, localization and browser
   regressions, then run existing Google sync and GUI suites.
7. Verify native behavior for manual refresh, automatic refresh, contention,
   terminal cleanup and genuine reconnect guidance.
