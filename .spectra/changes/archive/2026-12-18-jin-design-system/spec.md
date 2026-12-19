# Jin design system

## Intent

Make Jin's visual language a living, code-backed system that is as useful to a
designer, engineer, and reviewer as it is pleasant to use. The system preserves
the approved warm native character and turns recurring decisions into shared,
testable contracts. It includes an interactive local reference, implementation
guidance, a complete research record, and visible adoption across Jin's working
surfaces.

## Scope

- Establish foundations for identity, type, semantic color, spacing, shape,
  material, iconography, motion, adaptive windows, accessibility, localization,
  and content.
- Publish an interactive `design-system.html` built from Jin's production
  styles and a typed component catalogue.
- Document reusable components and Jin-specific patterns with actual owners,
  selectors, token roles, keyboard behavior, responsive behavior, and tests.
- Adopt the shared vocabulary in Today, Tasks, Notes, Calendar, Notifications,
  and Settings without changing workflow geometry, controller payloads, stored
  preferences, provider behavior, routes, drafts, or selections.
- Record a reasoned Adopt, Adapt, or Decline decision for every reference in
  the supplied research list.

## Decisions

- Jin remains an evolutionary product system. It is not a migration to an
  external component library.
- The warm continuous canvas, muted-indigo interaction, vermilion Capture and
  seal roles, landscape, system UI type, and Notes-only serif voice remain
  distinctive product identity.
- `docs/design-system/` is canonical for the system. The visual-language
  dossier remains canonical for applying it to workflow-specific surfaces.
- The catalogue is data that names real selectors and owners. It is not an
  abstract replacement component framework.
- Route styles retain feature-owned geometry. Shared primitives only set common
  control, state, focus, density, and preference behavior.

## Acceptance

- The local Vite reference opens at `design-system.html` without Tauri, storage,
  provider, network, console, or horizontal-overflow failures.
- It has landmarks, skip navigation, hash links, searchable sections, live
  specimens, token values, a no-results state, and controls that preview the
  same appearance and accessibility attributes used by Jin.
- The catalogue has purpose, anatomy, variants, sizes, states, keyboard,
  responsive, accessibility, token, owner, test, use, and avoid guidance for
  every listed component.
- The research matrix records each supplied reference once with its link,
  lesson, decision, and Jin application.
- At 320, 390, 760, 960, 1280, and 1440 pixels, at normal and 160% text, the
  reference and main routes avoid document overflow, clipping, orphaned actions,
  and nested page scrolling. Intrinsic focusable component scrollers remain
  permitted.
- Light, dark, forced colors, increased contrast, reduced transparency, and
  reduced motion retain meaningful state and visible focus without color alone.
- Menus, popovers, and dialogs stay in view, support their documented keyboard
  behavior, close with Escape, and restore focus.
- Token discipline, component-contract tests, CSS lint, focused behavior tests,
  full GUI tests, production visual self-test, and the macOS bundle check pass.

## Non-goals

- No framework migration, public package, token interchange pipeline, or
  design-tool synchronization.
- No generic-card treatment for continuous lists, calendars, settings, or
  authored documents.
- No invented loading, provider, scheduling, or success state.
- No persisted visual-reference update without owner approval.
