"""Focused checks for isolated authenticated host-action collection."""

from pathlib import Path
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

HERE = Path(__file__).resolve().parent
HOSTS = runpy.run_path(str(HERE / "authorized-hosts.py"))
LEDGER = runpy.run_path(str(HERE / "authorized-ledger.py"))


class HostsTest(unittest.TestCase):
    def test_host_coverage_stays_separate_from_other_routes_and_team_transport(self):
        cases = LEDGER["build_plan"]()["cases"]
        selected = {slug for slug, case in cases.items() if HOSTS["supported"](case)}
        self.assertEqual({cases[slug]["route"].split(" ")[1] for slug in selected}, LEDGER["HOST_ACTIONS"])
        for path in HOSTS["ROUTES"]:
            for label in ("valid", "unavailable-dependency", "body-exact", "revoked-or-expired"):
                self.assertIn(f"POST {path}|owner|{label}", selected)
            for role in set(LEDGER["ROLES"]) - {"owner"}:
                self.assertIn(f"POST {path}|{role}|role-denied", selected)
            self.assertNotIn(f"POST {path}|team-owner|team-scope", selected)
            self.assertNotIn(f"POST {path}|anonymous|no-credential", selected)
        for path in HOSTS["RATES"]:
            self.assertIn(f"POST {path}|owner|rate-over", selected)

    def test_offline_status_never_substitutes_for_ready_pi(self):
        offline = {"enabled": False, "executable": "missing", "version": None,
                   "protocol": "unchecked", "model": "unchecked", "policy": "disabled"}
        self.assertTrue(HOSTS["pi_contract"](offline, "native", True))
        self.assertFalse(HOSTS["pi_contract"](offline, "native"))
        ready = {"enabled": False, "executable": "found", "version": "1.12.0",
                 "protocol": "compatible", "model": "available", "policy": "probe-only",
                 "selection": ["fixture", "fixture-pi"]}
        self.assertTrue(HOSTS["pi_contract"](ready, "node"))
        self.assertFalse(HOSTS["pi_contract"](ready, "native"))
        self.assertTrue(HOSTS["pi_contract"]({**ready, "enabled": True, "synthetic": True}, "native"))

    def test_backup_must_have_a_nonempty_private_daily_copy(self):
        with TemporaryDirectory() as temporary:
            data = Path(temporary)
            report = {"last": "2025-01-06", "error": False, "restoredAt": None}
            folder = data / "automatic-backups"
            folder.mkdir(mode=0o700)
            archive = folder / "2025-01-06.json"
            archive.touch(mode=0o600)
            self.assertFalse(HOSTS["backup_contract"](data, "node", report))
            archive.write_text("Synthetic archive payload")
            self.assertTrue(HOSTS["backup_contract"](data, "node", report))
            self.assertFalse(HOSTS["backup_contract"](data, "native", report))
            archive.chmod(0o644)
            self.assertFalse(HOSTS["backup_contract"](data, "node", report))
            self.assertFalse(HOSTS["backup_contract"](data, "node", {**report, "last": "2025-13-99"}))

    @unittest.skipUnless(sys.platform == "darwin", "macOS process sandbox")
    def test_tailscale_paths_and_canary_are_covered_by_execution_denial(self):
        with TemporaryDirectory() as temporary:
            directory = Path(temporary).resolve()
            env = {"HOME": str(directory), "PATH": "/usr/bin:/bin", "LANG": "C"}
            command = HOSTS["isolated_command"](directory, env)
            for binary in HOSTS["TAILSCALE"]:
                self.assertIn(binary, command[-1])
            self.assertIn("process-exec", command[-1])
            result = subprocess.run([*command, str(directory / "execution-canary")],
                                    env=env, cwd=directory, capture_output=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"Operation not permitted", result.stderr)

    def test_status_or_cookie_cannot_qualify_an_unavailable_host(self):
        verify = HOSTS["dependency_contract"]
        for reason in HOSTS["TAILSCALE_OFFLINE"]:
            self.assertTrue(verify("/api/tailscale", ({"status": 200}, {"message": reason}, None), "node", None))
        self.assertFalse(verify("/api/tailscale", ({"status": 200}, {"message": "connected"}, None), "node", None))
        observed = HOSTS["observation"](({"status": 200}, {}, "unexpected cookie"), True)
        self.assertFalse(observed[0]["hostContract"])


if __name__ == "__main__":
    unittest.main()
