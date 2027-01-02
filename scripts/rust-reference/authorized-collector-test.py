"""Tests for narrow automatic dispatch and transport collection."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
MODULE = runpy.run_path(str(HERE / "authorized-collect.py"))
PLAN, ROWS = MODULE["plan_input"]()
ROUTES = MODULE["ROUTES"]


class AuthorizedCollectorTest(unittest.TestCase):
    def exchange(self, slug, reply, owner=False):
        case = PLAN["cases"][slug]
        fixture = MODULE["Fixture"](2000)
        if owner:
            fixture.session = {"Cookie": "vk7=synthetic", "X-Veritas-User": "actor",
                               "X-Veritas-Workspace": "workspace"}
        with patch.dict(ROUTES, exchange=reply):
            return fixture.exchange(case, ROWS[case["route"]])

    def test_native_worker_is_checked_before_revocation(self):
        calls = []
        fixture = MODULE["Fixture"](2000)
        fixture.session = {"X-Veritas-Workspace": "workspace"}

        def reply(path, body, headers=None):
            action = body["command"]["action"]
            calls.append((path, action, headers))
            data = {"worker": "remote", "token": "fictional"} if action == "enroll" else []
            return {"status": 200}, {"data": data}, None

        fixture.call = reply
        headers, body = fixture.machine.native_material("revoked-or-expired")
        self.assertEqual(headers, {"X-Veritas-Worker": "fictional"})
        self.assertEqual(body["command"], {"action": "pending-handoffs", "worker": "remote"})
        self.assertEqual(calls, [
            ("/api/native/jobs", "enroll", None),
            ("/api/native/worker", "pending-handoffs", headers),
            ("/api/native/jobs", "revoke", None),
        ])

    def test_native_session_and_worker_grant_bindings(self):
        for suffix, status in [
            ("jobs|admin|foreign-workspace", 404),
            ("worker|owner|wrong-credential-class", 401),
            ("worker|worker-grant|revoked-or-expired", 403),
        ]:
            slug = "POST /api/native/" + suffix
            self.assertIn(slug, PLAN["collectorCases"])
            case = PLAN["cases"][slug]
            if "jobs|" in suffix:
                self.assertEqual(case["expect_status"], status)
                continue
            for observed in (401, 403, 404):
                result = MODULE["check_contract"](case, ({"status": observed}, {}, None), "native")
                self.assertEqual(result, observed == status, slug)

    def test_anonymous_and_owner_wrong_methods_remain_distinct(self):
        calls = []

        def reply(*args, **kw):
            calls.append((args, kw))
            return {"status": 403}, {}, None

        for actor in ("anonymous", "owner"):
            self.exchange(f"POST /api/history|{actor}|method-head", reply, owner=(actor == "owner"))
        self.assertEqual([row[0] for row in calls], [(2000, "HEAD", "/api/history")] * 2)
        self.assertNotIn("Cookie", calls[0][1]["headers"])
        self.assertIn("Cookie", calls[1][1]["headers"])
        self.assertTrue(all(row[1]["body"] is None for row in calls))

    def test_forwarding_and_origin_probes_do_not_reuse_header_conventions(self):
        calls = []

        def reply(*_, headers, origin, **_kw):
            calls.append((headers, origin))
            return {"status": 403}, {}, None

        for scenario in ("untrusted-forwarding", "untrusted-x-forwarding",
                         "untrusted-tailscale-identity", "foreign-origin"):
            self.exchange(f"GET /api/state|anonymous|{scenario}", reply)
        self.assertEqual([list(headers) for headers, _ in calls],
                         [["Forwarded"], ["X-Forwarded-Proto"], ["Tailscale-User-Login"], ["Origin"]])
        self.exchange("POST /api/history|owner|no-origin", reply, owner=True)
        self.assertEqual(calls[-1][1], False)

    def test_websocket_handshake_is_a_distinct_case(self):
        cases = PLAN["collectorCases"]
        self.assertIn("WS /live/{workspace}|owner|upgrade", cases)
        fixture = MODULE["LEDGER"]["javascript_fixture"]
        self.assertIsNone(fixture(PLAN["cases"]["WS /live/{workspace}|owner|upgrade"]))
        for scene in ("valid", "oversize-message", "restart-reconnect"):
            slug = "WS /live/{workspace}|owner|" + scene
            self.assertIn(slug, cases)
            expected = "live-recovery.mjs" if scene == "restart-reconnect" else "live-wire.mjs"
            self.assertEqual(fixture(PLAN["cases"][slug]), expected)

    def test_host_operations_require_a_dedicated_synthetic_fixture(self):
        cases = PLAN["collectorCases"]
        self.assertIn("POST /api/tailscale|anonymous|anonymous-empty-body", cases)
        self.assertIn("POST /api/tailscale|owner|valid", cases)
        for slug in cases:
            case = PLAN["cases"][slug]
            path = case["route"].removeprefix("POST ")
            if path in MODULE["LEDGER"]["HOST_ACTIONS"] and case["actor"] != "anonymous":
                if case["actor"] == "team-owner":
                    self.assertEqual(MODULE["LEDGER"]["javascript_fixture"](case), "authorized-team.mjs")
                else:
                    self.assertTrue(MODULE["HOSTS"]["supported"](case), slug)

    def test_all_browser_roles_cover_shared_protected_post_guards(self):
        cases = PLAN["collectorCases"]
        for role in MODULE["ROLES"]:
            for scene in ("foreign-workspace", "wrong-actor", "revoked-or-expired", "valid"):
                with self.subTest(role=role, scene=scene):
                    self.assertIn(f"POST /api/history|{role}|{scene}", cases)
        self.assertIn("GET /api/changes|reader-grant|revoked-or-expired", cases)
        self.assertIn("GET /api/agent/summary|totals-token|revoked-or-expired", cases)

    def test_replay_after_logout_uses_revoked_role_cookie(self):
        fixture = MODULE["Fixture"](2000)
        fixture.session = {"Cookie": "vk7=owner", "X-Veritas-User": "owner", "X-Veritas-Workspace": "ws"}
        viewer = {"Cookie": "vk7=viewer", "X-Veritas-User": "viewer", "X-Veritas-Workspace": "ws"}
        fixture.sessions["viewer"] = viewer
        requests = []

        def reply(port, method, path, **kw):
            requests.append((method, path, kw["headers"]["Cookie"]))
            return {"status": 200 if path == "/api/logout" else 401}, {}, None

        with patch.dict(ROUTES, exchange=reply):
            for route in ("POST /api/history", "POST /api/tasks"):
                case = PLAN["cases"][route + "|viewer|revoked-or-expired"]
                self.assertEqual(fixture.exchange(case, ROWS[route])[0]["status"], 401)
        self.assertEqual(requests, [("POST", "/api/logout", "vk7=viewer"),
                                    ("POST", "/api/history", "vk7=viewer"),
                                    ("POST", "/api/tasks", "vk7=viewer")])

    def test_wrong_actor_uses_a_real_peer_identifier(self):
        fixture = MODULE["Fixture"](2000)
        fixture.session = {"Cookie": "vk7=owner", "X-Veritas-User": "owner", "X-Veritas-Workspace": "ws"}
        fixture.sessions["reviewer"] = {"Cookie": "vk7=reviewer",
                                        "X-Veritas-User": "reviewer", "X-Veritas-Workspace": "ws"}

        def reply(port, method, path, **kw):
            self.assertEqual(kw["headers"]["Cookie"], "vk7=reviewer")
            self.assertEqual(kw["headers"]["X-Veritas-User"], "owner")
            return {"status": 409}, {}, None

        with patch.dict(ROUTES, exchange=reply):
            case = PLAN["cases"]["POST /api/history|reviewer|wrong-actor"]
            self.assertEqual(fixture.exchange(case, ROWS[case["route"]])[0]["status"], 409)

    def test_management_matrix_models_actions_and_role_boundaries(self):
        cases = PLAN["collectorCases"]
        for role in MODULE["ROLES"]:
            with self.subTest(role=role):
                self.assertIn(f"POST /api/save-inbox|{role}|valid", cases)
                self.assertIn(f"POST /api/transfer-settings|{role}|valid", cases)
                self.assertIn(f"POST /api/revoke-browser|{role}|valid", cases)
                recurring = "valid" if role in {"owner", "admin"} else "role-denied"
                self.assertIn(f"POST /api/recurring|{role}|{recurring}", cases)
        self.assertNotIn("POST /api/recurring|viewer|valid", PLAN["cases"])
        self.assertIn("POST /api/reviews|reviewer|valid", cases)
        self.assertIn("POST /api/reviews|viewer|scoped-denied", cases)

    def test_successful_dispatch_without_verified_effect_fails(self):
        contract = MODULE["check_contract"]
        write = PLAN["cases"]["POST /api/revokeToken|admin|valid"]
        self.assertFalse(contract(write, ({"status": 200, "effect": False}, {}, None), "native"))
        self.assertTrue(contract(write, ({"status": 200, "effect": True}, {}, None), "native"))
        boundary = PLAN["cases"]["POST /api/revoke-browser|admin|scoped-denied"]
        self.assertFalse(contract(boundary, ({"status": 404, "effect": False}, {}, None), "node"))
        self.assertFalse(contract(boundary, ({"status": 200, "effect": True}, {}, None), "node"))
        self.assertTrue(contract(boundary, ({"status": 404, "effect": True}, {}, None), "node"))

    def test_caller_distinguishes_missing_grant_from_mixed_credentials(self):
        route = "POST /api/connections/caller"
        browser = PLAN["cases"][route + "|owner|wrong-credential-class"]
        mixed = PLAN["cases"][route + "|caller-grant|mixed-browser-credential"]
        for case, status in ((browser, 401), (mixed, 403)):
            with self.subTest(status=status):
                self.assertTrue(MODULE["check_contract"](case, ({"status": status}, {}, None), "native"))
                other = 403 if status == 401 else 401
                self.assertFalse(MODULE["check_contract"](case, ({"status": other}, {}, None), "native"))

    def test_caller_body_material_has_a_real_grant_envelope_and_does_not_dispatch(self):
        route = "POST /api/connections/caller"
        case = PLAN["cases"][route + "|caller-grant|body-exact"]
        fixture = MODULE["Fixture"](2000)
        fixture.session = {"Cookie": "vk7=owner", "X-Veritas-User": "owner", "X-Veritas-Workspace": "ws"}
        with patch.object(fixture, "create_task", return_value=1), patch.object(
            fixture.machine, "grant", return_value={"code": "fixture-caller", "grantId": "fixture-grant"},
        ), patch.object(fixture, "request", side_effect=AssertionError("Must not dispatch")):
            path, headers, body = fixture.machine.material(case, ROWS[route])
        self.assertEqual(path, "/api/connections/caller")
        self.assertEqual(headers, {"X-Veritas-Caller": "fixture-caller"})
        self.assertEqual(body, {"workspace": "ws", "version": 1, "command": "discover"})

    def test_machine_material_keeps_real_credentials_for_wrong_scope_checks(self):
        route = "POST /api/connections/caller/v1/discover"
        fixture = MODULE["Fixture"](2000)
        fixture.session = {"Cookie": "vk7=owner", "X-Veritas-User": "owner", "X-Veritas-Workspace": "ws"}
        caller = PLAN["cases"][route + "|caller-grant|mixed-browser-credential"]
        wrong_version = PLAN["cases"][route + "|caller-grant|unknown-path-version"]
        with patch.object(fixture, "create_task", return_value=1), patch.object(
            fixture.machine, "grant", return_value={"code": "fixture-caller", "grantId": "fixture-grant"},
        ):
            path, headers, body = fixture.machine.material(caller, ROWS[route])
            self.assertEqual(path, "/api/connections/caller/v1/discover")
            self.assertEqual(headers, {"X-Veritas-Caller": "fixture-caller", "Cookie": "vk7=owner"})
            self.assertEqual(body, {"workspace": "ws"})
            unknown, headers, _ = fixture.machine.material(wrong_version, ROWS[route])
            self.assertEqual(unknown, "/api/connections/caller/v2/discover")
            self.assertEqual(headers, {"X-Veritas-Caller": "fixture-caller"})

    def test_live_headers_require_the_documented_cache_policy_only(self):
        matches = MODULE["live_headers_match"]
        ref = {"status": 101, "websocketUpgrade": True}
        def compare(**headers):
            return matches({"node": (ref, {}, None), "native": ({**ref, **headers}, {}, None)})
        self.assertTrue(compare(**{"Cache-Control": "no-store"}))
        self.assertFalse(compare())
        self.assertFalse(compare(**{"Cache-Control": "public"}))
        self.assertFalse(compare(**{"Cache-Control": "no-store", "websocketUpgrade": False}))

    def test_wire_comparison_keeps_meaningful_errors(self):
        shape = MODULE["wire_shape"]
        one = ({"status": 403, "error": "Fixture one"}, {}, None)
        two = ({"status": 403, "error": "Fixture two"}, {}, None)
        self.assertNotEqual(shape(one), shape(two))
        self.assertEqual(shape(one), shape((one[0], {}, "synthetic-cookie")))


if __name__ == "__main__":
    unittest.main()
