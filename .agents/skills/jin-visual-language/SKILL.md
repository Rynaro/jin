---
name: jin-visual-language
description: Design, implement, or review Jin GUI visual styling, interaction presentation, responsive behavior, and design-system consistency; do not use for product or backend-only changes.
---

# Jin visual language

Use this skill when a Jin GUI change affects how a surface looks, feels, reads,
responds, or communicates state. Start with the canonical guide at
[`docs/visual-language/README.md`](../../../docs/visual-language/README.md).
It is the source of truth; `design.md` is historical research.

Before editing, read `jin-gui/src/design-system/adaptive_contracts.ts` and its
`design_system_contract.test.ts`, then identify the affected route, state, renderer/controller, and
closest owning stylesheet. Inspect the existing DOM and behavior. Choose an
existing semantic token and primitive first. Add a narrow adaptive token in
`jin-gui/src/styles/tokens.css` only when a real distinction is missing, and
keep raw colors there. Put responsive rules beside the feature that owns the
geometry. Preserve accessible names, real buttons/links/fields, focus,
`aria-*` state, handlers, storage, and controller payloads. Visual polish must
not create fake product state or expand into backend work. If a visual request
depends on a state, action, or dataset that does not exist, first locate the
real renderer/controller contract or define that contract deliberately before
styling; never invent a retry, deadline, loading, or success state in CSS.

Use Jin's canonical calm-native direction: the warm adaptive canvas, system type,
muted indigo actions and selection, restrained vermilion brand roles, and quiet
semantic color. The landscape vignette and Jin seal are intentional product
identity. Earlier paper/ink, display-type, or glass prescriptions are historical
context only. Keep continuous lists, calendars, settings, and documents out of
generic rounded gray cards. Keep Capture, primary actions, current date, brand,
and danger roles distinct using the semantic tokens in `tokens.css`. Use the
responsive and motion decisions in [`adaptive-design.md`](../../../docs/visual-language/adaptive-design.md).

For Today, treat `TodayProjectionDto` as the presentation contract. Keep the
legacy `AgendaDto`/`today_agenda` path compatible, let core's display timezone
drive date and focus decisions, and preserve the projection's disjoint
attention/due/flexible lanes. Render every active focus item and the real next
event when present; never derive task times or durations in the browser. Keep
promoted task commitments as event rows with event identity, and deduplicate
Connected work by linked entity while retaining its associated agenda event
ids. Hide that rail when the projection has no relationships. Event titles and
task links open an in-place, preview-first modal with an explicit path to the
full detail route; note links keep their existing navigation. The timed agenda
uses one continuous, undivided rail with each marker aligned to its event
content. Timed focus status appears inside its matching event row, while a
separate focus fallback is reserved for non-timed items. Capture and every
preview control must remain real controls with their existing handlers.

For verification, run focused behavior tests when interaction changes, the
relevant style/token checks, and a proportional visual review. Exercise the
actual responsive seams and preference states involved, including large text,
focus, contrast, transparency, motion, and forced colors when relevant. Check
console output and document/page overflow. Use
[`jin-gui-visual-qa`](../jin-gui-visual-qa/SKILL.md) for Playwright evidence;
its browser results do not constitute native Tauri owner sign-off.

Finish by checking the owning cascade, neighboring accepted surfaces, and
`git diff --check`. For shared changes, run the named contract test, CSS lint,
routed GUI behavior tests, and `visual:selftest`. Update the dossier only when the visual rule is implemented
and accepted, and link to the new rule rather than duplicating it elsewhere.
