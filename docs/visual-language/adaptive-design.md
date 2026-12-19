# Jin adaptive design

This note records responsive and motion decisions for Jin's current web/Tauri UI.

## Window-led behavior

Windows describes repositioning, resizing, reflowing, showing, hiding, and
re-architecting content as space changes. Android's list-detail layout keeps
both panes in expanded windows and shows one pane at a time in medium and
compact windows. Apple treats a sidebar as wide-window navigation that
collapses when space is limited. See [Windows responsive design](https://learn.microsoft.com/en-us/windows/apps/design/layout/responsive-design),
[Android canonical layouts](https://developer.android.com/develop/adaptive-apps/guides/canonical-layouts),
and [Apple sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars).

[DECISION] Jin uses these behavioral modes while keeping feature geometry local.

- Compact is below 760px, or any width forced by accessibility text. A fixed
  bottom bar exposes Today, Tasks, Capture, Notes, and Calendar. The upper
  utility row keeps Jin, Find, and Notifications visible, while the existing
  drawer exposes secondary destinations and context. Opening the drawer makes
  the bottom bar inert and dismissal restores focus to its reveal control.
  Detail replaces its list and Back restores the list and focus.
- Medium is 760–959px. The existing 56px direct-link rail remains available and
  a route-context trigger opens contextual navigation. A route keeps one primary
  pane and may place an inspector or supporting content in an overlay.
- Expanded is 960px and above. The persisted navigation preference selects the
  236px sidebar or the rail. List-detail layouts appear only when both panes
  remain readable.

The same navigation DOM, route, selection, drafts, and focus survive mode
changes. Calendar's seven-column grid and Notes' reading measure retain their
feature-owned geometry.

## Product examples

Todoist demonstrates contextual creation beside a persistent sidebar on larger
screens while keeping capture and keyboard actions available. Its phone flow
puts the primary creation action in direct reach. See [Todoist tasks](https://www.todoist.com/help/todoist/features/introduction-to-tasks-080OAXric).
Apple Notes demonstrates a library toggle that lets a document take the full
screen on iPad while preserving a path back to the library. See [Notes on iPad](https://support.apple.com/en-euro/guide/ipad/ipade2318ee3/27/ipados/27).
These are interaction references, not visual templates for Jin.

Jin defers a DTCG runtime migration. The [DTCG 2025.10 format](https://www.designtokens.org/tr/2025.10/format/)
is a useful future interchange format, but the current CSS custom properties
already carry Jin's adaptive themes and platform behavior. A second generation
pipeline would add migration risk before Jin needs another native renderer or
design-tool synchronization.

## Accessibility and motion

WCAG reflow requires content to remain usable at a 320 CSS-pixel equivalent
without two-dimensional page scrolling, except where the layout is intrinsic to
the content. See [WCAG reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html).
Jin uses a 44px coarse-pointer target across its web/Tauri layer. Every state
has a non-color cue and focus remains visible and unobscured.

Motion is limited to orientation, feedback, and continuity. Each transition has
a named token and a reduced-motion result. Reduced transitions use zero duration
and delay so hidden focus is never delayed. State feedback remains visible as a
static cue. See [WCAG animation from interactions](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html)
and Apple's [reduced motion criteria](https://developer.apple.com/help/app-store-connect/manage-app-accessibility/reduced-motion-evaluation-criteria/).

## Ownership

Runtime tokens remain in `jin-gui/src/styles/tokens.css`. Shared component and
adaptive contracts live in `jin-gui/src/design-system/adaptive_contracts.ts`.
Contract coverage is tested by `design_system_contract.test.ts`. Route styles
own intrinsic geometry. The existing `visual:selftest` exercises six responsive
production DOM scenarios and five raster scenarios using temporary references.
`visual:compare` uses persisted images and requires owner review for any visual
change. Browser evidence verifies DOM behavior and layout only. Native Tauri
rendering, device tap ergonomics, and motion feel remain owner review items.
