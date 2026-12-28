---
eidolon: ramza
kind: spec
version: 1
created_at: 2026-12-23
change_id: jin-control-and-dialog-parity
esl_tier: full
status: proposed
maker: vivi
checker: locke
---

# Jin control and dialog parity

## Scope

Intent class: CHANGE

Bring the reported popover, switch, temporal validation, toolbar menu, and
confirmation examples into Jin's shared visual and interaction language. Repair
the closest shared owner when the same defect can affect the product. Keep
guide-only teaching geometry in the guide stylesheet and regenerate the public
snapshot from the tested source.

Product payloads, calendar meaning, persistence, and existing handlers remain
unchanged. The work does not invent Archive undo behavior. It documents the
consequence ladder and uses a genuine destructive decision when demonstrating a
confirmation dialog.

Native WebKit appearance, motion feel, and tap ergonomics remain subject to owner
validation after browser verification.

## Decisions

- Open popovers retain a deliberate gap from their trigger, one elevated warm
  surface, bounded placement, Escape dismissal, and focus return.
- Switch tracks and thumbs use shared geometry with equal block-axis insets in
  both states.
- Validation guidance occupies space beneath the full field group. It uses a
  concise recovery sentence, a semantic glyph, and `aria-describedby` while the
  input and action keep their stable inline geometry.
- Toolbar More uses the same icon-led command rows, grouping, neutral ink, and
  keyboard behavior as Jin's accepted Notes menu.
- Confirmation friction follows consequence. Reversible organization actions
  keep their current behavior. Destructive or hard-to-reverse actions use the
  shared dialog family.
- A confirmation names the action and consequence, focuses the safest meaningful
  action, contains focus, supports Escape when cancellation is safe, and restores
  focus to its invoker.

## Acceptance criteria

### AC-CTRL-01

GIVEN the Event details specimen is closed
WHEN the owner opens its popover
THEN the popover SHALL be visually separated from its trigger, contained in its specimen, and return focus after dismissal
VERIFY: Playwright geometry, keyboard dismissal, and focus-return checks

### AC-CTRL-02

GIVEN a shared switch is rendered in either state
WHEN its track and thumb geometry are measured
THEN the thumb SHALL be optically centered with equal block-axis insets and a truthful checked state
VERIFY: shared switch contract test and light/dark browser captures

### AC-CTRL-03

GIVEN the calendar date and time field changes from valid to invalid
WHEN validation guidance appears
THEN the field group SHALL preserve its usable inline width and neighboring control alignment
VERIFY: TemporalEditor layout test at valid and invalid states

### AC-CTRL-04

GIVEN a temporal value is invalid
WHEN Jin presents recovery guidance
THEN the field SHALL expose a concise humane message, error icon, semantic state, and programmatic description without relying on color alone
VERIFY: accessibility snapshot and invalid-field contract test

### AC-CTRL-05

GIVEN the toolbar More menu is opened
WHEN its commands are rendered
THEN the menu SHALL use Jin command-row typography, icon alignment, grouping, focus, and danger roles instead of link styling
VERIFY: menu parity test against the Notes action-menu contract

### AC-CTRL-06

GIVEN a confirmation dialog is required for a destructive or hard-to-reverse action
WHEN the dialog opens
THEN it SHALL use the shared Jin modal anatomy with a specific title, named consequence, safe initial focus, action-specific labels, focus containment, Escape handling, and focus restoration
VERIFY: native-dialog semantics, keyboard cycle, and responsive geometry tests

### AC-CTRL-07

GIVEN the guide demonstrates confirmation behavior
WHEN the example action is reversible Archive
THEN the guide SHALL distinguish Archive from destructive confirmation without adding product behavior or a fictional undo handler
VERIFY: guide copy contract and deterministic specimen action test

### AC-CTRL-08

GIVEN the changed controls render at compact, medium, and expanded widths
WHEN normal and 160 percent text are applied
THEN content SHALL remain readable, targets usable, and the page free of unintended overflow
VERIFY: Playwright matrix at 320, 390, 760, and 1440 pixels

### AC-CTRL-09

GIVEN shared component styling is changed
WHEN the implementation is verified
THEN semantic tokens, adaptive preferences, and existing handlers SHALL remain intact
VERIFY: CSS lint, token tests, focused behavior tests, visual:selftest, and production build

### AC-CTRL-10

GIVEN the guide source passes acceptance
WHEN the standalone guide is exported
THEN the generated publication SHALL match the tested Jin source and remain operable without console errors
VERIFY: standalone export smoke test and SOURCE_COMMIT check
