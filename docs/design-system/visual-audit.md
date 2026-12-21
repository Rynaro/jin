# Jin Design System visual audit

Status: source and browser review recorded after the 24-example guide update.

This audit complements the [visual-language dossier](../visual-language/README.md), the [design-system handbook](../design-system/README.md), and the [adaptive contracts](../../jin-gui/src/design-system/adaptive_contracts.ts). Those sources remain authoritative for product rules and tokens.

## Outcome

The guide now presents 24 live examples sourced from Jin's working primitives. The catalog uses the shared production TemporalEditor for due-date work and the event composer for event ranges. The event specimen keeps Start, End, All day, timezone, and validation semantics distinct from the due-date editor. Its offline preview is deterministic and UTC-only. Core application timezone behavior remains unchanged.

The browser matrix covered 320, 390, 760, 1280, and 1440px, plus 390px dark, forced-colors, and 160% text. It found no document overflow or caption collisions. QA measured a 48px gap before Token reference and 49px after it at 1280px. Checkbox text sits 8px from its mark. Menus and popovers remain in flow, destructive actions are separated, markup can be expanded, and Copy remains available. Native Tauri motion, touch ergonomics, and saved raster approval still require owner sign-off.

## Component review

| Family | Examples | Review and maintenance focus |
|---|---|---|
| Navigation and framing | Route header, Toolbar, Navigation row | Preserve compact jump offsets, roving toolbar focus, current section state, and wrapping header geometry. |
| Actions and controls | Action group, Button, Icon button, Segmented control | Keep primary, secondary, icon, pressed, disabled, and focus states distinct. Check labels and icon meaning at large text. |
| Forms and temporal input | Field, Field group, Due-date editor, Checkbox, Switch, Select, Range | Keep normal-flow labels and adjacent targets. Due-date examples must retain calendar, natural-language, validated clock, commit, cancel, Escape, and focus restoration. Event ranges must retain Start/End, All day, timezone preview, and end-before-start validation. |
| Content and selection | List, Selectable row, Badge | Preserve readable row measures, selected/current semantics, and non-color state cues. Test long titles and metadata wrapping. |
| Feedback and recovery | Status message, Callout, Empty state | Keep pending, success, warning, error, and empty states truthful, readable, and distinguishable without color alone. |
| Overlays and disclosure | Disclosure menu, Popover, Dialog | Keep surfaces bounded and in flow, expose truthful ARIA state, separate destructive actions, and return focus to the trigger on dismissal. |
| Composite workspaces | List-detail workspace | Preserve list/detail hierarchy, readable split geometry, selection, and compact reflow. |

## Prioritized maintenance plan

Near term

1. Keep the guide and published snapshot generated from the Jin GUI source. Run the standalone `file://` smoke after every export and verify no non-file requests or page errors.
2. Retain contract coverage for all 24 catalog entries and the two temporal contracts. Keep explicit checks for natural-language acceptance, invalid range feedback, cancel rollback, Escape, and focus restoration.
3. Recheck the responsive matrix when shared tokens, component geometry, overlay behavior, or typography changes. Include 160% text, dark mode, forced colors, reduced motion, and reduced transparency where relevant.
4. Review new examples against neighboring accepted Jin surfaces before adding a card, border, shadow, or raw color.

Future

- Add a small visual-diff set for the guide's highest-risk seams while leaving persisted references unchanged without owner review.
- Add authoring metadata for component owner, source primitive, state coverage, and last verification date.
- Revisit the event composer and TemporalEditor relationship only when the product itself standardizes those workflows. Keep them separate until then.

## Reproducible checks

```sh
npm --prefix jin-gui run build
npm --prefix jin-gui run test:design-system
pnpm --dir jin-gui visual:selftest
```

The recorded run passed the build, CSS lint, visual selftest with references unchanged, 2,611 frontend tests, and 12 calendar projection tests. These results are browser and source verification. Native Tauri rendering, motion feel, touch ergonomics, and saved raster sign-off remain open owner gates.

## Provenance

Source material includes the Jin visual-language dossier, design-system handbook, adaptive contracts, catalog inventory, production TemporalEditor and event composer, browser sweep across the five viewport widths, and standalone offline smoke results. This document records the audit and maintenance plan. It does not replace those canonical sources.
