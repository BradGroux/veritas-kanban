"""Verify the local change reader protocol with disposable owner-issued grants."""

from contextlib import closing, contextmanager
from http.client import HTTPConnection
import json
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

import refusals

FEED = "/api/changes"
CAPABILITIES = "/api/connections/capabilities"
MANAGE = "/api/connections/reader"
SCENARIOS = {
    "paged-replay": "paging",
    "published-200": "paging",
    "conditional-page": "conditional",
    "published-304": "conditional",
    "published-400": "invalid-query",
    "published-401": "rotation",
    "published-403": "pause",
    "published-404": "workspace",
    "published-406": "version",
    "expired-cursor": "cursor",
    "published-410": "cursor",
    "budget-over": "budget",
    "published-429": "budget",
}
FEED_KEYS = {"workspace", "events", "cursor", "more"}
EVENT_KEYS = {"seq", "revision", "task", "actor", "at", "kind", "fields"}


def supported(case):
    return case["route"] == "GET " + FEED and case["actor"] == "reader-grant" and case["scenario"] in SCENARIOS


def needs_donor(case):
    return supported(case) and SCENARIOS[case["scenario"]] in {"cursor", "workspace"}


def read_http(port, path, headers):
    target = urlsplit(path)
    if target.scheme or target.netloc or target.path not in {FEED, CAPABILITIES} or target.fragment:
        raise ValueError("Reader fixture only reads local change endpoints")
    with closing(HTTPConnection("127.0.0.1", port, timeout=5)) as connection:
        connection.request("GET", path, headers={**headers, "Origin": f"http://127.0.0.1:{port}"})
        response = connection.getresponse()
        raw = response.read()
        summary = {"status": response.status, "readerEmptyBody": not raw}
        for name in ("ETag", "Content-Type", "Cache-Control", "Allow", "Location"):
            if (value := response.getheader(name)) is not None:
                summary[name] = value
        if raw and summary.get("Content-Type", "").startswith("application/json"):
            payload = refusals.sentence(response.status, json.loads(raw))
            if isinstance(payload, dict) and isinstance(payload.get("error"), str):
                summary["error"] = payload["error"]
        else:
            payload = {}
        return summary, payload, response.getheader("Set-Cookie")


def request_path(path=FEED, **query):
    return path + ("?" + urlencode(query) if query else "")


def proved(result, status, valid):
    summary, _, cookie = result
    summary["readerContract"] = summary["status"] == status and valid and not cookie
    return result


def cursor_number(page):
    cursor = page.get("cursor")
    if not isinstance(cursor, str):
        return None
    number = cursor.rsplit(".", 1)[-1]
    return int(number) if number.isascii() and number.isdecimal() else None


def feed_page(result, workspace):
    summary, page, cookie = result
    return (
        summary["status"] == 200 and not cookie and isinstance(page, dict)
        and page.keys() == FEED_KEYS and page["workspace"] == workspace
        and type(page["more"]) is bool and isinstance(page["cursor"], str)
        and page["cursor"].startswith(workspace + ".")
        and cursor_number(page) is not None
        and isinstance(page["events"], list)
        and all(isinstance(event, dict) and event.keys() == EVENT_KEYS for event in page["events"])
    )


def not_modified(initial, checked, workspace):
    initial_summary, _, _ = initial
    summary, body, _ = checked
    etag = initial_summary.get("ETag")
    return (feed_page(initial, workspace) and bool(etag) and
            summary.get("ETag") == etag and summary.get("readerEmptyBody") is True and body == {})


class ReaderFixture:
    def __init__(self, fixture, donor_factory=None, budget=1000, read=read_http):
        self.fixture = fixture
        self.donor_factory = donor_factory
        self.budget = budget
        self.read = read
        self.cached = {}
        self.donor = None

    @property
    def workspace(self):
        return self.fixture.session["X-Veritas-Workspace"]

    def owner(self, path, body):
        status, result, _ = self.fixture.call(path, body)
        return result if status["status"] == 200 and isinstance(result, dict) else None

    def manage(self, **body):
        return self.owner(MANAGE, {"workspace": self.workspace, "version": 1, **body})

    @contextmanager
    def grant(self):
        grant = self.manage(scope="changes.read")
        if not grant or not isinstance(grant.get("id"), str) or not isinstance(grant.get("code"), str):
            yield None, None
            return
        try:
            headers = {
                "X-Veritas-Reader": grant["code"],
                "X-Veritas-User": self.fixture.session["X-Veritas-User"],
                "X-Veritas-Workspace": self.workspace,
                "X-Veritas-Connection-Version": "1",
            }
            yield grant, headers
        finally:
            self.manage(disconnect=grant["id"])

    def get(self, headers, path=FEED, **query):
        return self.read(self.fixture.port, request_path(path, **query), headers)

    def current_page(self, headers, **query):
        result = self.get(headers, **query)
        return result[1] if feed_page(result, self.workspace) else None

    def paging(self, headers):
        start = self.current_page(headers, since=9_007_199_254_740_991)
        if start is None or start["events"] or start["more"]:
            return None
        first_task = self.fixture.create_task("Reader fixture first page")
        second_task = self.fixture.create_task("Reader fixture second page")
        current = self.fixture.actor_state(self.fixture.session)
        if first_task is None or second_task is None or not current:
            return None
        edit = self.owner("/api/tasks", {
            "workspace": self.workspace, "revision": current["revision"], "version": current["version"],
            "mutation": str(uuid4()), "task": first_task, "action": "edit",
            "patch": {"title": "Reader fixture changed title"},
        })
        if not edit:
            return None

        checkpoint = start["cursor"]
        first = self.get(headers, cursor=checkpoint, limit=1)
        replay = self.get(headers, cursor=checkpoint, limit=1)
        if not all(feed_page(page, self.workspace) for page in (first, replay)):
            return proved(first, 200, False)
        second = self.get(headers, cursor=first[1]["cursor"], limit=1)
        if not feed_page(second, self.workspace):
            return proved(first, 200, False)
        third = self.get(headers, cursor=second[1]["cursor"], limit=1)
        if not feed_page(third, self.workspace):
            return proved(first, 200, False)
        # A complete replay contains one ordered event per committed operation.
        pages = [first[1], second[1], third[1]]
        expected = [(first_task, "created"), (second_task, "created"), (first_task, "updated")]
        start_sequence = cursor_number(start)
        valid = first[1] == replay[1] and [p["more"] for p in pages] == [True, True, False]
        for index, (page, (task, kind)) in enumerate(zip(pages, expected, strict=True), 1):
            valid = valid and len(page["events"]) == 1
            if len(page["events"]) != 1:
                continue
            event = page["events"][0]
            valid = (valid and cursor_number(page) == start_sequence + index
                     and event["seq"] == start_sequence + index
                     and event["task"] == task and event["kind"] == kind
                     and event["actor"] == self.fixture.session["X-Veritas-User"])
        if len(pages[-1]["events"]) == 1:
            event = pages[-1]["events"][0]
            valid = valid and event["fields"] == ["title"] and event["revision"] == edit.get("revision")
        tail = self.current_page(headers, cursor=pages[-1]["cursor"], limit=1)
        return proved(first, 200, bool(valid and tail and tail["events"] == [] and
                                      tail["more"] is False and tail["cursor"] == pages[-1]["cursor"]))

    def conditional(self, headers):
        initial = self.get(headers, limit=1)
        tag = initial[0].get("ETag")
        if not tag:
            return proved(initial, 304, False)
        conditional = self.get({**headers, "If-None-Match": tag}, limit=1)
        return proved(conditional, 304, not_modified(initial, conditional, self.workspace))

    def foreign_projection(self):
        if self.donor is not None:
            return self.donor
        if self.donor_factory is None:
            return None
        fixture = self.donor_factory()
        fixture.start_owner()
        if not fixture.session:
            return None
        workspace = fixture.session["X-Veritas-Workspace"]
        if workspace == self.workspace:
            return None
        reply = self.read(fixture.port, request_path(limit=1), fixture.session)
        if not feed_page(reply, workspace):
            return None
        self.donor = workspace, reply[1]["cursor"]
        return self.donor

    def valid_then_guard(self, headers, case):
        if self.current_page(headers, limit=1) is None:
            return None
        if case == "workspace" or case == "cursor":
            foreign = self.foreign_projection()
            if not foreign:
                return None
            workspace, cursor = foreign
            if case == "workspace":
                result = self.get({**headers, "X-Veritas-Workspace": workspace})
                status = 404
            else:
                result = self.get(headers, cursor=cursor)
                status = 410
        elif case == "version":
            result = self.get({**headers, "X-Veritas-Connection-Version": "2"})
            status = 406
        else:
            result = self.get(headers, FEED + "?limit=1&limit=2")
            status = 400
        return proved(result, status, self.current_page(headers, limit=1) is not None)

    def lifecycle(self, grant, headers, case):
        if self.current_page(headers, limit=1) is None:
            return None
        if case == "rotation":
            rotated = self.manage(manage="rotate", id=grant["id"])
            if (not rotated or rotated.get("id") != grant["id"]
                    or not isinstance(rotated.get("code"), str) or rotated["code"] == grant["code"]):
                return None
            result = self.get(headers, limit=1)
            replacement = {**headers, "X-Veritas-Reader": rotated["code"]}
            return proved(result, 401, self.current_page(replacement, limit=1) is not None)
        paused = self.manage(manage="pause", id=grant["id"])
        if not paused or paused.get("reader", {}).get("paused") is not True:
            return None
        result = self.get(headers, limit=1)
        resumed = self.manage(manage="resume", id=grant["id"])
        return proved(result, 403, bool(resumed and resumed.get("reader", {}).get("paused") is False
                                         and self.current_page(headers, limit=1) is not None))

    def exhausted(self, grant, headers):
        initial = self.get(headers, limit=1)
        tag = initial[0].get("ETag")
        if not tag:
            return proved(initial, 429, False)
        cached = self.get({**headers, "If-None-Match": tag}, limit=1)
        cap, info, cap_cookie = self.get(headers, CAPABILITIES)
        if not (grant.get("remaining") == self.budget and self.budget >= 3
                and not_modified(initial, cached, self.workspace)
                and cap["status"] == 200 and not cap_cookie and info.get("caller") == ["changes.read"]):
            return proved(cap, 429, False)
        for _ in range(self.budget - 3):
            result = self.get(headers, limit=1)
            if not feed_page(result, self.workspace):
                return proved(result, 429, False)
        result = self.get(headers, limit=1)
        status = self.manage(manage="list")
        entries = status.get("readers", []) if status else []
        matching = [entry for entry in entries if entry.get("id") == grant["id"]]
        valid = (len(matching) == 1 and matching[0].get("remaining") == 0
                 and matching[0].get("spend") == 0 and "code" not in matching[0])
        return proved(result, 429, valid)

    def capture(self, case):
        if not supported(case):
            return None
        key = SCENARIOS[case["scenario"]]
        if key in self.cached:
            return self.cached[key]
        self.fixture.start_owner()
        if not self.fixture.session:
            return None
        with self.grant() as (grant, headers):
            if grant is None:
                return None
            if key == "paging":
                result = self.paging(headers)
            elif key == "conditional":
                result = self.conditional(headers)
            elif key == "budget":
                result = self.exhausted(grant, headers)
            elif key in {"rotation", "pause"}:
                result = self.lifecycle(grant, headers, key)
            else:
                result = self.valid_then_guard(headers, key)
        if result is not None:
            self.cached[key] = result
        return result
