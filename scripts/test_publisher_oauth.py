"""Offline safety tests for publisher OAuth environment provisioning."""

import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).with_name("publisher_oauth.py")
SPEC = importlib.util.spec_from_file_location("publisher_oauth", SCRIPT)
oauth = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(oauth)


def fixture(secret="synthetic-secret"):
    return {"installed": {"client_id": "ci.apps.googleusercontent.com", "client_secret": secret}}


class PublisherOAuthTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "desktop.json"

    def test_accepts_installed_client_and_discards_unneeded_metadata(self):
        document = fixture()
        document["installed"]["redirect_uris"] = ["http://localhost"]
        self.path.write_text(json.dumps(document), encoding="utf-8")
        self.assertEqual(oauth.read_installed_client(self.path), ("ci.apps.googleusercontent.com", "synthetic-secret"))

    def test_rejects_web_mixed_invalid_and_whitespace_credentials(self):
        invalid = [
            {"web": fixture()["installed"]},
            {"installed": fixture()["installed"], "web": {}},
            {"installed": {"client_id": "wrong", "client_secret": "x"}},
            {"installed": {"client_id": "ci.apps.googleusercontent.com", "client_secret": "two words"}},
            {"installed": {"client_id": "ci.apps.googleusercontent.com", "client_secret": "{\"not\":\"scalar\"}"}},
        ]
        for document in invalid:
            with self.subTest(document=document), self.assertRaises(ValueError):
                oauth.installed_client(document)

    def test_main_only_policy_is_required_before_secret_updates(self):
        with patch.object(oauth, "publisher_environment_allows_only_main", return_value=False), patch.object(oauth, "set_secret") as set_secret:
            with self.assertRaisesRegex(ValueError, "only the main branch"):
                oauth.provision("ci.apps.googleusercontent.com", "synthetic-secret", "example/jin")
        set_secret.assert_not_called()

    def test_environment_preflight_requires_exactly_one_main_branch_policy(self):
        environment = subprocess.CompletedProcess(
            [], 0,
            json.dumps({"deployment_branch_policy": {"protected_branches": False, "custom_branch_policies": True}}),
            "",
        )
        valid = subprocess.CompletedProcess(
            [], 0, json.dumps({"total_count": 1, "branch_policies": [{"id": 12, "node_id": "MDQ6", "name": "main", "type": "branch"}]}), ""
        )
        with patch.object(oauth.subprocess, "run", side_effect=[environment, valid]):
            self.assertTrue(oauth.publisher_environment_allows_only_main("example/jin"))
        invalid_settings = [
            {"deployment_branch_policy": None},
            {"deployment_branch_policy": {"protected_branches": True, "custom_branch_policies": False}},
        ]
        for settings in invalid_settings:
            with self.subTest(settings=settings), patch.object(
                oauth.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, json.dumps(settings), "")
            ):
                self.assertFalse(oauth.publisher_environment_allows_only_main("example/jin"))
        invalid_policies = [
            {"total_count": 1, "branch_policies": [{"name": "main", "type": "tag"}]},
            {"total_count": 2, "branch_policies": [{"name": "main", "type": "branch"}, {"name": "main", "type": "tag"}]},
            {"total_count": 2, "branch_policies": [{"name": "main", "type": "branch"}]},
        ]
        for policy in invalid_policies:
            with self.subTest(policy=policy), patch.object(
                oauth.subprocess, "run", side_effect=[environment, subprocess.CompletedProcess([], 0, json.dumps(policy), "")]
            ):
                self.assertFalse(oauth.publisher_environment_allows_only_main("example/jin"))
        with patch.object(oauth.subprocess, "run", side_effect=FileNotFoundError("gh")):
            self.assertFalse(oauth.publisher_environment_allows_only_main("example/jin"))

    def test_values_are_only_passed_over_stdin_to_environment_secrets(self):
        with patch.object(oauth, "publisher_environment_allows_only_main", return_value=True), patch.object(oauth.subprocess, "run") as run:
            oauth.provision("ci.apps.googleusercontent.com", "synthetic-secret", "example/jin")
        self.assertEqual(run.call_count, 2)
        for call, name, value in zip(run.call_args_list, [oauth.CLIENT_ID_SECRET, oauth.CLIENT_SECRET_SECRET], [b"ci.apps.googleusercontent.com", b"synthetic-secret"]):
            command = call.args[0]
            self.assertEqual(command, ["gh", "secret", "set", name, "--repo", "example/jin", "--env", oauth.ENVIRONMENT])
            self.assertNotIn(value.decode(), " ".join(command))
            self.assertEqual(call.kwargs["input"], value)
            self.assertTrue(call.kwargs["check"])
            self.assertTrue(call.kwargs["capture_output"])

    def test_second_secret_failure_requires_a_full_rerun(self):
        failure = subprocess.CalledProcessError(1, ["gh"])
        with patch.object(oauth, "publisher_environment_allows_only_main", return_value=True), patch.object(oauth, "set_secret", side_effect=[None, failure]):
            with self.assertRaisesRegex(ValueError, "rerun this command"):
                oauth.provision("ci.apps.googleusercontent.com", "synthetic-secret", "example/jin")


if __name__ == "__main__":
    unittest.main()
