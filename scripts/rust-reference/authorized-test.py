"""Deterministic tests for the RS08 ledger, using saved and fictional data only."""

from pathlib import Path
from tempfile import TemporaryDirectory
import json
import runpy
import subprocess
import sys
import unittest

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "authorized-ledger.py"
LEDGER = runpy.run_path(str(SCRIPT))
PLAN = LEDGER["build_plan"]()
CASE = "POST /api/room|viewer|scoped-denied"
BODY = "POST /api/save|owner|body-over"
NATIVE = "POST /api/native/jobs|member|role-denied"
HANDOFF = "POST /api/agent/handoff|owner|valid"


def observation(case=CASE, engine="node", status=403, contract=True, fixture="authorized-fixture"):
    return {"case": case, "engine": engine, "method": PLAN["cases"][case]["actual_method"],
            "httpStatus": status, "contract": contract, "fixture": fixture}


class AuthorizedLedgerTest(unittest.TestCase):
    def test_every_obligation_has_a_runner(self):
        automatic = PLAN["collectorCases"]
        self.assertEqual(PLAN["cases"].keys(), automatic.keys())
        for name in ("authorized-accounts.py", "authorized-board.py", "authorized-proposals.py",
                     "authorized-chat.json", "authorized-agents.mjs", "authorized-monitor.mjs", "authorized-handoff.mjs",
                     "authorized-hosts.py", "authorized-readers.py", "authorized-feed.py",
                     "authorized-local-agent.py", "live-support.mjs", "network.mjs"):
            self.assertIn(name, PLAN["fixtures"])

    def test_private_javascript_cases_are_distinct_and_complete(self):
        batches = {}
        for slug, case in PLAN["cases"].items():
            script = LEDGER["javascript_fixture"](case)
            if script:
                self.assertIn(slug, PLAN["collectorCases"])
                batches.setdefault(script, set()).add(slug)
        self.assertEqual(batches["authorized-chat.mjs"], LEDGER["CHAT_CASES"])
        self.assertEqual(len(batches["authorized-monitor.mjs"]), 8)
        self.assertEqual(len(batches["authorized-handoff.mjs"]), 4)
        self.assertEqual(len(batches["live-attempts.mjs"]), 4)
        self.assertEqual(len(batches["authorized-agents.mjs"]), 16)
        for actor in ("reviewer", "viewer"):
            for route in ("agent/launch", "agent/status", "agent/cancel", "agent/controls",
                          "defaultAgent", "restore-field", "workflow/runs", "chat/connection", "chat/oauth"):
                case = PLAN["cases"][f"POST /api/{route}|{actor}|valid"]
                self.assertEqual((case["category"], case["expect_status"]), ("denial", 403))

    def setUp(self):
        self.plan = LEDGER["build_plan"]()
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "observations.json"

    def packet(self, *rows):
        return {"format": 1, "planSha256": PLAN["planSha256"],
                "artifacts": {"node": "a" * 64, "native": "b" * 64},
                "observations": list(rows)}

    def read(self, packet):
        self.path.write_text(json.dumps(packet))
        return LEDGER["load_traces"](self.path, self.plan)

    def test_inventory_covers_every_canonical_route_and_http_method(self):
        inventory = LEDGER["read_json"](LEDGER["INVENTORY"])
        self.assertEqual(set(self.plan["routes"]),
                         {LEDGER["key"](row) for row in inventory["routes"]})
        grouped = {}
        for row in self.plan["cases"].values():
            grouped.setdefault(row["route"], set()).add(row["actual_method"])
        for route in self.plan["routes"]:
            with self.subTest(route=route):
                expected = {"WS"} if route.startswith("WS ") else set(LEDGER["METHODS"])
                self.assertEqual(grouped[route], expected)
        self.assertEqual(self.plan["planSha256"], PLAN["planSha256"])
        self.assertIn("POST /api/connections/caller/v1/attachment.download/{linkId}|caller-grant|valid",
                      self.plan["cases"])

    def test_scoped_and_grant_cases_separate_actions_and_actors(self):
        cases = self.plan["cases"]
        for actor in LEDGER["ROLES"]:
            self.assertIn(f"POST /api/room|{actor}|valid", cases)
            self.assertIn(f"POST /api/room|{actor}|wrong-actor", cases)
            self.assertIn(f"POST /api/room|{actor}|foreign-workspace", cases)
        self.assertFalse(cases["POST /api/room|owner|valid"].get("historical"))
        self.assertIn("historical", cases["POST /api/room|owner|empty-body-or-default-query"])
        self.assertNotIn("historical", cases["POST /api/room|anonymous|no-credential"])
        self.assertIn("historical", cases["POST /api/room|anonymous|anonymous-empty-body"])
        self.assertNotIn("historical", cases["GET /api/connections/capabilities|anonymous|no-credential"])
        self.assertEqual(cases["POST /api/backups|viewer|role-denied"]["category"], "denial")
        self.assertEqual(cases["GET /api/changes|reader-grant|budget-over"]["expect_status"], 429)
        self.assertEqual(cases[BODY]["expect_status"], 413)
        self.assertTrue(cases["POST /api/setup|bootstrap|local-cookie"]["historicalCookieAttributes"]["node"])

    def test_saved_observations_do_not_count_as_current(self):
        report = LEDGER["reconcile"](self.plan)
        self.assertEqual(report["counts"]["dispositions"],
                         {"pending": len(self.plan["cases"])})
        self.assertGreater(report["counts"]["historicalCases"], 0)
        self.assertEqual(report["counts"]["unboundCases"], 0)
        serialized = json.dumps(report)
        self.assertNotIn("Fictional route passphrase", serialized)
        self.assertNotIn("historyWrongActor\":", serialized)

    def test_reconcile_pairs_and_native_only(self):
        identities, observations = self.read(self.packet(
            observation(), observation(engine="native"),
            observation(case=NATIVE, engine="native", fixture="jobs.mjs"),
            observation(case=BODY, status=413), observation(case=BODY, engine="native", status=400),
        ))
        report = LEDGER["reconcile"](self.plan, identities, observations)
        self.assertEqual(report["cases"][CASE]["disposition"], "matched")
        self.assertEqual(report["cases"][NATIVE]["disposition"], "native-contract")
        self.assertEqual(report["cases"][BODY]["disposition"], "unexpected-status")

    def test_handoff_preserves_approved_reference_dispatch_difference(self):
        rows = [
            {**observation(HANDOFF, engine, 200, fixture="authorized-collect.py"), "loopbackCalls": calls}
            for engine, calls in (("node", 2), ("native", 1))
        ]
        identities, observations = self.read(self.packet(*rows))
        report = LEDGER["reconcile"](self.plan, identities, observations)["cases"][HANDOFF]
        self.assertEqual(report["disposition"], "approved-reference-difference")
        self.assertEqual({engine: row["loopbackCalls"] for engine, row in report["current"].items()},
                         {"node": 2, "native": 1})

    def test_handoff_fails_if_either_engine_changes_its_count_or_effect(self):
        node = {**observation(HANDOFF, "node", 200, fixture="authorized-collect.py"), "loopbackCalls": 2}
        native = {**observation(HANDOFF, "native", 200, fixture="authorized-collect.py"), "loopbackCalls": 1}
        for rows in (({**node, "loopbackCalls": 1}, native),
                     ({**node, "loopbackCalls": 3}, native),
                     (node, {**native, "loopbackCalls": 2}),
                     (node, {**native, "contract": False})):
            with self.subTest(rows=rows):
                identities, observations = self.read(self.packet(*rows))
                outcome = LEDGER["reconcile"](self.plan, identities, observations)["cases"][HANDOFF]
                self.assertEqual(outcome["disposition"], "contract-failed")
                for row in rows:
                    self.assertEqual(outcome["current"][row["engine"]]["loopbackCalls"], row["loopbackCalls"])

    def test_matching_handoff_counts_cannot_override_wrong_response_status(self):
        rows = [
            {**observation(HANDOFF, engine, 201, fixture="authorized-collect.py"), "loopbackCalls": calls}
            for engine, calls in (("node", 2), ("native", 1))
        ]
        identities, observations = self.read(self.packet(*rows))
        outcome = LEDGER["reconcile"](self.plan, identities, observations)["cases"][HANDOFF]
        self.assertEqual(outcome["disposition"], "unexpected-status")

    def test_handoff_count_is_required_and_scoped_to_its_fixture(self):
        row = observation(HANDOFF, status=200, fixture="authorized-collect.py")
        for extra in ({}, {"loopbackCalls": True}, {"loopbackCalls": -1},
                      {"loopbackCalls": "2"}, {"loopbackCalls": 2, "fixture": "authorized-fixture"}):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                self.read(self.packet({**row, **extra}))
        with self.assertRaises(ValueError):
            self.read(self.packet({**observation(), "loopbackCalls": 2}))

    def test_partial_status_difference_and_failed_contract_stay_open(self):
        for rows, outcome in (
            ([observation(engine="native")], "partial"),
            ([observation(), observation(engine="native", status=401)], "status-difference"),
            ([observation(), observation(engine="native", contract=False)], "contract-failed"),
        ):
            with self.subTest(outcome=outcome):
                plan = LEDGER["build_plan"]()
                artifact, observed = self.read(self.packet(*rows))
                report = LEDGER["reconcile"](plan, artifact, observed)
                self.assertEqual(report["cases"][CASE]["disposition"], outcome)

    def test_rejects_credentials_unbound_labels_and_incorrect_methods(self):
        for override in (
            {"authorization": "fake-fixture-secret"}, {"error": "private response"},
            {"method": "GET"}, {"case": "private task title"}, {"engine": "reference"},
            {"httpStatus": True}, {"contract": "passed"}, {"fixture": "board.mjs"},
        ):
            with self.subTest(override=override), self.assertRaises(ValueError):
                self.read(self.packet({**observation(), **override}))
        with self.assertRaises(ValueError):
            self.read(self.packet(observation(), observation()))
        with self.assertRaises(ValueError):
            self.read(self.packet(observation(case=NATIVE, fixture="jobs.mjs")))
        with self.assertRaises(ValueError):
            self.read(self.packet(observation(
                case="WS /live/{workspace}|owner|oversize-message", fixture="authorized-collect.py",
            )))
        with self.assertRaises(ValueError):
            self.read({**self.packet(), "planSha256": "0" * 64})

    def test_cli_never_echoes_bad_trace_content(self):
        self.path.write_text('{"unexpected": "fake-fixture-secret" }')
        command = [sys.executable, str(SCRIPT), "--observations", str(self.path)]
        result = subprocess.run(command, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 2)
        self.assertNotIn("fake-fixture-secret", result.stderr + result.stdout)
        self.path.write_text('{"format": 1, "format": 2}')
        with self.assertRaises(ValueError):
            LEDGER["load_traces"](self.path, self.plan)


if __name__ == "__main__":
    unittest.main()
