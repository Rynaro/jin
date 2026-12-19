# Jin cozy workspace

## Decision

[DECISION] Implement the user-approved cozy workspace as the presentation layer
for Jin's existing web and Tauri GUI. The approved visual reference is
`.artifacts/playwright-mcp/cozy-approval/review.html` and its 18 proposal
images. Preserve controllers, DTOs, invokes, storage, routes, dialogs,
selection, drafts, and product semantics. Adapt the composition to real data
and existing empty, loading, error, and conflict states. Preview-only content
does not become product behavior.

## Scope

In scope are `jin-gui/index.html`, semantic theme tokens, the shared shell and
adaptive navigation, route-owned styles and render markup for Today, Tasks,
Notes, Calendar, Notifications, and Settings, motion and reduced-motion
behavior, focused GUI tests, responsive visual evidence, and the visual-language
guide.

Out of scope are Rust core, Tauri commands, DTO or storage changes, sync
behavior, backend data, new product features, and accepting or replacing saved
visual-reference images.

## Acceptance checks

### AC-COZY-01

Given any of the six primary routes, when rendered at 390 by 844, 820 by 1100,
and 1440 by 960, Jin SHALL match the approved composition, hierarchy, warm
palette, typography, and spacing within real-data constraints, with no
horizontal page overflow. Verify by Playwright screenshots and side-by-side
review against approved images.

### AC-COZY-02

Given navigation at compact, medium, and expanded widths, when the user changes
routes, opens Capture, uses Find, or enters Settings or Notifications, Jin SHALL
expose truthful active state, reachable 44px coarse-pointer targets, and the
same existing handlers, history, and keyboard semantics. Verify controller
tests and keyboard and touch Playwright flows.

### AC-COZY-03

Given Today data, when the projection contains current or upcoming events,
due or flexible tasks, and related work, Jin SHALL render the factual date
masthead, continuous schedule, task lane, and conditional related work without
duplication or browser-derived times. Verify existing and focused Today
render/controller tests.

### AC-COZY-04

Given Tasks, Notes, Calendar, Notifications, and Settings, when their existing
list/detail, editing, selection, filtering, action, empty, loading, error, or
conflict states are used, Jin SHALL preserve behavior and present them using
the approved visual hierarchy. Verify route-specific DOM/controller suites and
Playwright state flows.

### AC-COZY-05

Given dark, increased-contrast, reduced-transparency, forced-colors, or
reduced-motion preferences, Jin SHALL keep text, focus, and state cues legible,
encode meaning beyond color, and remove nonessential transition duration and
delay. Verify token/a11y tests and browser preference checks.

### AC-COZY-06

Given a resize across 390, 760 or 820, 960, and 1440 widths, Jin SHALL preserve
route, selection, open detail, drafts, and focus while switching navigation and
layout modes. Verify responsive state-retention Playwright flows.

### AC-COZY-07

Given the integrated GUI, when the named GUI gates run, `pnpm --dir jin-gui test`,
`lint:css`, `build`, `visual:selftest`, focused token/contract tests, and
`git diff --check` SHALL pass without changing persisted visual references.

### AC-COZY-08

Given final browser evidence, the result SHALL remain pending native
Tauri/device owner review for rendering, tap ergonomics, and motion feel.

## Implementation order

1. Establish approved warm-light and dark semantic tokens, type hierarchy,
   separators, action colors, landscape treatment, and shared primitives.
2. Update the real shell. Expanded uses the single navigation sidebar, medium
   uses the compact rail, and compact uses a fixed five-item bottom navigation
   with central Capture and top utility actions. Reuse router, sidebar, and
   capture actions.
3. Apply the approved route compositions while retaining real render and
   controller data contracts.
4. Add restrained named transitions and zero-duration reduced-motion results.
5. Update tests and visual evidence, then the dossier after verification.

## Risk focus

CSS cascade ownership, a mobile bottom bar obscuring controls, medium-width
clipping, duplicate route headings, and mockup geometry becoming fake product
logic need targeted review. Existing production screenshots remain regression
evidence. The approved preview set is the visual target.
