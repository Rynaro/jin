---
{
  "spec": "engram/1.0",
  "name": "jin-calendar-projection-interaction",
  "id": "egr_0f2a9102",
  "version": 2,
  "intent": {
    "does": "Keep calendar projection, temporal semantics, and interaction behavior consistent across Jin core and GUI.",
    "use_when": "Changing calendar rendering, projection deltas, selection, dragging, or event interaction.",
    "not_when": "Account enrollment or first-run storage selection."
  },
  "compatibility": {
    "os": [
      "linux",
      "macos"
    ]
  },
  "capabilities": {
    "requires": [],
    "produces": [
      {
        "kind": "artifact",
        "id": "artifact.jin-verification-report",
        "version": "1.0.0"
      }
    ]
  },
  "risk": {
    "filesystem": "write-project",
    "subprocess": {
      "mode": "declared-tools",
      "tools": [
        "cargo",
        "pnpm"
      ]
    },
    "network": {
      "mode": "none",
      "destinations": []
    },
    "secrets": "none"
  },
  "routing": {
    "positive": [
      "calendar projection delta",
      "calendar interaction rendering",
      "event drag selection"
    ],
    "negative": [
      "account enrollment"
    ],
    "body_digest": "a67871a61f772c4043756a563859222bf5888d4787a8130042fa438ae1089294"
  },
  "origin": {
    "channel": "authored",
    "verification_status": "pending",
    "content_hashes": {
      "body_sha256": "a67871a61f772c4043756a563859222bf5888d4787a8130042fa438ae1089294"
    }
  },
  "assets": {},
  "extensions": {}
}
---
## Procedure
1. Read `jin-core/tests/s2_calendar_projection_and_delta.rs` and the relevant pure modules under `jin-gui/src/lib/calendar/`.
2. Identify whether the change belongs in projection/transform, interaction state, or rendering. Keep controllers thin; preserve the existing typed projection boundary rather than embedding domain rules into DOM handlers.
3. Preserve all-day versus timed values, timezone identity, recurring occurrence identity, and exact delta application. Reuse existing temporal helpers and explicit DST policy.
4. Exercise selection, drag/resize cancellation, visibility, and overflow behavior where affected. Keep transform tests independent of browser side effects.
5. Run `cargo test -p jin-core --test s2_calendar_projection_and_delta`; select existing calendar GUI tests relevant to the changed module; run `pnpm --dir jin-gui build` for TypeScript and production bundle checks. For stylesheet changes run `pnpm --dir jin-gui lint:css`.
6. Report the projection invariants verified, the interaction cases exercised, and the limits of browser fixtures versus native rendering.
7. Classify Google records with `eventType: workingLocation` as contextual calendar records. Keep them distinct in calendar projections while excluding them from Today focus, counts, and schedule lanes. An ordinary event titled `Home` remains eligible.
8. Store event-level visibility and account/calendar-scoped source visibility separately. Rebuild the projection after hide or restore, preserve filter identities, and focus the next valid reveal or filter control after the acted row disappears.
9. Exercise long localized titles and calendar/account labels in narrow sidebars. Let title and source text wrap naturally, align filter marks to the first content line, and keep hidden-event restore below full-width copy as a compact keyboard-reachable action.

## Pitfalls
- Do not collapse all-day dates into UTC instants or treat a screenshot as proof of core projection correctness.

## Examples
+ "Change month overflow without breaking selected occurrence identity" → this engram
- "Account enrollment or first-run storage selection." → NOT this engram

## Provenance
- Authored for current Jin contracts on 2026-10-12; pending independent operator review.
