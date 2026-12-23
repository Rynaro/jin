# Note actions guide parity

The Design System’s Note actions specimen must use the production Notes detail
action-menu anatomy, tokens, and interaction model rather than a generic
disclosure list.

## Acceptance contract

1. The specimen exposes a named `Note actions` trigger and a `role="menu"`
   containing Organize, Connect, and Manage groups. The Connect and Manage
   groups retain the production 0.5px group-boundary rule.
2. It shows the six product actions with their production Lucide glyphs: Tags,
   Attach to event, Connect note, History, Archive, and Delete. Rows are
   neutral `13px/18px/500` with a `34px` desktop minimum; Delete alone uses the
   danger role.
3. The open specimen remains inside the card’s available width and does not
   clip its menu. Coarse pointers retain the product’s larger target rule.
4. Arrow Down/Up from the trigger opens the menu and moves focus to the first/
   last action; Arrow Up/Down/Home/End roves items; Escape closes and restores
   focus to the named trigger. Choosing an action also restores that focus.
