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


if __name__ == "__main__":
    unittest.main()
