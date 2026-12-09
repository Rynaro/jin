# Routing Artifact Schema

The routing artifact is emitted at Dispatch Protocol Step 5. This is the output
format the orchestrator produces after routing a prompt through the Eidolons
pipeline.

## Schema

```yaml
routing_mode: project | preview      # Project dispatch or full-catalogue simulation
routing_hosts: [<host>, ...]           # Hosts that can discover the entire route
selected: [<eidolon>, ...]            # Ordered dispatch or simulated selection
tier: standard | trance              # Execution tier
chain:                               # For multi-step chains
  - eidolon: <name>
    role: <role>
    hand_off_artifact_path: <path>
    edge_origin: <origin>
model_tier_per_step: [light | standard | deep, ...]  # Model tier per chain step
confidence: 0..1                     # Routing confidence score
assumptions: [...]                   # Assumptions made during routing
clarification_request: <string?>     # If underspecified, questions to ask
refusal_rerouting: <bool>            # True if rerouted due to refusal
```

## Field Details

| Field | Required | Description |
|-------|----------|-------------|
| `routing_mode` | CLI | `project` for installed-agent routing, `preview` for simulation |
| `routing_hosts` | CLI | Hosts with every selected agent available. Empty for preview or clarification |
| `selected` | Yes | Ordered Eidolon names for the route |
| `tier` | Yes | `standard` (default) or `trance` (gated escalation) |
| `chain` | When multi-step | Ordered steps for chain execution |
| `model_tier_per_step` | When chain | Model capability tier per step |
| `confidence` | Yes | 0–1 score from verb matching |
| `assumptions` | No | List of assumptions the routing relied on |
| `clarification_request` | When underspecified | 1–3 clarifying questions |
| `refusal_rerouting` | No | True if top Eidolon refused and rerouted |
| `route_contract` | CLI | Requested, forbidden and authorized operations, scoped write constraints, enforcement mode and capability receipt reference |
| `unavailable_eidolons` | When required agents are unavailable | Members whose absence prevents dispatch on the requested host or in the project |

The host must enforce the contract. A selected member, receipt or model tier
cannot authorize a write. A read-only audit can request a suggested patch in
the response while keeping file edits forbidden. The hook carries `write_constraints`
such as “only edit src/Retry.py” and “keep the public API unchanged” into the
delegation. `operation_preconditions` records explicit approval conditions with
the withheld operation and the original condition. The kernel uses English
phrases and clause boundaries, so ambiguous
prompts still need host judgment. `--json` retains the full decision.

Project routes require agreement between the project's manifest, lock, installed
package and host discovery adapter. Every step in a chain must be available on
the same host. A known host is supplied by `--host` or by the prompt hook.
`eidolons run --preview` ranks the full catalogue for inspection and evaluation.
Preview artifacts have an empty `routing_hosts` array and are ineligible for
delegation or execution telemetry.

## Examples

### Single Eidolon dispatch

```yaml
selected: [Vivi]
tier: standard
confidence: 0.9
assumptions: ["prompt contains 'implement'"]
refusal_rerouting: false
```

### Chain dispatch

```yaml
selected: [ATLAS, RAMZA, Vivi]
tier: standard
chain:
  - eidolon: ATLAS
    role: scout
    edge_origin: roster
  - eidolon: RAMZA
    role: planner
    edge_origin: roster
  - eidolon: Vivi
    role: coder
    edge_origin: roster
model_tier_per_step: [light, standard, standard]
confidence: 0.75
assumptions: ["prompt spans scout+plan+implement phases"]
refusal_rerouting: false
```

### Clarification request

```yaml
selected: []
tier: standard
confidence: 0.3
clarification_request: "What specific outcome do you need? Is this a code change, documentation update, or investigation?"
```
