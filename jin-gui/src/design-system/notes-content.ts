/** Notes Content v1 is a renderer contract, never stored document metadata. */
export const NOTES_CONTENT_VERSION = '1' as const;
export const NOTES_CONTENT_ROOT_CLASS = 'jin-notes-content' as const;
export const NOTES_DOCUMENT_TITLE_CLASS = 'jin-notes-document-title' as const;
export const notesContentModes = ['edit', 'read', 'history'] as const;
export type NotesContentMode = typeof notesContentModes[number];

export const NOTES_CONTENT_SYNTAX = [
  ['Paragraphs, soft breaks, and hard breaks', 'Supported'],
  ['Headings 1–6', 'Supported'],
  ['Emphasis, strong, strike, and inline code', 'Supported'],
  ['Ordered, unordered, nested, and task lists', 'Supported'],
  ['Quotes, rules, and fenced code', 'Supported'],
  ['Links, safe autolinks, and tables', 'Supported'],
  ['Managed images and approved media', 'App-owned and consent-gated'],
  ['Raw HTML, CSS, scripts, forms, and SVG', 'Shown as literal text and never interpreted'],
  ['Math, Mermaid, footnotes, and wiki links', 'Rendered literally'],
] as const;

/**
 * Concise production specimen for the public guide.
 *
 * NOTES_CONTENT_REGRESSION_SPECIMEN is deliberately broader and keeps every
 * v1 syntax promise covered by a renderer test.
 */
export const NOTES_CONTENT_SPECIMEN = `# Sunrise at the bridge

The path to the hilltop begins in **cool light**, with *wet grass* at the edge
of the river and \`field-journal.md\` in hand.

> Stop long enough to hear the water under the bridge.

## Before the climb

- [x] Pack a pencil
- [ ] Mark the turn by the cedar
- Keep to the eastern trail
  - Watch the fog lift

### Field reference

| Place | Time |
| --- | ---: |
| Stone bridge | 06:30 |
| Hilltop | 07:00 |

\`\`\`ts
const nextStep = 'listen';
\`\`\`

---

[Open the sunrise route](https://example.org/sunrise-route)`;

/** Deterministic test fixture. Keep this aligned with every v1 syntax row. */
export const NOTES_CONTENT_REGRESSION_SPECIMEN = `# Sunrise at the bridge

A soft break stays here
and a hard break ends here.\u0020\u0020
The path is **clear**, *quiet*, ~~not crowded~~, and \`field-journal.md\`.

> Stop long enough to hear the water under the bridge.

## Before the climb

1. Cross the stone bridge
2. Follow the eastern trail
   1. Pause at the cedar

- [x] Pack a pencil
- [ ] Mark the turn
- Keep to the eastern trail
  - Watch the fog lift

### Field reference

| Place | Time |
| --- | ---: |
| Stone bridge | 06:30 |
| Hilltop | 07:00 |

#### Weather

##### Wind

###### Index

\`\`\`ts
const nextStep = 'listen';
\`\`\`

---

https://example.org/sunrise-route

![Managed map](jin-asset://sha256/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)
![External sunrise](https://example.org/sunrise.png)

<div>literal raw HTML</div>
$E=mc^2$
\`\`\`mermaid
flowchart LR
  Dawn --> Hilltop
\`\`\`
[^1]
[[sunrise note]]`;

export function applyNotesContentContract(element: HTMLElement, mode: NotesContentMode): void {
  element.classList.add(NOTES_CONTENT_ROOT_CLASS);
  element.dataset.jinNotesContentVersion = NOTES_CONTENT_VERSION;
  element.dataset.jinNotesContentMode = mode;
}
