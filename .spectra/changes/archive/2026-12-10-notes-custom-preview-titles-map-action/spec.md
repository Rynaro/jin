# Custom preview titles and map actions

## Scope

Notes link cards and Google Maps embeds gain an occurrence-level custom title. The title is edited through the existing three-dot menu in Edit and remains visible in Edit, Read, and History. The authored destination URL remains intact.

## Decisions

[DECISION] A custom title such as “Parque Ibirapuera” is stored with the individual link occurrence and survives preview metadata resolution, cache reuse, map loading, reload, and read-only rendering.

[DECISION] The existing three-dot menu owns title editing so the interaction stays discoverable beside the card metadata.

[DECISION] Escape cancels a title edit. Keyboard submission commits the title and supports the editor's existing undo behavior.

[DECISION] HTTP(S) links remain text-first until the existing explicit card action promotes them.

[DECISION] “Carregar mapa” and its reload state use a restrained map affordance, Jin semantic tokens, visible focus, and localized accessible names across Edit, Read, and History.

## Acceptance

- A user can rename one map or link card without changing unrelated occurrences.
- A custom title remains after metadata resolution, cached preview reuse, map load, map reload, reopening the note, and entering Read or History.
- The original URL and existing card actions remain available.
- Escape leaves the authored title unchanged. Keyboard commit changes it and one undo restores the prior source.
- A pasted HTTP(S) link remains inline until explicit promotion.
- The map load and reload controls have clear localized names, keyboard focus, pointer interaction, and responsive placement.

## Verification

[ACTION] Vivi owns the Notes implementation and focused behavior tests.

[ACTION] VIGIL independently checks title persistence, duplicate occurrences, keyboard cancellation/commit, Read and History rendering, and the map control's responsive visual states.

[GAP] Native map navigation is already covered by the prior archived change. This change adds no native navigation policy.

## Provenance

- User request and attached Notes screenshot dated 2026-12-10.
- Existing archived Notes landscape preview and native Maps change.
- Current change manifest and Vivi/VIGIL ownership handoff.
