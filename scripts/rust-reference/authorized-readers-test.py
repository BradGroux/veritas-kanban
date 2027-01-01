"""Deterministic tests for the local change reader fixture."""

from pathlib import Path
import runpy
import unittest
from urllib.parse import parse_qs, urlsplit

HERE = Path(__file__).resolve().parent
READERS = runpy.run_path(str(HERE / "authorized-readers.py"))


class OwnerFixture:
    port = 10000
    workspace = "fixture-workspace"

    def __init__(self, amount=5):
        self.session = None
        self.amount = amount
        self.remaining = amount
        self.calls = []
        self.owner_calls = []
        self.code = "fictional-reader-grant"
        self.paused = False

    def start_owner(self):
        self.session = {"X-Veritas-Workspace": self.workspace, "X-Veritas-User": "fixture-owner"}

    def call(self, path, body):
        self.owner_calls.append((path, body))
        if body.get("scope") == "changes.read":
            self.remaining = self.amount
            return {"status": 200}, {"id": "reader", "code": self.code, "remaining": self.amount}, None
        if body.get("manage") == "list":
            return {"status": 200}, {"readers": [{"id": "reader", "remaining": self.remaining, "spend": 0}]}, None
        if body.get("manage") == "rotate":
            self.code = "replacement-reader"
            return {"status": 200}, {"id": "reader", "code": self.code, "remaining": self.remaining}, None
        if body.get("manage") in {"pause", "resume"}:
            self.paused = body["manage"] == "pause"
            return {"status": 200}, {"reader": {"paused": self.paused}}, None
        if "disconnect" in body:
            return {"status": 200}, {"disconnected": True}, None
        raise AssertionError("Unexpected operation")

    def read(self, port, path, headers):
        if port != self.port or "Cookie" in headers:
            raise AssertionError("Expected scoped local read")
        self.calls.append((path, headers))
        code = headers.get("X-Veritas-Reader")
        if code != self.code:
            return {"status": 401}, {}, None
        if self.paused:
            return {"status": 403}, {}, None
        if not self.remaining:
            return {"status": 429}, {}, None
        self.remaining -= 1
        if path == READERS["CAPABILITIES"]:
            return {"status": 200}, {"caller": ["changes.read"]}, None
        if headers.get("If-None-Match") == '"fixture-etag"':
            return {"status": 304, "ETag": '"fixture-etag"', "readerEmptyBody": True}, {}, None
        return {"status": 200, "ETag": '"fixture-etag"'}, {
            "workspace": self.workspace, "events": [], "cursor": self.workspace + ".epoch.0", "more": False,
        }, None


def case(scene):
    return {"route": "GET /api/changes", "actor": "reader-grant", "scenario": scene}


class ReaderFixtureTest(unittest.TestCase):
    def test_scope_covers_published_cases_without_replacing_existing_routes(self):
        for scenario in ("paged-replay", "budget-over", "published-410", "published-406"):
            self.assertTrue(READERS["supported"](case(scenario)))
        self.assertFalse(READERS["supported"](case("rate-over")))
        self.assertFalse(READERS["supported"](case("valid")))
        self.assertFalse(READERS["supported"]({**case("published-200"), "route": "GET /api/state"}))
        self.assertTrue(READERS["needs_donor"](case("expired-cursor")))
        self.assertFalse(READERS["needs_donor"](case("published-401")))

    def test_budget_charges_change_reads_conditional_reads_and_capabilities(self):
        owner = OwnerFixture(amount=5)
        reader = READERS["ReaderFixture"](owner, budget=5, read=owner.read)
        first = reader.capture(case("budget-over"))
        self.assertEqual(first[0]["status"], 429)
        self.assertTrue(first[0]["readerContract"])
        self.assertEqual(len(owner.calls), 6)
        self.assertEqual(owner.calls[1][1]["If-None-Match"], '"fixture-etag"')
        self.assertEqual(owner.calls[2][0], READERS["CAPABILITIES"])
        self.assertEqual(owner.owner_calls[-1][1]["disconnect"], "reader")
        self.assertIs(reader.capture(case("published-429")), first)
        self.assertEqual(len(owner.calls), 6)

    def test_conditional_requires_same_etag_and_empty_body(self):
        owner = OwnerFixture()
        answer = READERS["ReaderFixture"](owner, budget=5, read=owner.read).capture(case("conditional-page"))
        self.assertEqual(answer[0]["status"], 304)
        self.assertTrue(answer[0]["readerContract"])
        self.assertNotIn("Cookie", owner.calls[1][1])
        with self.subTest(nonempty=True):
            initial = ({"status": 200, "ETag": '"tag"'}, {
                "workspace": owner.workspace, "events": [], "cursor": owner.workspace + ".epoch.0", "more": False,
            }, None)
            checked = ({"status": 304, "ETag": '"tag"', "readerEmptyBody": False}, {}, None)
            self.assertFalse(READERS["not_modified"](initial, checked, owner.workspace))

    def test_rotation_rejects_old_grant_without_breaking_new_connection(self):
        owner = OwnerFixture()
        fixture = READERS["ReaderFixture"](owner, budget=5, read=owner.read)
        result = fixture.capture(case("published-401"))
        self.assertEqual(result[0]["status"], 401)
        self.assertTrue(result[0]["readerContract"])
        self.assertEqual([headers["X-Veritas-Reader"] for _, headers in owner.calls],
                         ["fictional-reader-grant", "fictional-reader-grant", "replacement-reader"])

    def test_pause_denial_entails_a_working_grant_after_resume(self):
        owner = OwnerFixture()
        fixture = READERS["ReaderFixture"](owner, budget=5, read=owner.read)
        result = fixture.capture(case("published-403"))
        self.assertEqual(result[0]["status"], 403)
        self.assertTrue(result[0]["readerContract"])
        self.assertFalse(owner.paused)
        self.assertEqual(len(owner.calls), 3)

    def test_expired_cursor_uses_real_donor_projection(self):
        owner = OwnerFixture()
        donor = OwnerFixture()
        donor.port = 10001
        donor.workspace = "foreign-fixture"

        def read(port, path, headers):
            if port == donor.port:
                self.assertEqual(headers["X-Veritas-Workspace"], donor.workspace)
                page = {"workspace": donor.workspace, "events": [],
                        "cursor": donor.workspace + ".epoch.0", "more": False}
                return {"status": 200}, page, None
            query = parse_qs(urlsplit(path).query)
            if "cursor" in query:
                self.assertEqual(query["cursor"], ["foreign-fixture.epoch.0"])
                self.assertEqual(headers["X-Veritas-Workspace"], owner.workspace)
                return {"status": 410}, {}, None
            return owner.read(port, path, headers)

        fixture = READERS["ReaderFixture"](owner, lambda: donor, 5, read)
        expired = fixture.capture(case("expired-cursor"))
        self.assertEqual(expired[0]["status"], 410)
        self.assertTrue(expired[0]["readerContract"])
        self.assertIs(fixture.capture(case("published-410")), expired)

    def test_http_reader_rejects_nonlocal_target_before_making_request(self):
        with self.assertRaises(ValueError):
            READERS["read_http"](10000, "https://example.invalid/api/changes", {})


if __name__ == "__main__":
    unittest.main()
