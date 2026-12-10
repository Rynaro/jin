# Image layout in Notes

A writer can resize a managed image and type ordinary note text beside it. Layout belongs to each occurrence in the Markdown note, so the same image can appear at different sizes.

## Editing

Offer proportional sizes and three placements in the Notes editor. An image on its own line keeps the next paragraph below it. An image on the left or right lets subsequent prose flow next to it and continue beneath it. A writer who inserts an image into an empty note can reach these controls and continue typing. Use named keyboard-operable controls and the editor's normal undo history.

## Persistence and rendering

Save the presentation in the note body. Preserve the asset URL, alt text, and any authored title. Existing notes retain their appearance until edited. Apply the same layout in Edit and Read and retain the available writing width on small screens. Image loading continues to use Jin's managed-asset verification.

## Acceptance

The checks in `change.json` cover proportional sizing, persistence, wrapping while typing and reading, keyboard access in an image-only note, occurrence-local edits, and compact layout.
