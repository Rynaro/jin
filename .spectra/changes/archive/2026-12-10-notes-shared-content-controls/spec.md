# Shared Notes content controls

Writers should be able to work with a link or an embedded source where it appears in a note. Use the accepted image toolbar as the reusable Notes GUI component for a disclosure, grouped choices and secondary actions. Each content type supplies its labels and behavior. Its editor adapter owns source positions, Markdown transactions and focus. The reading renderer owns its display.

Within ordinary text, keep link controls compact and accessible by pointer and keyboard. Let a writer open the destination using Jin’s existing confirmation or edit that link. Use the existing inline and card Markdown conventions for presentation changes where the label and destination can be preserved. A selection or an edit should only affect that occurrence.

Standalone supported embeds expose contextual source and layout actions in Edit. Save optional layout in the occurrence’s Markdown. Keep legacy source forms valid. Use the same provider checks for media previews in Edit, Read and History. Loading a remote image or frame requires an explicit user action. Read and History expose viewing actions only.

Preserve managed image interactions, ordinary selection and typing, one-step undo, localized accessible names, responsive layout, code formatting and authored titles. Internal graph references keep their separate stable record resolution. Acceptance is recorded in change.json.
