# Collapsed sidebar rail

## Decision

Keep the desktop and medium-width collapsed navigation as a deliberate icon rail.
It must fit its width without clipping labels or moving utility controls offscreen,
while the expanded sidebar and compact drawer retain their existing labels.

## Acceptance checks

- Given a manually collapsed desktop sidebar or the automatic medium rail, Jin
  SHALL render only centered navigation icons and in-bounds unread or review
  badges without horizontal overflow.
- Given a compact rail, Jin SHALL preserve each control's existing accessible
  name and tooltip while keeping pointer targets at the rail's intended size.
- Given a short desktop window, Jin SHALL keep the footer utilities reachable
  without visible text spilling outside the rail.
- Given an expanded sidebar or mobile drawer, Jin SHALL retain visible labels
  and existing navigation behavior.

## Verification

- Sidebar controller and compact-rail stylesheet regression tests.
- Browser visual checks at collapsed desktop, medium, and compact drawer widths.
