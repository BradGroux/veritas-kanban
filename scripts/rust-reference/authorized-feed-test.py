"""Check the browser and capability fixture contracts without starting services."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock

HERE = Path(__file__).resolve().parent
FEED = runpy.run_path(str(HERE / "authorized-feed.py"))
READERS = runpy.run_path(str(HERE / "authorized-readers.py"))


def case(path, actor, scene):
    return {"route": "GET " + path, "actor": actor, "scenario": scene}


def document(workspace):
    return {
        "version": 1, "workspace": workspace, "direction": "read",
        "caller": ["changes.read"], "subscriber": [], "worker": [], "reviewer": [],
        "changes": {"path": FEED["FEED"], "maxPage": 200},
    }


class Owner:
    def __init__(self, port, budget=3):
        self.port = port
        self.scope = "disposable-" + str(port)
        self.session = None
        self.revoked = False
        self.budget = budget
        self.remaining = 0
        self.granted = False
        self.paused = False
        self.reads = []

    def start_owner(self):
        self.session = {"Cookie": self.scope, "X-Veritas-Workspace": self.scope, "X-Veritas-User": "owner"}

    def join_role(self, role):
        return {**self.session, "X-Veritas-User": role}

    def revoke_browser(self, role, headers):
        if role != "owner" or headers != self.session:
            raise AssertionError("Expected the separate owner session to be revoked")
        self.revoked = True
        return {"status": 200}, {}, None

    def call(self, path, body):
        if path != READERS["MANAGE"] or body["workspace"] != self.scope:
            raise AssertionError("Expected reader management inside this workspace")
        if body.get("scope") == "changes.read":
            self.granted = True
            self.remaining = self.budget
            return {"status": 200}, {"code": "disposable-reader", "id": "reader", "remaining": self.remaining}, None
        if body.get("manage") in {"pause", "resume"}:
            self.paused = body["manage"] == "pause"
            return {"status": 200}, {"reader": {"paused": self.paused}}, None
        if body.get("manage") == "list":
            return {"status": 200}, {"readers": [{"id": "reader", "remaining": self.remaining, "spend": 0}]}, None
        if body.get("disconnect") == "reader":
            self.granted = False
            return {"status": 200}, {"disconnected": True}, None
        raise AssertionError("Unexpected reader action")

    def read(self, path, headers):
        self.reads.append((path, headers))
        if headers["X-Veritas-Workspace"] != self.scope:
            return {"status": 404}, {}, None
        if headers.get("Cookie") and self.revoked:
            return {"status": 401}, {}, None
        if path == FEED["FEED"] + "?limit=1":
            return {"status": 200}, {"workspace": self.scope, "events": [],
                                     "cursor": self.scope + ".epoch.0", "more": False}, None
        if path != FEED["CAPABILITIES"]:
            raise AssertionError("Expected published capability route")
        if headers["X-Veritas-Connection-Version"] != "1":
            return {"status": 406}, {}, None
        if headers.get("X-Veritas-Reader"):
            if not self.granted or "Cookie" in headers:
                raise AssertionError("Expected an issued grant without browser credentials")
            if self.paused:
                return {"status": 403}, {}, None
            if not self.remaining:
                return {"status": 429}, {}, None
            self.remaining -= 1
        return {"status": 200}, document(self.scope), None


class BrowserFeedTest(unittest.TestCase):
    def setUp(self):
        self.owners = {}
        self.owner = self.fresh()
        self.feed = FEED["BrowserFeedFixture"](self.owner, READERS, self.fresh, budget=3,
                                               read=lambda port, path, headers: self.owners[port].read(path, headers))

    def fresh(self):
        port = 15000 + len(self.owners)
        self.owners[port] = owner = Owner(port)
        return owner

    def test_classification_preserves_reader_budget_and_browser_scope(self):
        for actor in FEED["BROWSERS"]:
            for scene in FEED["FEED_SCENARIOS"]:
                self.assertTrue(FEED["supported"](case(FEED["FEED"], actor, scene)))
        self.assertFalse(FEED["supported"](case(FEED["FEED"], "reader-grant", "conditional-page")))
        for scene in ("published-403", "published-429"):
            self.assertTrue(FEED["supported"](case(FEED["CAPABILITIES"], "reader-grant", scene)))
            self.assertFalse(FEED["supported"](case(FEED["CAPABILITIES"], "owner", scene)))

    def test_browser_paging_runs_with_the_requested_role_and_separate_workspaces(self):
        readers = {**READERS, "ReaderFixture": Mock(side_effect=lambda *args, **kwargs: Mock())}
        feed = FEED["BrowserFeedFixture"](self.owner, readers, self.fresh)
        for actor in ("owner", "reviewer", "viewer"):
            helper, headers = feed.browser(actor)
            helper.paging.return_value = ({"status": 200, "readerContract": True}, {}, None)
            response = feed.capture(case(FEED["FEED"], actor, "paged-replay"))
            self.assertTrue(response[0]["feedContract"])
            self.assertEqual(headers["X-Veritas-User"], actor)
            helper.paging.assert_called_once_with(headers)
        self.assertEqual(len(self.owners), 3)

    def test_browser_uses_revoked_own_session_and_real_foreign_workspace(self):
        for code in (200, 401, 404, 406):
            with self.subTest(code=code):
                reply = self.feed.capture(case(FEED["CAPABILITIES"], "owner", f"published-{code}"))
                self.assertEqual(reply[0]["status"], code)
                self.assertTrue(reply[0]["feedContract"])
        self.assertFalse(self.owner.revoked)
        self.assertEqual(sum(owner.revoked for owner in self.owners.values()), 1)
        self.assertEqual(len(self.owners), 3)
        self.assertTrue(any(headers["X-Veritas-Workspace"] != self.owner.scope for _, headers in self.owner.reads))

    def test_reader_pause_and_budget_are_observed_on_capabilities_itself(self):
        paused = self.feed.capture(case(FEED["CAPABILITIES"], "reader-grant", "published-403"))
        self.assertTrue(paused[0]["feedContract"])
        self.assertFalse(self.owner.paused)
        self.assertFalse(self.owner.granted)
        self.owner.reads.clear()
        exhausted = self.feed.capture(case(FEED["CAPABILITIES"], "reader-grant", "published-429"))
        self.assertTrue(exhausted[0]["feedContract"])
        self.assertEqual(exhausted[0]["status"], 429)
        self.assertEqual(len(self.owner.reads), 4)
        self.assertTrue(all(path == FEED["CAPABILITIES"] and "Cookie" not in headers
                            for path, headers in self.owner.reads))

    def test_capability_body_requires_a_version_and_exact_permissions(self):
        accepted = FEED["capabilities"]
        body = document(self.owner.scope)
        self.assertTrue(accepted(({"status": 200}, body, None), self.owner.scope))
        for changed in ({"version": True}, {"workspace": "unrelated"}, {"worker": ["work.run"]}):
            self.assertFalse(accepted(({"status": 200}, {**body, **changed}, None), self.owner.scope))
        self.assertFalse(accepted(({"status": 200}, body, "fictional-cookie"), self.owner.scope))


if __name__ == "__main__":
    unittest.main()
