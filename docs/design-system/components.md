# Components

The full data contract lives in
[`catalogue.ts`](../../jin-gui/src/design-system/catalogue.ts). The interactive
reference renders it directly. This guide adds the decisions that help a person
choose the right component.

## Route identity and actions

Use a route header for a top-level working area. Its title tells a person where
they are. Its subtitle adds current context. Its actions are few, direct, and
ordered by likely use. The header is not a generic hero or a place to repeat
every filter.

Use an action group for related controls. One primary action can lead. Secondary
actions remain quiet. Destructive operations remain distinct and usually live
in a confirmation or appropriately labelled menu.

Toolbars hold repeated contextual commands. Keep frequent controls visible.
Place secondary commands in a labelled More disclosure. Do not allow a toolbar
to form arbitrary wrapped rows that separate commands from the object they
affect.

## Input and choice

Fields have a label, a helpful hint when needed, and a specific error message.
Hints explain format or consequence. Errors explain what is wrong and how to
recover. A field group communicates a genuine relationship, such as event time
and timezone or an appearance preference. It is not a visual wrapper.

Use a checkbox for independent selection or completion. Use a switch for an
immediate binary preference. Use a select for one known choice from a compact
set. Use a segmented control for a small immediate in-place view choice. Use a
range for continuous adjustment with a visible value. Each choice must preserve
native keyboard behavior and a non-color state cue.

## Directional indicators

Chevron direction is a promise about the result. A compact 14px down caret
belongs in the trailing area of a native select, a custom picker, or a labelled
scope such as **Folders**. A 16–18px left or right chevron moves through space:
previous and next controls, or a whole row that opens a child destination.

For a true disclosure, the indicator points right while collapsed and down only
when its labelled panel is actually open. A custom choice points down while
closed and folds up while open. Focus and hover never rotate either one. Use an
ellipsis for a generic **More** menu; switches use their track and thumb, and
checkboxes and radios use their check or dot. Date and time fields use calendar
and clock affordances, never a generic caret.

Every directional control has a 44px target where practical, a visible focus
ring, and a stable accessible name. A custom picker exposes its expanded state,
supports arrow navigation, Enter selection, Escape close, and returns focus to
its trigger. Prefer a native select whenever custom presentation is not needed.

## Collections and status

Lists are Jin's default collection surface. Rows prioritize identity, then the
metadata that makes comparison easier, then quiet local actions. Selection must
be visible apart from focus. A badge is compact metadata, never the only proof
of a critical state.

Status messages describe a real pending, saved, success, paused, or error
condition. A callout adds longer contextual guidance or recovery. An empty state
names what is absent and gives one useful next action. Do not use an empty state
while a real load is pending.

## Transient surfaces

Use a disclosure menu for infrequent actions on the current object. Group the
menu by intent. Escape closes it and returns focus. A popover holds short,
anchored contextual content. If the content becomes a workflow, use a dialog or
full route. A dialog contains a decision, confirmation, creation step, or
preview that needs to hold focus. It has an accessible title, constrained visual
viewport, and clear exit.

### Confirmations and dialogs

Use a confirmation only when an action is destructive, hard to reverse, or
needs a final decision. The title names the action and object. Its supporting
sentence names the consequence or recovery path. Use action-specific labels
such as **Archive note**, **Keep note**, or **Discard changes**. Avoid generic
confirmation labels.

Jin confirmations use the shared `ConfirmDialog` anatomy. They have a bounded
warm surface, an optional quiet action glyph aligned with the title, one short
message, and a calm footer. The secondary action comes first and receives
initial focus. Escape and Cancel restore focus to the initiating control. A
caller can disable backdrop dismissal when its decision must stay explicit.
Destructive variants use the semantic danger role only for the action that
causes loss.

Archive is recoverable and uses the standard action role with clear recovery
copy. A destructive confirmation names what cannot be recovered. This follows
[WAI-ARIA’s modal dialog guidance](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/),
[Fluent’s dialog guidance](https://fluent2.microsoft.design/components/web/react/core/dialog/usage),
and [Carbon’s modal guidance](https://carbondesignsystem.com/components/modal/usage/).

## Navigation and composition

Use a navigation row for a stable destination. It is a link, has an accessible
current state, and becomes a rail, drawer, or bottom item as the shell changes.
A list-detail workspace keeps one collection and its current detail connected
only while both panes are readable. On compact space, detail replaces the list
and supplies a Back action that restores focus.

### Context scopes and menu rows

A compact scope control names the collection that can open beside the current
work. It uses the same 15px system type as the rows it reveals, at medium
weight and neutral label ink. It is context, so it does not borrow the weight
or color of a primary action. The rows carry the destination state instead.

Menu, navigation, and continuous-list rows use 15px system type with a 20px
line height. Default rows use weight 400. The selected or current row uses
weight 600 with the selected wash. On touch and compact screens, scope controls
and category rows retain a 44px target.

## Component catalogue

| Component | Use for | Avoid for |
| --- | --- | --- |
| Route header | route place and page actions | document title or item detail |
| Toolbar | repeated local editing commands | unrelated page navigation |
| Button | immediate operation | navigation destination |
| Icon button | compact familiar control | ambiguous or consequential action |
| Segmented control | 2–5 immediate exclusive choices | long labels or page navigation |
| Field and group | value entry and meaningful field relationship | decorative layout wrapper |
| Checkbox and switch | independent choice or immediate preference | a mutually exclusive choice |
| Select and range | known choice or continuous adjustment | long searchable data set |
| List and row | continuous work and scan order | unrelated dashboard tiles |
| Badge and status | compact metadata and truthful result | critical state without text |
| Callout and empty state | recovery, guidance, empty content | invented progress or a generic card |
| Disclosure, popover, dialog | secondary action, short context, contained workflow | a workflow too complex for the surface |
| Navigation and list-detail | durable route and current detail | an operation or temporary state |
