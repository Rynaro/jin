# Text-first links and rich previews

## [DECISION] Interaction model

Newly pasted HTTP(S) URLs remain ordinary visible inline links in Edit and Read, including when pasted into an empty paragraph. A writer explicitly promotes one occurrence through its contextual action. Promotion preserves the original URL, label, surrounding prose, and one-step undo through the existing terminal `jin-card` Markdown marker.

## [DECISION] Presentation

Link cards use a compact Jin surface with a quiet neutral background, semantic separator, restrained radius, readable title and domain, and an optional small thumbnail. The Options control is an anchored overlay and never participates in the card's width calculation. At narrow widths the card becomes a single-column row or hides the thumbnail before truncating the title or controls. Read-only cards expose viewing actions. Edit mode also exposes source and inline/card conversion actions. Labels and focus behavior remain localized and accessible.

## [DECISION] Preview and Maps resolution

Preview metadata is fetched only after an explicit preview action. A bounded native resolver accepts public HTTP(S) destinations, follows a small redirect limit, rejects credentials and private/link-local destinations, limits response bytes and time, extracts canonical URL, title, and Open Graph or Twitter image, and falls back to title/domain text when metadata is unavailable. Sanitized metadata and a bounded thumbnail may be cached by original URL. Markdown stores preview intent and retains the original destination.

`maps.app.goo.gl` links are resolved through the same bounded path and passed to the existing validated Google Maps embed resolver. The original share URL stays available for Open and Edit. Maps load only after an explicit action and retain the existing sandboxed frame and failure fallback.

## [ACTION] Verification

Verify ordinary, duplicate, titled, unsafe, code, and mailto links; empty-line and prose paste; promotion, demotion, and undo; Read/Edit/History persistence; thumbnail fallback and cache reuse; direct Maps and `maps.app.goo.gl`; keyboard, pointer, EN/pt-BR, forced-colors, reduced-transparency, narrow 320/390px, and desktop layouts. Native resolution and the deterministic GUI bridge require separate checks.

## Provenance

- Source: user screenshots and follow-up request
- Design source: `docs/visual-language/README.md`
- Planning source: RAMZA implementation contract in the active Codex session
- Scope: Notes frontend, native preview resolver, bridge DTO, tests, and focused visual QA
- Status: proposed implementation record
