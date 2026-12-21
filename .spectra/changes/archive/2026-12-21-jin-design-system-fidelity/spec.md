---
eidolon: ramza
kind: spec
version: 1
created_at: 2026-12-21
change_id: jin-design-system-fidelity
esl_tier: full
status: proposed
maker: vivi
checker: kupo
---

# Jin design system fidelity and temporal parity

## Scope

Intent class: CHANGE

Bring the interactive Jin design-system guide and its published static snapshot to
the same visual, behavioral, adaptive, and accessibility standard as Jin itself.
The review covers every published foundation, token surface, specimen, component
card, open overlay, preference preview, product pattern, research table, and
governance section. It includes the four reported defects as examples within a
catalogue-wide review rather than treating them as the complete defect list.

The working source in `jin-gui` remains authoritative. The
`jin-design-system` repository is a generated publication target whose source
revision must be traceable. Product behavior, controller payloads, temporal
meaning, timezone policy, and provider semantics remain unchanged.

The temporal work has two explicit reference contracts. Task, Capture, and defer
due-date editing use the shared `TemporalEditor` in `#jin-due-date-dialog`. Event
creation and editing use their existing date and time range workflow. The guide
must demonstrate both faithfully without presenting them as one interchangeable
control.

Native WebKit rendering, motion feel, tap ergonomics, and final aesthetic approval
require owner review. Backend changes, new calendar semantics, a second component
framework, a wholesale product redesign, and direct hand-editing of the generated
publication are outside scope.

## Approach

Use the existing Jin visual-language dossier, semantic tokens, shared primitives,
real modal shell, and owning feature styles as the implementation authority. Begin
with an inventory that maps each published component to its source selector, owner,
states, specimen, tests, and real product use. Repair the closest owning source when
the defect exists in the product primitive. Keep guide-only layout and teaching
geometry in `styles/design-system.css`.

Specimens must be truthful working examples. Reuse product renderers or extract the
smallest shared presentation helper when that prevents behavioral drift. A guide
harness may supply deterministic example data and callbacks, but it must not copy a
different interaction model or invent product state. Every open overlay must have a
bounded containing block, intentional stacking, reachable dismissal, and stable
space in the specimen presentation.

Treat the 4 and 8 spacing rhythm as a relationship system. Section insets, card
padding, control gaps, captions, code rows, and open-state clearance should resolve
through the existing spacing tokens and reflow according to content. Avoid fixed
heights that only fit the default sample or text scale.

After source fixes, regenerate the standalone snapshot through the repository export
workflow. Do not edit the generated HTML as a separate design authority.

## Coverage matrix

| Area | Required review | Evidence |
|---|---|---|
| Foundations | Canvas continuity, semantic color, typography, 4 and 8 rhythm, radii, separators, elevation, motion, focus | token and contract tests plus wide and compact captures |
| All published components | Anatomy, dimensions, label proximity, states, keyboard behavior, responsive behavior, code sample, owner metadata | catalogue completeness test plus a specimen-state audit |
| Temporal workflows | Shared due-date `TemporalEditor`, event date and time range, validation, all-day and timezone presentation | focused temporal and event tests plus open-dialog captures |
| Overlays | Disclosure menu, popover, dialog, select popup where controllable, focus return, stacking, viewport containment | open-state interaction tests and screenshots |
| Adaptive presentation | 320, 390, 760, 1280, and 1440 widths as applicable, normal and 160% text | scroll-width assertions and responsive captures |
| Preferences | Light, dark, auto fallback, increased contrast, reduced motion, forced colors, reduced transparency where supported | preference tests and targeted captures |
| Publication | Export reproducibility, source revision, asset completeness, keyboard behavior in one-file snapshot | export check and standalone smoke test |
| Governance | Source ownership, semantic token discipline, catalogue-to-contract coverage, generated snapshot policy | contract tests, CSS lint, documentation checks |

## Stories

### Story 1. Establish the fidelity inventory

As a Jin maintainer, I want every catalogue entry mapped to its real primitive and
tested states, so omissions and duplicate authorities are visible before styling.

Timebox: 1d. Risk tag: P0. Executor hint: standard implementation tier with an
inventory artifact and failing regression tests before broad styling.

### Story 2. Repair foundations and specimen geometry

As a design-system reader, I want consistent section, card, field, label, and code
rhythm, so every example is readable at wide, compact, and enlarged-text sizes.

Timebox: 3d. Risk tag: P1. Executor hint: standard implementation tier with
token-backed CSS changes at the owning seam.

### Story 3. Restore interaction fidelity

As a Jin contributor, I want menus, popovers, dialogs, checkboxes, and temporal
examples to behave like their product counterparts, so the guide teaches code that
can be trusted.

Timebox: 4d. Risk tag: P0. Executor hint: standard implementation tier with shared
rendering where it reduces drift and focused behavioral tests.

### Story 4. Prove the adaptive system

As an owner using different viewport and accessibility preferences, I want the full
guide to stay contained, legible, and operable, so the system demonstrates its own
standards.

Timebox: 3d. Risk tag: P0. Executor hint: standard implementation tier with a
deterministic Playwright matrix and explicit native sign-off boundary.

### Story 5. Publish a governed snapshot

As a downstream reader, I want the public snapshot to be reproducible from the Jin
source revision, so the live reference cannot silently diverge.

Timebox: 1d. Risk tag: P1. Executor hint: standard implementation tier with export
and standalone smoke checks.

## Acceptance Criteria

### AC-DS-001 (ubiquitous)
GIVEN the typed catalogue is the published inventory
WHEN the catalogue contract suite enumerates component entries
THEN every published component SHALL have one rendered specimen with source owner metadata
VERIFY: test: design_system_contract catalogue-to-specimen completeness

### AC-DS-002 (event-driven)
GIVEN the guide renders a foundation or component section
WHEN its outer geometry is measured at a supported viewport
THEN section boundaries SHALL use the shared inset rhythm without an unintended empty strip
VERIFY: test: Playwright section-boundary geometry assertions at 390 and 1440 pixels

### AC-DS-003 (state-driven)
GIVEN a component specimen contains adjacent labels, controls, captions, or code
WHEN the specimen is viewed at normal or 160 percent text
THEN related content SHALL remain grouped through existing spacing tokens
VERIFY: test: design-system specimen geometry and token-discipline suite

### AC-DS-004 (state-driven)
GIVEN the checkbox specimen is rendered
WHEN its label wraps or the specimen width narrows
THEN the checkbox SHALL remain adjacent to its label inside one full clickable label target
VERIFY: test: Playwright checkbox label proximity and click-target assertion

### AC-DS-005 (event-driven)
GIVEN a disclosure menu or popover specimen is closed
WHEN a keyboard or pointer opens it
THEN the open surface SHALL remain fully visible without colliding with the specimen code row
VERIFY: test: Playwright open-overlay containment and intersection assertions

### AC-DS-006 (event-driven)
GIVEN a guide overlay is open
WHEN the owner presses Escape or activates its documented dismiss control
THEN focus SHALL return to the control that opened the overlay
VERIFY: test: design-system overlay keyboard and focus-return suite

### AC-DS-007 (state-driven)
GIVEN the guide demonstrates due-date editing for tasks, Capture, or defer
WHEN the temporal specimen opens
THEN the specimen SHALL use the shared `TemporalEditor` presentation states from `#jin-due-date-dialog`
VERIFY: test: temporal specimen parity with `tasks_lists_modal_wiring.test.ts`

### AC-DS-008 (state-driven)
GIVEN the guide demonstrates event creation or editing
WHEN the event temporal specimen renders
THEN the specimen SHALL preserve the event workflow's existing range and all-day semantics
VERIFY: test: event specimen parity with focused event composer tests

### AC-DS-009 (unwanted-behavior)
GIVEN both temporal reference workflows are present
WHEN catalogue metadata and examples are evaluated
THEN the guide SHALL not describe the due-date editor as an event range control
VERIFY: test: catalogue temporal contract distinction assertion

### AC-DS-010 (ubiquitous)
GIVEN a component or guide-only surface is styled
WHEN CSS token discipline is checked
THEN the implementation SHALL use semantic tokens without adding raw component color values
VERIFY: command: pnpm --dir jin-gui lint:css plus token discipline tests

### AC-DS-011 (state-driven)
GIVEN the guide is rendered at 320, 390, 760, 1280, or 1440 pixels
WHEN its page geometry is measured
THEN document scroll width SHALL not exceed viewport width
VERIFY: test: Playwright viewport containment matrix

### AC-DS-012 (state-driven)
GIVEN light, dark, increased contrast, reduced motion, reduced transparency, or forced colors is active
WHEN foundations, controls, selection, danger, Capture, and focus are inspected
THEN each semantic role SHALL remain distinguishable without relying on color alone
VERIFY: test: preference-state accessibility matrix with targeted screenshots

### AC-DS-013 (event-driven)
GIVEN a reader operates every interactive specimen by keyboard
WHEN focus moves through visible enabled controls
THEN each control SHALL expose a truthful accessible name, role, state, and visible focus indication
VERIFY: test: accessibility snapshots and keyboard traversal suite

### AC-DS-014 (ubiquitous)
GIVEN catalogue specimens use deterministic example data
WHEN they are exercised in the local guide
THEN they SHALL not invoke Tauri, providers, user data, or product persistence
VERIFY: test: design-system standalone command-boundary assertion

### AC-DS-015 (event-driven)
GIVEN the Jin working source passes its design-system checks
WHEN the standalone guide is exported
THEN the publication SHALL record the exact Jin source revision used to generate it
VERIFY: command: npm --prefix jin-gui run export:design-system plus SOURCE_COMMIT check

### AC-DS-016 (state-driven)
GIVEN the generated single-file publication is opened without the Jin application
WHEN its search, preferences, copy actions, specimens, and navigation are exercised
THEN the publication SHALL remain operable without console errors
VERIFY: test: standalone exported-guide Playwright smoke suite

### AC-DS-017 (event-driven)
GIVEN a shared primitive or token changes during this work
WHEN the focused and neighboring product tests run
THEN existing Jin route behavior SHALL remain unchanged
VERIFY: command: focused component tests plus visual:selftest and production build

### AC-DS-018 (state-driven)
GIVEN browser verification is complete
WHEN the change is presented for final acceptance
THEN native rendering status SHALL remain unapproved until the owner completes the Tauri sign-off checklist
VERIFY: gate: report contains `CI STATUS: LOGIC VERIFIED — VISUALS NOT VERIFIED` pending owner sign-off

## Confidence

The requested outcome, authorities, source-to-publication flow, reported defects,
and temporal reference boundaries are sufficiently defined for implementation.
Confidence is high for browser behavior and source ownership. Native rendering
remains a deliberate owner-validation gate.

## Rejected Alternatives

- Build an independent documentation component library. This would create a second
  source of truth and allow the guide to teach behavior that Jin does not ship.
- Patch only the four screenshots. This would leave the unreviewed catalogue and
  responsive states untrusted.
- Copy the due-date dialog markup into a static specimen. This would reproduce its
  appearance while allowing lifecycle, validation, and keyboard behavior to drift.
- Replace both temporal workflows with one universal picker. Their domain semantics
  differ, so convergence requires a separate product decision outside this change.

## Risks

| Risk | Tag | Mitigation |
|---|---|---|
| Guide-only fixes conceal defects in the product primitive | P0 | Map each defect to its owning selector before editing |
| Shared CSS repair changes accepted product routes | P0 | Run focused neighbors and `visual:selftest` before export |
| Native time controls vary by browser and platform | P1 | Teach Jin workflows around the control and require owner Tauri sign-off |
| Open overlays pass screenshots while failing keyboard use | P0 | Pair geometry assertions with focus and dismissal tests |
| Large visual matrices become unmaintainable | P1 | Keep deterministic assertions broad and persisted rasters owner-reviewed |
| Generated publication diverges from source | P0 | Generate from Jin and verify the source revision on every publication |
