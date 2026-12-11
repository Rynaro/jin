---
eidolon: ramza
kind: spec
version: 1
created_at: 2026-12-10
---

# Readable calendar names in the sidebar

## Scope

Calendar visibility rows in the Calendar sidebar currently place the calendar label and account alias in one inline string. Narrow rail widths make those strings collide visually, which slows scanning and can make two calendars with the same name difficult to distinguish.

This change is limited to the existing Calendar visibility filter rendered by `createCalendarFilter`. It covers the label structure, the owning Calendar styles, and focused behavior evidence. It preserves the current identity model, calendar order, color mapping, checkbox semantics, visibility persistence, filter behavior, focus restoration, empty state, and GUI-only no-bridge-write contract.

Planned production and test scope:

- `jin-gui/src/controllers/calendar_view_controller.ts`
- `jin-gui/src/styles/calendar.css`
- `jin-gui/src/__tests__/calendar_filter.test.ts`
- `jin-gui/src/__tests__/calendar_view_controller.test.ts`

Backend, sync, calendar projection, event layout, account routing, filtering semantics, data migration, and navigation geometry are out of scope.

## Approach

Render the calendar label as the primary line and the account alias, when present, as quieter secondary context on its own line. Keep the checkbox and calendar-color swatch in a stable leading track while the text track takes the remaining width and grows with its content. Rows are content-sized and retain the current continuous-list treatment.

Both identity parts remain fully readable through natural wrapping, including unbroken strings. Do not introduce line clamping, ellipsis, clipping, a fixed row height, or a tooltip as the only path to the full identity. A short local calendar name remains a single content-sized line with no reserved metadata gap. A long name may use as many lines as its available width requires.

The checkbox's accessible name includes the calendar label and account alias when an alias exists, so repeated calendar labels remain distinguishable without relying on color or position. The current label/input relationship and shared checkbox primitive remain authoritative. Use existing semantic colors and typography roles for the secondary account text and current focus indication.

## Stories

1. A person scanning calendars can read each calendar name and its account context without decoding a crowded inline string. Vivi implements the existing primary/secondary identity structure and content-sized row styling in one focused iteration.
2. A person with duplicate calendar names can identify and toggle the intended account-specific calendar using sight, keyboard, assistive technology, or touch. Focused tests cover accessible names, independent identity keys, toggling, and the existing no-bridge-write guarantee.
3. A person using the compact navigation drawer or accessibility text scale can reach every calendar control without clipped text or horizontal page scrolling. Browser QA covers the normal desktop rail, a 390px compact state, and the repository's accessibility text-scale state.

## Acceptance Criteria

### AC-CALNAME-01 (event-driven)
GIVEN a calendar identity has a label and an account alias
WHEN the Calendar visibility filter renders the row
THEN the row SHALL present the complete calendar label as primary text with the complete account alias as secondary text
VERIFY: focused DOM assertions in `calendar_filter.test.ts` plus a 1280x800 Calendar screenshot

### AC-CALNAME-02 (event-driven)
GIVEN a calendar identity has no account alias
WHEN the Calendar visibility filter renders the row
THEN the row SHALL reserve no empty secondary-text line
VERIFY: focused DOM assertion plus a browser row-height check showing a short local name has no reserved metadata gap

### AC-CALNAME-03 (event-driven)
GIVEN two calendar identities share the same calendar label across different accounts
WHEN the visibility filter renders their controls
THEN each checkbox SHALL have an accessible name that contains its calendar label and its own account alias
VERIFY: role/name queries in `calendar_filter.test.ts` for duplicate-label fixtures

### AC-CALNAME-04 (event-driven)
GIVEN a calendar label or account alias exceeds the available text-track width
WHEN the row lays out at supported sidebar widths
THEN the complete identity text SHALL wrap naturally without ellipsis, line clamping, or clipping
VERIFY: owning CSS review plus 390px browser screenshots with long and unbroken fixture values

### AC-CALNAME-05 (state-driven)
GIVEN the repository accessibility text-scale state is active
WHEN the visibility filter renders at 390px
THEN every calendar row SHALL grow to contain its full identity text without document-level horizontal overflow
VERIFY: accessibility-scale screenshot and browser scroll-width check at 390px

### AC-CALNAME-06 (state-driven)
GIVEN a calendar row spans multiple text lines
WHEN the filter renders the row at desktop or compact width
THEN its checkbox and color swatch SHALL remain in a stable leading track without shrinking or overlapping the text
VERIFY: computed-style review and screenshots at desktop and compact widths

### AC-CALNAME-07 (event-driven)
GIVEN duplicate labels have distinct stable calendar keys
WHEN either checkbox is toggled
THEN only the selected calendar identity SHALL change visibility
VERIFY: independent-toggle assertions in `calendar_filter.test.ts`

### AC-CALNAME-08 (event-driven)
GIVEN a calendar checkbox is toggled
WHEN the existing filter change handler completes
THEN the GUI-only visibility update SHALL perform no Tauri bridge write
VERIFY: preserve or extend the no-bridge-write assertion in `calendar_filter.test.ts`

### AC-CALNAME-09 (event-driven)
GIVEN the filter rerenders after its identity signature changes
WHEN a calendar checkbox previously held keyboard focus
THEN focus SHALL return to the checkbox with the same stable calendar key
VERIFY: existing focused behavior test or focused code review plus a keyboard browser check

## Rejected Alternatives

Truncating each row to one line with a tooltip keeps the list compact but hides identity during keyboard, touch, and ordinary scanning, which conflicts with the requirement that names remain productive to read.

Allowing the current combined `calendar · account` string to wrap prevents some overlap with a small edit, but it gives the calendar and account equal hierarchy and makes duplicate calendar names slower to compare.

Primary calendar text with secondary account context and natural wrapping preserves complete identity, makes repeated names comparable, and fits the existing continuous-list and semantic-type system without introducing new product behavior.

## Risks

Content-sized rows can reduce the number of simultaneously visible calendars. The filter is already a bounded contextual list, so readable identity takes precedence over fixed density. Keep spacing restrained and let names consume only the height their content requires.

Splitting text into spans can change the computed accessible name. Verify both unique and duplicate labels by role and name. Shared checkbox CSS already owns the hidden native input and focus mark, so keep the change in the Calendar renderer and Calendar stylesheet.

Long unbroken strings and accessibility scaling can expose overflow in the navigation drawer. Exercise both compact width and accessibility text scale and inspect document width rather than relying on screenshots alone.

## Verification

Run the focused Calendar filter and Calendar view-controller tests, Calendar style lint, production frontend build, and `git diff --check`. Browser QA uses the deterministic fixture at `http://127.0.0.1:1420` with the 1280x800 baseline and a 390px compact state, then repeats the compact state with accessibility text scale. Inspect accessible names before interaction, a short local row's content-sized height, keyboard focus after rerender, console output, document overflow, long unbroken values, duplicate labels, and the changed hierarchy in light and dark appearance. Browser evidence remains separate from native Tauri owner sign-off.

## Confidence

The renderer, identity model, owning stylesheet, and focused behavior suite are already localized and preserve the needed account identity. The selected treatment reuses existing primitives and requires no backend contract. Confidence remains contingent on the focused DOM tests and compact/accessibility browser evidence because the supplied screenshot reveals a rendering failure that static CSS review alone cannot close.
