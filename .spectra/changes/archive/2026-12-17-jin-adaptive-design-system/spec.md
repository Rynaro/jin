# Jin adaptive design system

## Decision

[DECISION] Jin extends its existing CSS-native visual system with semantic
tokens, machine-readable component contracts, explicit adaptive modes, named
motion, and protected responsive checks. Existing controllers, DTOs, storage,
routes, and accessibility behavior remain authoritative.

## Acceptance checks

### AC-UI-01

Given each primary route, when the window is 320, 390, 760 or 1440 CSS pixels
wide, Jin SHALL reflow without horizontal page overflow and keep route controls
reachable. Verify with the Playwright matrix and rendered assertions.

### AC-UI-02

Given shared UI controls, when a contributor changes a role, state or motion
binding, the design contracts SHALL resolve to defined semantic tokens and
component styles. Verify with Vitest design contracts and stylesheet lint.

### AC-UI-03

Given a compact workspace, when the owner changes routes or dismisses a drawer
or dialog, Jin SHALL keep navigation keyboard accessible and restore focus after
dismissal. Verify with controller tests and fixture keyboard checks.

### AC-UI-04

Given a tablet or desktop window, when the available content width changes, Jin
SHALL adapt route controls, panes and navigation while preserving selection and
command semantics. Verify with rendered scenarios and existing GUI behavior
tests.

### AC-UI-05

Given a motion or appearance preference, when the system or user reduces motion
or changes appearance, Jin SHALL preserve state cues and suppress nonessential
movement when reduced. Verify with preference tests and manual Playwright
checks.

### AC-UI-06

Given a future interface change, when a contributor consults the Jin skills, the
workflow SHALL reference one visual direction, component contracts and browser
checks with native review distinct. Verify with independent guide and skill
review.

### AC-UI-07

Given an integrated build, when the existing GUI gates run, tests, CSS lint,
production build and visual detector SHALL pass without updating visual
references. Verify with `pnpm test`, `lint:css`, `build`, `visual:selftest` and
`git diff --check`.

## Scope

In scope are visual tokens, shared primitives, contracts, shell behavior, route
presentation, responsive checks, motion binding, and guide updates. Out of scope
are backend behavior, new DTO states, storage, sync, native Swift or Kotlin UI,
and a component-framework migration.
