#!/usr/bin/env bash
set -euo pipefail

# Rebuild Jin's Eidolons integration from the tracked manifest, then restore
# project-owned host additions that the released adapters do not model.
cd "$(dirname "$0")/.."

required_cli_version="$(awk -F'"' '/^eidolons_cli_version:/{print $2; exit}' eidolons.lock)"
resolved_cli_version="$(eidolons --version --quiet | awk 'NR == 1 {print $2}')"
if [[ -z "$required_cli_version" || "$resolved_cli_version" != "$required_cli_version" ]]; then
  printf 'Jin requires eidolons %s, but PATH resolves %s. Upgrade the controller before syncing.\n' \
    "$required_cli_version" "${resolved_cli_version:-missing}" >&2
  exit 1
fi
python3 -c 'import tomllib' >/dev/null 2>&1 || {
  printf 'Jin requires Python 3.11+ with tomllib to preserve project MCP configuration.\n' >&2
  exit 1
}

eidolons sync --yes --non-interactive
if [[ -s eidolons.mcp.lock ]]; then
  eidolons mcp sync --repair-wiring
fi
eidolons mcp sync
eidolons mcp sync --repair-wiring

python3 - <<'PY'
import json
from pathlib import Path
import re
import tomllib

playwright = {
    "command": "npx",
    "args": ["-y", "@playwright/mcp@0.0.79", "--config", ".agents/playwright/mcp.config.json"],
}

mcp_path = Path(".mcp.json")
mcp = json.loads(mcp_path.read_text()) if mcp_path.exists() else {"mcpServers": {}}
if "playwright" not in mcp.setdefault("mcpServers", {}):
    mcp["mcpServers"]["playwright"] = playwright
    mcp_path.write_text(json.dumps(mcp, indent=2) + "\n")

config_path = Path(".codex/config.toml")
config = config_path.read_text() if config_path.exists() else ""
parsed_config = tomllib.loads(config) if config else {}
if "playwright" not in parsed_config.get("mcp_servers", {}):
    if config and not config.endswith("\n"):
        config += "\n"
    config += (
        "\n# Project-owned browser automation. Keep this outside the Eidolons-managed block.\n"
        "[mcp_servers.playwright]\n"
        'command = "npx"\n'
        "args = " + json.dumps(playwright["args"]) + "\n"
    )
    config_path.write_text(config)

def preserve_mcp_tools(path: Path, base_tools: list[str]) -> None:
    source = path.read_text()
    match = re.search(r"^tools: \[(.*)\]$", source, flags=re.MULTILINE)
    existing = [] if match is None else [item.strip() for item in match.group(1).split(",")]
    tools = base_tools + [item for item in existing if item not in base_tools]
    replacement = "tools: [" + ", ".join(tools) + "]"
    if match is None:
        source = source.replace("generated_by: eidolons", replacement + "\ngenerated_by: eidolons", 1)
    else:
        source = source[:match.start()] + replacement + source[match.end():]
    path.write_text(source)

for names, tools in [(("ignis", "forge"), ["Read"]), (("orran", "idg"), ["Read", "Edit", "Write"])]:
    paths = [Path(f".claude/agents/{name}.md") for name in names]
    if not any(path.is_file() for path in paths):
        raise FileNotFoundError(f"Missing managed adapter for {names[0]}")
    for path in paths:
        if path.is_file():
            if path.is_symlink() or "generated_by: eidolons" not in path.read_text().splitlines():
                raise ValueError(f"Unmanaged adapter {path}")
            preserve_mcp_tools(path, tools)
PY
