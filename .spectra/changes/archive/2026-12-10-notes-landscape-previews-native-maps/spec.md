# Notes landscape previews and native Maps frames

## Context

The Notes link-card surface renders fetched page art as a small square identity image. Its Options control is presented as a persistent pill/circle, and Google Maps frames are rejected by the desktop main-navigation policy because Wry evaluates child-frame navigation through the same callback. The accepted frontend work also preserves text-first pasted links and explicit promotion to a card.

## Decisions

[DECISION] Render a resolved page preview as a wide 16:7 image above the title and domain. The card may use the Notes writing measure up to 38rem so the preview remains readable.

[DECISION] Replace the persistent Options pill with one keyboard-focusable localized ellipsis control. In Edit, the menu contains source editing, open, and inline actions. Keyboard activation leaves the authored source unchanged until an action is chosen.

[DECISION] Keep HTTP(S) links text-first until explicit promotion. Card metadata preserves the authored label and URL.

[DECISION] Create one eager, sandboxed Maps frame after the explicit Load map action. Read and History expose the linked card plus preview or reload actions while retaining read-only semantics. A visible Reload map action replaces the frame, and the existing Open in browser action remains available.

[DECISION] On macOS, permit only validated non-main-frame HTTPS Google Maps embed navigation and forward all other navigation decisions to Wry's existing delegate. Main-frame Jin navigation and target=_blank handling retain the existing guarded policy.

## Acceptance

- Page art spans the card above readable metadata at narrow and desktop widths.
- In Edit, the localized ellipsis is keyboard reachable, exposes source, open, and inline actions, and does not rewrite source during menu activation.
- In Read and History, the linked card exposes preview or reload actions without mutation controls.
- Pasted links remain inline until promotion.
- Explicit Maps loading creates one replaceable provider frame and keeps Retry/Reload plus the original external URL.
- A real macOS WebKit run shows provider content inside the child frame, leaves the top-level Jin origin local, and keeps benign main-frame remote navigation and popups guarded.

## Provenance

- Sources: change.json, Vivi frontend handoff, ATLAS native navigation diagnosis, VIGIL acceptance gates, prior archived Notes link-preview specification.
- [GAP] Native provider rendering evidence is produced by the independent VIGIL check and is not asserted by this document.
