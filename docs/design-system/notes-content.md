# Notes Content

Notes Content is the versioned renderer system for a person’s authored Markdown.
It is distinct from navigation, editor commands, metadata, and application
chrome. Those surfaces use the system UI face. The note title and Markdown use
the prose contract.

## Version 1

Every authored content root carries `data-jin-notes-content-version="1"` and a
mode of `edit`, `read`, or `history`. The version describes rendering semantics,
not stored note data. A note remains portable Markdown and never receives a
visual-version migration.

Version 1 establishes one rhythm for 18px prose, a 66ch measure, headings from
H1 through H6, quotes, mixed task and ordinary lists, links, tables, code, and
media. Source markers remain visible in Edit where they serve writing. They do
not alter the authored scale. The reference guide shows Read at the default Serif
and Comfortable preferences. Edit and History retain the selected typeface. History
uses its dialog’s available width, so it does not promise the document pane’s measure.

### Detail refinements

Lists use a clear indigo marker in Read, History, and inactive live preview.
When a list line is being edited, its Markdown marker stays selectable and gains
only a quiet leading cue; it never becomes hidden source. Tables share one
scrollable, rounded perimeter, a restrained indigo header wash, balanced cell
insets, and row hairlines across Edit, Read, History, and the guide specimen.
The editor’s statistics disclosure is compact UI chrome rather than prose: its
count, localized unit, and disclosure cue stay on one line and may move as a
whole on narrow surfaces.

## Markdown boundary

`lib/notes/markdown.ts` remains the only Markdown parser and sanitizer entry
point. Raw HTML, user CSS, scripts, forms, and SVG are shown as literal text
and are never interpreted. Math, Mermaid, footnotes, wiki links, and plugin
directives render literally without enhancement. Existing safe links, managed
images, approved link cards, and approved embeds keep their established
app-owned, consent-gated product behavior.

## Compatibility and change

Changes that affect hierarchy, supported syntax, or the readable rendering of
existing documents require a new contract version, an explicit compatibility
review, the canonical specimen, focused mode-parity tests, and owner-approved
visual evidence. Keep authored rules in `notes-content.css`. Workspace geometry
and controls remain in their owning feature stylesheet.
