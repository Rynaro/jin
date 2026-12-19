# Invitation metadata polish

## Intent

Refine the metadata block in calendar-invitation notifications so organizer,
calendar, comparison clocks, and meeting locations are easier to scan while
remaining part of Jin's quiet, warm detail surface.

## Scope

- Keep invitation metadata as a semantic definition list with its existing
  localization, comparison-time, and accessible full-range contracts.
- Introduce restrained source and time glyphs, clearer label/value hierarchy,
  tabular time values, and responsive grouping in the invitation view only.
- Present safe meeting URLs as a concise, recognizable destination while
  retaining the exact address for assistive technology and Jin's existing
  confirmation path.

## Invariants

- No action, external-link, timezone, or event data behavior changes.
- Task reminder metadata and surrounding notification actions stay unchanged.
- The compact layout reflows without horizontal overflow and preserves focus.
