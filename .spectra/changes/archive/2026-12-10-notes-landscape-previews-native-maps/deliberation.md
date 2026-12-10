# Deliberation

[DECISION] The change stays split across the shared Notes presentation layer and the macOS navigation boundary. This preserves one interaction contract in Edit and Read/History while fixing the platform-specific cause of Maps blank frames.

The intended interaction keeps Edit and Read/History distinct. Edit uses the localized ellipsis menu for source, open, and inline actions, with keyboard activation leaving authored source unchanged. Read and History expose linked-card preview or reload actions without mutation controls. The card uses a 16:7 landscape preview, eager map loading after explicit action, a visible Reload map action, and the existing Open in browser action.

The native diagnosis identifies Wry 0.57.4 applying the existing Tauri navigation callback to WKNavigationAction child frames. The chosen native boundary therefore permits only the validated Google Maps child-frame routes and forwards all other selectors and navigation cases to the retained Wry delegate. Main-frame Jin navigation and popup denial remain governed by the existing policy.

[ACTION] Vivi owns implementation. VIGIL independently verifies actual macOS provider rendering and the main-frame/popup guard. The owner opens the rebuilt Jin.app for visual inspection. The final verification envelope records the independent result.

[GAP] The source handoffs do not include the final native test output or package path. Those are recorded by the checker and build step after implementation.

## Provenance

- Source artifacts: current change.json, Vivi handoff landscapecards, ATLAS native diagnosis, VIGIL acceptance gates, archived Notes link-preview change.
- Coverage: decisions, interaction boundaries, ownership, and unresolved verification evidence are recorded.
