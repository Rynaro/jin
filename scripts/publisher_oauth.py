#!/usr/bin/env python3
"""Provision Jin's two publisher-owned Google OAuth secrets safely.

The input is a Google installed Desktop OAuth JSON. The client ID and secret
are validated before either GitHub update starts, then each is provided to the
GitHub CLI on standard input. Values never appear in command arguments or
program output.
"""

import argparse
import json
from pathlib import Path
import subprocess
import sys
from typing import Any


ENVIRONMENT = "publisher-release"
CLIENT_ID_SECRET = "JIN_PUBLISHER_GOOGLE_CLIENT_ID"
CLIENT_SECRET_SECRET = "JIN_PUBLISHER_GOOGLE_CLIENT_SECRET"


def installed_client(document: Any) -> tuple[str, str]:
    """Validate a Google installed-app client and return its two scalar values."""
    if not isinstance(document, dict) or set(document) != {"installed"}:
        raise ValueError("OAuth JSON must contain exactly one installed Desktop client")
    installed = document["installed"]
    if not isinstance(installed, dict):
        raise ValueError("OAuth JSON installed client must be an object")
    client_id = installed.get("client_id")
    client_secret = installed.get("client_secret")
    if not isinstance(client_id, str) or not client_id.endswith(".apps.googleusercontent.com"):
        raise ValueError("OAuth JSON must contain a Google Desktop client_id")
    if not isinstance(client_secret, str) or not client_secret:
        raise ValueError("OAuth JSON must contain a non-empty client_secret")
    if any(not character.isprintable() or character.isspace() for value in (client_id, client_secret) for character in value):
        raise ValueError("OAuth client values must not contain whitespace or control characters")
    if client_secret.startswith(("{", "[")):
        raise ValueError("OAuth client_secret must be a scalar value, not JSON")
    return client_id, client_secret


def read_installed_client(path: Path) -> tuple[str, str]:
    try:
        return installed_client(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError("OAuth JSON could not be read as UTF-8 JSON") from error


def publisher_environment_allows_only_main(repository: str) -> bool:
    """Require the existing release environment to have an exact main policy."""
    try:
        environment = subprocess.run(
            ["gh", "api", f"repos/{repository}/environments/{ENVIRONMENT}"],
            check=True,
            capture_output=True,
            text=True,
        )
        deployment_policy = json.loads(environment.stdout).get("deployment_branch_policy") or {}
        if not isinstance(deployment_policy, dict):
            return False
        if deployment_policy.get("protected_branches") or not deployment_policy.get("custom_branch_policies"):
            return False
        policies = subprocess.run(
            ["gh", "api", f"repos/{repository}/environments/{ENVIRONMENT}/deployment-branch-policies"],
            check=True,
            capture_output=True,
            text=True,
        )
        response = json.loads(policies.stdout)
    except (OSError, subprocess.CalledProcessError, json.JSONDecodeError, AttributeError, TypeError):
        return False
    entries = response.get("branch_policies")
    if response.get("total_count") != 1 or not isinstance(entries, list) or len(entries) != 1:
        return False
    return entries[0].get("name") == "main" and entries[0].get("type") == "branch"


def set_secret(name: str, value: str, repository: str) -> None:
    subprocess.run(
        ["gh", "secret", "set", name, "--repo", repository, "--env", ENVIRONMENT],
        input=value.encode("utf-8"),
        check=True,
        capture_output=True,
    )


def provision(client_id: str, client_secret: str, repository: str) -> None:
    if not publisher_environment_allows_only_main(repository):
        raise ValueError("publisher-release must already allow deployments from only the main branch")
    set_secret(CLIENT_ID_SECRET, client_id, repository)
    try:
        set_secret(CLIENT_SECRET_SECRET, client_secret, repository)
    except subprocess.CalledProcessError as error:
        raise ValueError(
            "the client ID secret was updated but the client secret was not; rerun this command before releasing"
        ) from error


def parser() -> argparse.ArgumentParser:
    arguments = argparse.ArgumentParser(description=__doc__)
    subcommands = arguments.add_subparsers(dest="action", required=True)
    provision_command = subcommands.add_parser("provision")
    provision_command.add_argument("--repo", required=True)
    provision_command.add_argument("--file", type=Path, required=True)
    return arguments


def main() -> None:
    arguments = parser().parse_args()
    client_id, client_secret = read_installed_client(arguments.file)
    provision(client_id, client_secret, arguments.repo)
    print(f"Updated publisher OAuth secrets in the {ENVIRONMENT} environment.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, subprocess.CalledProcessError) as error:
        print(f"publisher OAuth setup failed: {error}", file=sys.stderr)
        raise SystemExit(1)
