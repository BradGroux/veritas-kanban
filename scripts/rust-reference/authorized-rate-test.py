"""Deterministic checks for published rate-edge collection."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
LEDGER = runpy.run_path(str(HERE / "authorized-ledger.py"))
RATE = LEDGER["RATE"]
PLAN = LEDGER["build_plan"]()


class RateFixtureTest(unittest.TestCase):
    def test_authentication_buckets_are_independently_bound(self):
        route = "POST /api/login"
        names = PLAN["cases"][route + "|login-user|rate-over"]
        installation = PLAN["cases"][route + "|login-user|installation-rate-over"]
        self.assertEqual(RATE["group"](names), (route, "actor"))
        self.assertEqual(RATE["group"](installation), (route, "installation"))
        self.assertEqual(RATE["rate_budget"](PLAN["rateLimits"], "authentication", "actor"), (12, 60))
        self.assertEqual(RATE["rate_budget"](PLAN["rateLimits"], "authentication", "installation"), (50, 60))
        for case in (names, installation):
            self.assertIn(route + "|login-user|" + case["scenario"], PLAN["collectorCases"])

    def test_last_allowed_and_first_throttled_requests_are_distinct(self):
        calls = []

        def send(index):
            calls.append(index)
            if index == 9:
                return {"status": 429, "error": "Too many attempts. Try again in a minute."}, {}, None
            return {"status": 403}, {}, None

        result = RATE["measured_edges"](send, 8, 60, 403)
        self.assertEqual(calls, list(range(1, 10)))
        self.assertEqual(result["boundary"][0], {"status": 403, "rateContract": True})
        self.assertEqual(result["over"][0]["status"], 429)
        self.assertTrue(result["over"][0]["rateContract"])

    def test_early_throttling_or_window_rollover_does_not_qualify(self):
        replies = [
            ({"status": 403}, {}, None),
            ({"status": 429, "error": "Too many attempts. Try again in a minute."}, {}, None),
            ({"status": 429, "error": "Too many attempts. Try again in a minute."}, {}, None),
        ]
        early = RATE["measured_edges"](lambda index: replies[index - 1], 2, 60, 403)
        self.assertFalse(early["boundary"][0]["rateContract"])
        self.assertFalse(early["over"][0]["rateContract"])
        with patch.dict(RATE["measured_edges"].__globals__, monotonic=lambda: 10):
            expired = RATE["measured_edges"](lambda index: replies[index - 1], 1, 60, 403, 60)
        self.assertFalse(expired["boundary"][0]["rateContract"])
        self.assertFalse(expired["over"][0]["rateContract"])

    def test_submit_routes_share_the_budget_before_the_target_edge(self):
        used = []

        def route(name):
            def send(index):
                used.append((index, name))
                return {}, {}, None
            return send

        send = RATE["mixed_agent_requests"](route("launch"), [route("legacy"), route("handoff")], 4)
        for index in range(1, 6):
            send(index)
        self.assertEqual(used, [(1, "legacy"), (2, "handoff"), (3, "legacy"),
                                (4, "launch"), (5, "launch")])

    def test_host_rate_limits_stay_out_of_the_local_fixture(self):
        for route in ("/api/agent/monitor", "/api/git", "/api/pi/check", "/api/tailscale"):
            with self.subTest(route=route):
                slug = f"POST {route}|owner|rate-over"
                self.assertIn(slug, PLAN["cases"])
                # authorized-hosts.py collects these with its own host fixtures.
                self.assertFalse(RATE["supported"](PLAN["cases"][slug]))


if __name__ == "__main__":
    unittest.main()
