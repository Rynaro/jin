# Upgrade Jin’s project-local Eidolons

## Intent

Upgrade the eight configured members to their latest compatible stable releases while preserving host wiring, model choices, MCP configuration and unrelated working-tree changes.

## Scope

Upgrade the project members declared in `eidolons.yaml`, reconcile generated installation files and locks, and migrate stale CLI version stamps from `5.1.0` to the installed release where supported. Verify member integrity, generated methodology, Codex routing and MCP health. Do not modify Jin application code or discard pre-existing worktree changes.

## Acceptance checks

### AC-version-consistency

Given Jin has a configured Eidolons release and eight declared members, when the project upgrade and reconciliation complete, then the lock shall resolve every declared member to the latest compatible stable release, the core version stamps shall agree with the active CLI and a repeat check shall find no eligible member upgrades.

Verify by comparing `eidolons version`, `eidolons.yaml`, `eidolons.lock` and `eidolons upgrade --check --project --json` before and after the upgrade.

### AC-integrity-and-routing

Given Jin declares its installed Eidolons and Codex host wiring, when the upgraded installation is verified, then each member shall pass integrity and structural checks and a representative Codex request shall route to an installed agent or chain.

Verify by running `eidolons verify`, `eidolons verify-release --strict`, `eidolons doctor --deep`, `eidolons harness check` and a representative `eidolons run --host codex --json`. Compare external availability issues to the baseline.

### AC-preservation

Given the existing worktree state and project preferences are recorded, when upgrade-generated changes are reviewed, then unrelated edits, host settings, model choices, MCP membership, enforcement settings and version constraints shall retain their meaning across any required name migration.

Verify by comparing Git status and diff with the baseline, reviewing the manifest, lock and adapter settings, and inspecting `eidolons model show` and MCP health.

## Assumption

“Latest” means the latest stable project member releases permitted by the existing manifest constraints. Moving beyond those constraints requires an explicit manifest migration and should be disclosed separately.
