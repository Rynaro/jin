# Shared checkboxes and calendar-invitation wording

Jin uses one native checkbox recipe for ordinary boolean form choices, while
keeping switches, task completion, rich-text checklist markers, and menu check
states in their existing semantic controls. The Notifications preference calls
these **calendar invitations**, because calendar invitations are not limited to
meetings.

## Scope

- Reuse the shared checkbox structure in static and generated form controls.
- Preserve native input behavior, labels, actions, data targets, checked,
  disabled, and indeterminate state.
- Share the visual checkbox base with the task-completion checkbox variant
  without changing its role-button semantics.
- Keep role=switch, role=menuitemcheckbox, and Notes rich-text task markers
  separate from native form-checkbox conversion, while giving the Notes
  read-only input and editor widget the shared indicator class.
