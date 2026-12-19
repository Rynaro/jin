# Notes writing toolbar

## Intent

Give Notes a quiet, dependable writing surface in both expanded and collapsed
navigation states. Writing controls, document actions, and navigation must not
compete for the same narrow header row.

## Contract

- The toolbar presents the frequent writing controls first, keeps secondary
  formatting in a labelled More disclosure, and does not create an accidental
  wrapped command row.
- The Read control remains direct. In reading mode edit-only controls are not
  focusable or actionable, and Edit returns directly to the same note.
- The labelled Note actions menu contains Tags, event attachment, note linking,
  history, archive or restore, and a visually distinct delete action. Every
  existing command and callback remains reachable once.
- Toolbar arrow keys rove across top-level controls. Down opens More, and Escape
  restores focus to the relevant disclosure. Pointer formatting preserves the
  editor selection before applying a command.
- At compact widths and enlarged text the title, navigation context, formatting,
  and note actions retain deliberate rows with no clipped or orphaned controls.
