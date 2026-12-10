# Deliberation

## [DECISION] Scope

The implementation combines the screenshot defects and the requested behavior because text-first paste, card promotion, Options geometry, and Maps expansion share the same link occurrence and preview contract.

## [DECISION] Safety and portability

The note stores the original URL plus presentation intent. Network metadata is requested only after user action through a bounded native resolver. This keeps ordinary paste offline, protects the editor from unbounded page responses, and lets a missing cache fall back to a readable card.

## [DISPUTED] Image source

The user asked for the missing link image. A real page thumbnail requires metadata resolution and cache behavior. A favicon-only treatment would be smaller but would not meet that request, so the contract retains an optional Open Graph/Twitter image with a text fallback.

## [GAP]

The supplied short Maps URL was not opened during planning. Its resolved place, provider response, and final thumbnail availability must be covered by a local deterministic fixture and a separately authorized native check.

## Provenance

- Author: IDG
- Source artifacts: user screenshots, ATLAS scout report, RAMZA contract
- Date: 2026-12-10
- Revision gate: one structured synthesis pass
