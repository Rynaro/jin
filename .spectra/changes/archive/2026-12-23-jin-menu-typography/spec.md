---
eidolon: vivi
kind: spec
version: 1
created_at: 2026-12-23
change_id: jin-menu-typography
esl_tier: lite
status: in_progress
maker: vivi
checker: locke
---

# Compact scope and menu typography

## Intent

Align compact contextual scope controls with the list they reveal. A scope
control remains quiet context, while rows remain the primary reading surface.

## Acceptance criteria

### AC-MENU-001

GIVEN the desktop navigation rail is compact
WHEN a contextual scope control such as Settings categories is displayed
THEN it uses the shared 15px row size at medium weight and neutral label ink.

### AC-MENU-002

GIVEN a contextual navigation list is displayed
WHEN a row is default or selected
THEN it retains the shared 15px row typography with 400 default weight and
600 selected weight.

### AC-MENU-003

GIVEN a person uses a coarse pointer or a phone
WHEN the compact scope or Settings category list is shown
THEN each relevant control has a 44px target.

### AC-MENU-004

GIVEN the design-system guide demonstrates menu and list controls
WHEN the guide is viewed at compact or expanded widths
THEN it documents and renders the same scope and row typography without
horizontal overflow.
