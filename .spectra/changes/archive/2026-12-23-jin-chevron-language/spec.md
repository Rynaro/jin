---
eidolon: vivi
kind: spec
version: 1
created_at: 2026-12-23
change_id: jin-chevron-language
esl_tier: full
status: in_progress
maker: vivi
checker: locke
---

# Jin chevron language

## Scope

Give every directional affordance one coherent, accessible visual language without
changing its product meaning. Native selects retain native behavior with one
integrated 14px trailing caret. Custom pickers fold down to up only while their
real listbox is open. Disclosures move right to down only while their real child
region is expanded. Spatial navigation remains static.

The work includes shared primitive CSS, native and custom select treatment,
adoption in owning product renderers, and a truthful design-system reference. It
does not change option values, calendar behavior, route semantics, or turn
checkboxes, switches, date/time icons, and generic menus into chevrons.

## Approach

Use semantic tokens and a two-stroke decorative primitive. The surrounding
button, summary, row, or combobox owns the 44px target, focus, disabled state,
and ARIA truth. The primitive is never a text glyph or a separate clickable
target. Its short 140ms fold respects reduced motion and forced-colors fallbacks.

Native single selects reserve trailing space and hide duplicate browser arrows
through the enhanced shell or shared vector fallback; multiple selects preserve
platform listbox appearance.

## Acceptance criteria

### AC-CHV-001 (ubiquitous)

GIVEN Jin presents a native single-value select
WHEN the field is at rest, focused, disabled, or in forced colors
THEN it SHALL expose one integrated trailing caret without changing native select semantics
VERIFY: focused `ui_select` tests and native select visual/a11y audit

### AC-CHV-002 (state-driven)

GIVEN a Jin custom picker or disclosure is rendered
WHEN its truthful open state changes
THEN the picker SHALL fold down/up and the disclosure SHALL move right/down only for that state
VERIFY: component state tests and browser inspection of `aria-expanded` and `details[open]`

### AC-CHV-003 (unwanted-behavior)

GIVEN a directional affordance is decorative
WHEN keyboard, pointer, disabled, reduced-motion, contrast, or forced-color preferences apply
THEN it SHALL not create a second target, rotate on focus or hover alone, or lose visible contrast
VERIFY: focused CSS/a11y review and preference matrix

### AC-CHV-004 (event-driven)

GIVEN a product renderer or the design-system guide adopts a chevron
WHEN it declares a role and direction
THEN it SHALL use the shared class contract and preserve its existing behavior
VERIFY: focused renderer, guide, and contract tests
