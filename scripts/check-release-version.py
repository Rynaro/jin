#!/usr/bin/env python3
"""Fail if first-party package, bundle and lockfile versions diverge."""

import argparse
import json
from pathlib import Path
import tomllib


ROOT = Path(__file__).resolve().parents[1]


def package_version(lock: dict, name: str) -> str:
    """Return one package version from Cargo.lock with an actionable failure."""
    matches = [package["version"] for package in lock["package"] if package["name"] == name]
    if len(matches) != 1:
        raise ValueError(f"Cargo.lock must contain exactly one {name!r} package")
    return matches[0]


def major_minor(version: str) -> tuple[str, str]:
    """Compare the Tauri compatibility boundary while allowing patch updates."""
    parts = version.split(".")
    if len(parts) < 2 or not all(part.isdigit() for part in parts[:2]):
        raise ValueError(f"invalid semantic version {version!r}")
    return parts[0], parts[1]


def validate(root: Path, tag: str | None = None) -> str:
    cargo = {
        name: tomllib.loads((root / path).read_text())["package"]["version"]
        for name, path in {
            "jin": "jin/Cargo.toml",
            "jin-core": "jin-core/Cargo.toml",
            "jin-gui": "jin-gui/src-tauri/Cargo.toml",
        }.items()
    }
    lock = tomllib.loads((root / "Cargo.lock").read_text())
    versions = {**cargo}
    versions.update(
        {f"Cargo.lock:{name}": package_version(lock, name) for name in cargo}
    )
    package = json.loads((root / "jin-gui/package.json").read_text())
    npm_lock = json.loads((root / "jin-gui/package-lock.json").read_text())
    tauri = json.loads((root / "jin-gui/src-tauri/tauri.conf.json").read_text())
    versions.update({
        "package.json": package["version"],
        "package-lock.json": npm_lock["version"],
        "package-lock.json:root": npm_lock["packages"][""]["version"],
        "tauri.conf.json": tauri["version"],
    })
    expected = cargo["jin"]
    if tag and tag != f"v{expected}":
        raise ValueError(f"tag {tag!r} does not match v{expected}")
    mismatch = {name: value for name, value in versions.items() if value != expected}
    if mismatch:
        raise ValueError(f"version mismatch (expected {expected}): {mismatch}")

    tauri_pairs = {
        "tauri": "node_modules/@tauri-apps/api",
        "tauri-plugin-dialog": "node_modules/@tauri-apps/plugin-dialog",
    }
    compatibility_mismatch = {}
    npm_packages = npm_lock.get("packages", {})
    for rust_package, npm_path in tauri_pairs.items():
        rust_version = package_version(lock, rust_package)
        npm_version = npm_packages.get(npm_path, {}).get("version")
        if not isinstance(npm_version, str) or major_minor(rust_version) != major_minor(npm_version):
            compatibility_mismatch[f"Cargo.lock:{rust_package}"] = {
                "rust": rust_version,
                "npm": npm_version,
            }
    if compatibility_mismatch:
        raise ValueError(
            "Tauri major/minor compatibility mismatch: "
            f"{compatibility_mismatch}. Run cargo update for the affected Rust package."
        )
    return expected


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tag", help="Release tag, for example v1.0.0")
    parser.add_argument("--version-only", action="store_true", help="Print only the validated version")
    args = parser.parse_args()
    try:
        expected = validate(ROOT, args.tag)
    except ValueError as error:
        raise SystemExit(error) from error
    print(expected if args.version_only else f"First-party versions agree: {expected}")


if __name__ == "__main__":
    main()
