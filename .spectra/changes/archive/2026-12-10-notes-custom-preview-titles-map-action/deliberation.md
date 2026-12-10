# Deliberation

[DECISION] The user wants recognizable place names in Notes cards, exemplified by “Parque Ibirapuera”, while retaining the existing destination and three-dot interaction.

[DECISION] Title editing belongs to the existing content-controls surface. This keeps the card compact and provides one consistent path for Edit and read-only presentation.

[DECISION] Persistence is occurrence-level. A title for one map must not rename another link that happens to share a host or destination.

[DECISION] Map loading keeps the accepted explicit-load model. The visual change applies to the action's icon, label treatment, focus state, and reload state across both direct and shortened Maps paths.

[ACTION] Vivi implements title serialization, title editing, and map action presentation. VIGIL checks the focused UI and state transitions.

[GAP] The exact portable Markdown title syntax is an implementation detail to be selected by Vivi within the existing parser and undo contracts.

## Provenance

- Source: user request, attached screenshot, current change manifest, prior archived Notes preview decision.
- Scope: frontend Notes presentation and persistence only.
- Native policy: carried forward from the prior archived Maps frame change.
