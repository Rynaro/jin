# Safe invitation description formatting

## Intent

Render a small, readable subset of provider invitation HTML while keeping
provider descriptions inert and preserving Jin's calm event-detail language.

## Scope

- Format paragraphs, line breaks, emphasis, and ordered or unordered lists in
  invitation previews and event detail reads.
- Unwrap common inert provider containers and present their text.
- Retain plain-text descriptions unchanged.

## Invariants

- Build fresh DOM nodes from an explicit allowlist. Never insert provider HTML,
  attributes, URLs, styles, or foreign nodes into Jin's DOM.
- Drop unsafe and unsupported element subtrees, including script, media,
  embedded, interactive, and custom elements.
- Bound parsing work and retain the original description for editing and data
  storage.
- Preserve accessible text and compact responsive layout.
