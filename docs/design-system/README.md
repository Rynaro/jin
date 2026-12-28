# Jin design system

Jin is a calm, native-feeling workspace for time, tasks, notes, and the small
decisions that connect them. This system makes its visual and interaction rules
usable in code. It is not a visual kit to apply indiscriminately.

The system has three connected layers.

1. Foundations establish identity, semantic tokens, type, spacing, motion,
   adaptive behavior, and accessibility expectations.
2. Components give recurring controls stable anatomy, states, keyboard rules,
   source ownership, and tests.
3. Product patterns explain how those components serve Jin's actual workflows.

## Start here

Open the [local interactive reference](../../jin-gui/design-system.html) at
`/design-system.html`. It uses the same tokens, component styles, preference
attributes, and typed catalogue as Jin. The page stays outside product
navigation and does not access Tauri, providers, or user data.

- [Foundations](foundations.md) covers the visual and behavioral grammar.
- [Components](components.md) defines reusable controls and boundaries.
- [Patterns](patterns.md) applies the system to real Jin work.
- [Research](research.md) records the evidence and decisions behind the system.
- [Governance](governance.md) explains how the system changes safely.
- [Notes content](notes-content.md) defines the versioned Markdown rendering contract.

## Principles

### Calm hierarchy

Use space, type, and quiet separators before adding surfaces. The owner should
always be able to identify the current place, current work, and next action.

### Truthful state

Show only states that exist in the product. A saved, synchronizing, unavailable,
or failed message must be tied to a real operation and provide recovery when it
is useful.

### Local continuity

Keep a response close to the task, event, note, calendar cell, or notification
that caused it. Lists lead to previews or details without losing location.

### Accessible by default

Native semantics, visible focus, names, dynamic type, and preference-aware
rendering are baseline behavior. They are not a later compliance pass.

### Identity with restraint

Indigo expresses interaction and selection. Vermilion belongs to Capture and
the seal. The landscape and seal create recognition at meaningful moments.
Notes alone use the literary serif voice for authored content.

### Content before decoration

Jin uses a continuous warm workspace. Cards, shadows, and color earn their
place when they explain state, ownership, elevation, or an interaction boundary.

## How to extend Jin

1. Find the closest existing component and its owner in the catalogue.
2. Use an existing semantic token before adding a new one.
3. Keep the feature's intrinsic geometry in its route stylesheet.
4. Preserve native semantics, names, state, focus, payloads, drafts, and routes.
5. Test the affected behavior and the relevant adaptive preferences.
6. Capture evidence at the seam that changed, then check the adjacent accepted
   surface.

The [visual-language dossier](../visual-language/README.md) remains the
normative guide for Jin's current product appearance. This system provides the
shared vocabulary and the maintenance discipline behind it.
