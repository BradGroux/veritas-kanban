"""Deterministic checks for the authorized board fixtures."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock

HERE = Path(__file__).resolve().parent
BOARD = runpy.run_path(str(HERE / "authorized-board.py"))


def case(path, actor, scene="valid"):
    return {"route": "POST " + path, "actor": actor, "scenario": scene}


class BoardFixtureTest(unittest.TestCase):
    def test_scope_keeps_the_positive_inputs_and_version_checks(self):
        relevant = [
            *[("/api/defaultAgent", role, "valid") for role in ("admin", "member", "reviewer", "viewer")],
            *[("/api/restore-field", role, "valid") for role in ("admin", "member", "reviewer", "viewer")],
            *[("/api/workflow/runs", role, "valid") for role in ("admin", "reviewer", "viewer")],
            ("/api/save", "reviewer", "valid"),
            ("/api/reviews", "viewer", "valid"),
            ("/api/reviews", "owner", "missing-version"),
            ("/api/reviews", "owner", "unknown-version"),
        ]
        self.assertEqual(len(relevant), 15)
        for route, role, scene in relevant:
            with self.subTest(route=route, role=role, scene=scene):
                row = case(route, role, scene)
                self.assertTrue(BOARD["supported"](row))
                self.assertEqual(BOARD["requires_dispatcher"](row), route == "/api/defaultAgent")
        self.assertFalse(BOARD["supported"](case("/api/restore-field", "admin", "scoped-denied")))
        self.assertFalse(BOARD["supported"](case("/api/reviews", "owner")))
        self.assertFalse(BOARD["supported"](case("/api/workflow/runs", "member")))

    def test_review_versions_keep_the_same_operation_and_task(self):
        for scene, wanted in (("missing-version", None), ("unknown-version", 2)):
            with self.subTest(scene=scene):
                fixture = Mock()
                fixture.session = {"X-Veritas-Workspace": "fixture-workspace"}
                fixture.create_task.return_value = 17
                fixture.actor_state.return_value = {"revision": 7}
                setup = {"eligible": True}
                fixture.call.side_effect = [({"status": 200}, setup, None), ({"status": 409}, {}, None),
                                            ({"status": 200}, setup, None)]
                result = BOARD["BoardFixture"](fixture).review_version(scene)
                self.assertTrue(result[0]["boardContract"])
                requests = [call.args[1] for call in fixture.call.call_args_list]
                self.assertEqual(requests[0], requests[2])
                self.assertEqual(requests[0]["apiVersion"], 1)
                self.assertEqual(requests[1].get("apiVersion"), wanted)
                self.assertEqual(set(requests[1]) - {"apiVersion"}, {"workspace", "task", "command"})
                self.assertEqual({**requests[1], "apiVersion": 1}, requests[0])

    def test_rejected_version_cannot_pass_if_the_same_round_changed(self):
        fixture = Mock()
        fixture.session = {"X-Veritas-Workspace": "fixture-workspace"}
        fixture.create_task.return_value = 17
        fixture.actor_state.return_value = {"revision": 7}
        fixture.call.side_effect = [({"status": 200}, {"id": "original"}, None), ({"status": 409}, {}, None),
                                    ({"status": 200}, {"id": "unexpected replacement"}, None)]
        result = BOARD["BoardFixture"](fixture).review_version("unknown-version")
        self.assertFalse(result[0]["boardContract"])

    def test_default_agent_positive_control_needs_the_inert_dispatcher(self):
        fixture = Mock(spec=["session", "actor_state", "call"])
        fixture.session = {"X-Veritas-Workspace": "fixture-workspace"}
        fixture.actor_state.return_value = {"engines": ["Veritas"]}
        result = BOARD["BoardFixture"](fixture).default_agent({"Cookie": "fictional-peer"})
        self.assertIsNone(result)
        fixture.call.assert_not_called()

    def test_reviewer_save_only_accepts_the_assigned_reviewer_comment(self):
        fixture = Mock()
        owner = {"X-Veritas-Workspace": "fixture-workspace", "X-Veritas-User": "fixture-owner"}
        reviewer = {"X-Veritas-Workspace": "fixture-workspace", "X-Veritas-User": "fixture-reviewer"}
        fixture.session = owner
        fixture.create_task.return_value = 5
        base = {"shared": {"tasks": [{"id": 5, "title": "Task", "reviewer": 1, "events": []}]},
                "prefs": {}, "slot": 1, "accounts": [{"name": "Owner"}, {"name": "Reviewer"}],
                "revision": 2, "version": 0}
        comment = [1, "Fictional comment from the assigned reviewer", "Fixture clock", "comment"]
        expected_task = {**base["shared"]["tasks"][0], "events": [comment]}
        saved = {**base, "shared": {"tasks": [expected_task]}, "revision": 3}
        fixture.actor_state.side_effect = [base, base, saved]
        fixture.call.side_effect = [({"status": 200}, {}, None), ({"status": 200}, {"revision": 3}, None)]
        result = BOARD["BoardFixture"](fixture).reviewer_save(reviewer)
        self.assertTrue(result[0]["boardContract"])
        path, body, headers = fixture.call.call_args.args
        self.assertEqual(path, "/api/save")
        self.assertEqual(body["data"], {"tasks": [expected_task]})
        self.assertEqual(headers, reviewer)


if __name__ == "__main__":
    unittest.main()
