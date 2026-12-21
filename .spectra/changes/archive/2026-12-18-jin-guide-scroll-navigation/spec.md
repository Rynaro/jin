# Design-system guide scrolling

## Scope

Restore document-level scrolling for the standalone design-system guide without
changing Jin application-shell scrolling. Keep section navigation, search, and
keyboard access usable on compact and short viewports.

## Acceptance

1. Given the standalone guide is taller than its viewport, when a person uses
   wheel, touch, or keyboard scrolling, then the document scroll position
   changes and the final governance content is reachable.
2. Given a person follows a section link or the compact Jump to control, when
   its destination is selected, then the section is visible below the sticky
   navigation and the document has no horizontal overflow.
3. Given a compact or enlarged-text guide, when searching and navigating
   sections, then focus and the search result behavior remain usable.
4. Given manual guide scrolling, when the visible section changes, then the
   compact Jump control and desktop navigation identify that section without
   rewriting the URL. Enlarged text uses the compact control before desktop
   navigation becomes crowded.
