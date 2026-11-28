"""Regression tests for the release version and Tauri compatibility gate."""

import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("check-release-version.py")
SPEC = importlib.util.spec_from_file_location("check_release_version", SCRIPT)
release_version = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(release_version)


class ReleaseVersionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / "jin-gui/src-tauri").mkdir(parents=True)
        for manifest in ("jin/Cargo.toml", "jin-core/Cargo.toml", "jin-gui/src-tauri/Cargo.toml"):
            path = self.root / manifest
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('[package]\nversion = "1.2.3"\n', encoding="utf-8")
        (self.root / "Cargo.lock").write_text(
            '''version = 4
[[package]]
name = "jin"
version = "1.2.3"
[[package]]
name = "jin-core"
version = "1.2.3"
[[package]]
name = "jin-gui"
version = "1.2.3"
[[package]]
name = "tauri"
version = "2.12.5"
[[package]]
name = "tauri-plugin-dialog"
version = "2.8.4"
''',
            encoding="utf-8",
        )
        (self.root / "jin-gui/package.json").write_text('{"version":"1.2.3"}', encoding="utf-8")
        (self.root / "jin-gui/package-lock.json").write_text(
            json.dumps({"version": "1.2.3", "packages": {"": {"version": "1.2.3"}, "node_modules/@tauri-apps/api": {"version": "2.12.6"}, "node_modules/@tauri-apps/plugin-dialog": {"version": "2.8.9"}}}),
            encoding="utf-8",
        )
        (self.root / "jin-gui/src-tauri/tauri.conf.json").write_text('{"version":"1.2.3"}', encoding="utf-8")

    def test_allows_patch_differences_within_tauri_major_minor(self):
        self.assertEqual(release_version.validate(self.root, "v1.2.3"), "1.2.3")

    def test_rejects_tauri_major_minor_mismatch(self):
        package_lock = self.root / "jin-gui/package-lock.json"
        value = json.loads(package_lock.read_text())
        value["packages"]["node_modules/@tauri-apps/api"]["version"] = "2.13.0"
        package_lock.write_text(json.dumps(value), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Tauri major/minor compatibility mismatch"):
            release_version.validate(self.root)

    def test_rejects_missing_tauri_plugin_package(self):
        package_lock = self.root / "jin-gui/package-lock.json"
        value = json.loads(package_lock.read_text())
        del value["packages"]["node_modules/@tauri-apps/plugin-dialog"]
        package_lock.write_text(json.dumps(value), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "tauri-plugin-dialog"):
            release_version.validate(self.root)


if __name__ == "__main__":
    unittest.main()
