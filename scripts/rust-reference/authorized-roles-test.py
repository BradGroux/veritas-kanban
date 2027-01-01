"""Deterministic tests for action-specific scope fixtures."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock

HERE = Path(__file__).resolve().parent
COLLECTOR = runpy.run_path(str(HERE / "authorized-collect.py"))
ROLES = COLLECTOR["SCOPED_ROLES"]
PLAN, ROWS = COLLECTOR["plan_input"]()


class ScopedRoleTest(unittest.TestCase):
    def test_scope_bindings_keep_host_actions_out(self):
        self.assertIn("authorized-roles.py", PLAN["fixtures"])
        for path, role, scenario in (
            ("/api/tasks", "admin", "scoped-denied"),
            ("/api/restore-field", "viewer", "scoped-denied"),
            ("/api/migration-receipt", "member", "role-denied"),
            ("/api/native/jobs", "reviewer", "role-denied"),
        ):
            case = f"POST {path}|{role}|{scenario}"
            self.assertIn(case, PLAN["collectorCases"])
            self.assertTrue(ROLES["supported"](PLAN["cases"][case]))
        for path in ("/api/backups", "/api/git", "/api/pi/check", "/api/tailscale"):
            case = f"POST {path}|member|role-denied"
            self.assertFalse(ROLES["supported"](PLAN["cases"][case]))
        kind = PLAN["cases"]["POST /api/native/jobs|reviewer|role-denied"]
        self.assertEqual(COLLECTOR["expected_engines"](kind, ROWS[kind["route"]]), ("native",))

    def test_scope_needs_denial_and_a_separate_effect_check(self):
        case = PLAN["cases"]["POST /api/recordings|viewer|scoped-denied"]
        original = ({"status": 403}, {}, None)
        wrong_status = ({"status": 200}, {}, None)
        for result, unchanged, expected in (
            (original, True, True), (original, False, False), (wrong_status, True, False),
        ):
            with self.subTest(unchanged=unchanged, expected=expected):
                verified = ROLES["ScopedRoles"].verified(result, 403, unchanged)
                self.assertEqual(COLLECTOR["check_contract"](case, verified, "native"), expected)

    def test_receipt_denial_uses_the_same_real_owner_mutation(self):
        fixture = Mock()
        owner = {"Cookie": "fixture-owner", "X-Veritas-Workspace": "fixture-workspace"}
        peer = {"Cookie": "fixture-peer", "X-Veritas-Workspace": "fixture-workspace"}
        fixture.session = owner
        lookup = {"workspace": "fixture-workspace", "mutation": "disposable-mutation"}
        receipt = {"receipt": {"revision": 42}}
        fixture.call.side_effect = [({"status": 200}, receipt, None), ({"status": 403}, {}, None),
                                    ({"status": 200}, receipt, None)]
        tests = ROLES["ScopedRoles"](fixture)
        tests.migration = (lookup, 42)
        result = tests.migration_denial(peer)
        self.assertTrue(result[0]["scopedRole"])
        self.assertEqual([call.args for call in fixture.call.call_args_list], [
            ("/api/migration-receipt", lookup, None),
            ("/api/migration-receipt", lookup, peer),
            ("/api/migration-receipt", lookup, None),
        ])

    def test_missing_owner_control_leaves_scope_unmeasured(self):
        fixture = Mock()
        fixture.call.return_value = ({"status": 200}, {"receipt": None}, None)
        tests = ROLES["ScopedRoles"](fixture)
        tests.migration = ({"workspace": "fixture-workspace", "mutation": "disposable-mutation"}, 42)
        self.assertIsNone(tests.migration_denial({"Cookie": "fixture-peer"}))
        self.assertEqual(fixture.call.call_count, 1)

    def test_provider_bindings_require_a_local_dispatcher(self):
        paths = {"/api/agent", "/api/agent/attempts", "/api/agent/capacity", "/api/agent/handoff"}
        scopes = {
            "/api/agent/cancel", "/api/agent/launch", "/api/agent/status", "/api/defaultAgent", "/api/squad",
        }
        expected = {f"POST {path}|{role}|role-denied" for path in paths for role in ROLES["PEER_ROLES"]}
        expected.update(f"POST {path}|{role}|scoped-denied" for path in scopes for role in ROLES["PEER_ROLES"])
        expected.update(f"POST {path}|{role}|scoped-denied"
                        for path in ("/api/agent/controls", "/api/save") for role in ROLES["EDITOR_ROLES"])
        expected.add("POST /api/agent/cancel|owner|scoped-denied")
        self.assertEqual(len(expected), 41)
        self.assertEqual(expected, {slug for slug, case in PLAN["cases"].items() if ROLES["requires_dispatcher"](case)})
        self.assertTrue(expected <= PLAN["collectorCases"].keys())
        self.assertTrue(all(ROLES["supported"](PLAN["cases"][slug]) for slug in expected))

    def test_provider_control_never_starts_without_the_sentinel(self):
        fixture = Mock(spec=["call", "create_task"])
        tests = ROLES["ScopedRoles"](fixture)
        self.assertIsNone(tests.prepare_provider_attempt())
        fixture.create_task.assert_not_called()
        fixture.call.assert_not_called()

    def test_provider_cancel_only_substitutes_the_attempt_and_preserves_the_receipt(self):
        fixture = Mock()
        fixture.dispatch_count.return_value = 1
        owner = {"Cookie": "fictional owner"}
        fixture.session = owner
        tests = ROLES["ScopedRoles"](fixture)
        ticket = {"requestId": "request", "threadId": "thread", "queueId": "queue", "attemptId": "attempt"}
        receipt = {"attemptId": "attempt", "status": "failed"}
        tests.provider_attempt = (1, {}, ticket, receipt)
        fixture.call.side_effect = [({"status": 404}, {}, None), ({"status": 200}, receipt, None)]
        reply, _, _ = tests.provider_denial("/api/agent/cancel", "owner", owner)
        self.assertTrue(reply["scopedRole"])
        path, body, headers = fixture.call.call_args_list[0].args
        self.assertEqual(path, "/api/agent/cancel")
        self.assertEqual(headers, owner)
        self.assertEqual({**body, "attemptId": "attempt"}, ticket)
        self.assertNotEqual(body["attemptId"], ticket["attemptId"])
        self.assertEqual(fixture.call.call_args_list[1].args, ("/api/agent/status", ticket, None))

    def test_provider_403_without_an_unchanged_receipt_and_call_count_is_not_evidence(self):
        ticket = {"attemptId": "fixture-attempt"}
        receipt = {**ticket, "status": "failed"}
        for calls, terminal, expected in ((1, "failed", True), (2, "failed", False), (1, "cancelled", False)):
            with self.subTest(calls=calls, terminal=terminal):
                fixture = Mock()
                fixture.dispatch_count.return_value = calls
                fixture.call.side_effect = [({"status": 403}, {}, None),
                                            ({"status": 200}, {**ticket, "status": terminal}, None)]
                tests = ROLES["ScopedRoles"](fixture)
                tests.provider_attempt = (1, {}, ticket, receipt)
                result = tests.provider_denial("/api/agent/status", "viewer", {"Cookie": "fixture viewer"})
                self.assertEqual(result[0]["scopedRole"], expected)


if __name__ == "__main__":
    unittest.main()
