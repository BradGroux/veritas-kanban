"""Fixture-backed board role and review version checks."""

from time import time
from uuid import uuid4

DEFAULT = "/api/defaultAgent"
RESTORE = "/api/restore-field"
REVIEWS = "/api/reviews"
SAVE = "/api/save"
WORKFLOWS = "/api/workflow/runs"
EDITORS = {"admin", "member"}
RESTRICTED = {"reviewer", "viewer"}
PEERS = EDITORS | RESTRICTED
ALL_ROLES = PEERS | {"owner"}
OPINION = {
    "recommendation": "Keep the reviewed option",
    "alternative": "Hold the result",
    "evidence": "Fictional review notes",
    "reconsider": "When the fixture changes",
}


def requires_dispatcher(case):
    return case["route"] == "POST " + DEFAULT and case["scenario"] == "valid" and case["actor"] in ALL_ROLES


def supported(case):
    route, actor, scene = case["route"], case["actor"], case["scenario"]
    if route == "POST " + REVIEWS:
        return actor == "viewer" and scene == "valid" or actor == "owner" and scene in {"missing-version", "unknown-version"}
    if scene != "valid":
        return False
    return (
        requires_dispatcher(case) or route == "POST " + RESTORE and actor in ALL_ROLES
        or route == "POST " + SAVE and actor in ALL_ROLES
        or route == "POST " + WORKFLOWS and actor in ALL_ROLES
    )


def proved(result, expected, effect):
    summary, _, cookie = result
    summary["boardContract"] = summary["status"] == expected and bool(effect) and not cookie
    return result


def task_in(state, identifier):
    if not state:
        return None
    return next((row for row in state["shared"]["tasks"] if row["id"] == identifier), None)


class BoardFixture:
    def __init__(self, fixture):
        self.fixture = fixture

    @property
    def owner(self):
        return self.fixture.session

    @property
    def workspace(self):
        return self.owner["X-Veritas-Workspace"]

    def request(self, route, body, headers=None):
        return self.fixture.call(route, body, headers)

    def success(self, route, body, headers=None):
        summary, payload, _ = self.request(route, body, headers)
        return payload if summary["status"] == 200 else None

    def state(self, headers=None):
        return self.fixture.actor_state(self.owner if headers is None else headers)

    def base(self, state):
        return {"workspace": self.workspace, "revision": state["revision"],
                "version": state["version"], "mutation": str(uuid4())}

    def save(self, state, **fields):
        return {**self.base(state), "name": state["accounts"][state["slot"]]["name"],
                "data": {**state["shared"], **state["prefs"], **fields}}

    def history(self, task):
        return self.success("/api/history", {"workspace": self.workspace, "task": task})

    def record(self, task, route, **fields):
        state = self.state()
        if state is None:
            return None
        return self.success(route, {**self.base(state), "task": task, **fields})

    def default_agent(self, headers):
        calls = getattr(self.fixture, "dispatch_count", None)
        owner = self.state()
        if not callable(calls) or not owner or "Veritas" not in owner.get("engines", []):
            return None
        prior_calls = calls()
        before = self.state(headers)
        if not before or before["prefs"].get("defaultAgent") == "Veritas":
            return None
        fields = {"revision": owner["revision"], "version": owner["version"], "engine": "Veritas"}
        if headers == self.owner:
            result = self.request(DEFAULT, fields)
            updated = self.state()
            return proved(result, 200, updated["prefs"].get("defaultAgent") == "Veritas"
                          and updated["version"] == owner["version"] + 1 and calls() == prior_calls)
        accepted = self.success(DEFAULT, fields)
        control = self.state()
        if (accepted is None or not control or control["prefs"].get("defaultAgent") != "Veritas"
                or control["version"] != owner["version"] + 1):
            return None
        result = self.request(DEFAULT, {**fields, "revision": before["revision"], "version": before["version"]}, headers)
        return proved(result, 403, self.state(headers) == before and self.state() == control and calls() == prior_calls)

    def restore_title(self, role, headers):
        original = "Original restore fixture title for " + role
        current = "Edited restore fixture title for " + role
        task = self.fixture.create_task(original)
        if task is None or self.record(task, "/api/tasks", action="edit", patch={"title": current}) is None:
            return None
        history = self.history(task)
        state = self.state(headers)
        before = task_in(self.state(), task)
        if not history or not state or not before or before["title"] != current:
            return None
        candidate = [row for row in history["rows"] if row.get("delta", {}).get("title") == [original, current]]
        if len(candidate) != 1:
            return None
        restore = {"seq": candidate[0]["seq"], "field": "title"}
        result = self.request(RESTORE, {**self.base(state), "task": task, **restore}, headers)
        if role in RESTRICTED:
            unchanged = (task_in(self.state(), task) == before and self.history(task) == history
                         and self.state(headers) == state)
            control = self.record(task, RESTORE, **restore)
            restored = task_in(self.state(), task)
            return proved(result, 403, unchanged and control is not None and restored == {**before, "title": original})
        after = task_in(self.state(), task)
        saved_history = self.history(task)
        revision = result[1].get("revision") if isinstance(result[1], dict) else None
        rows = saved_history["rows"] if saved_history else []
        return proved(result, 200, after == {**before, "title": original} and bool(rows)
                      and rows[0].get("revision") == revision
                      and rows[0].get("actor") == headers["X-Veritas-User"]
                      and rows[0].get("delta", {}).get("title") == [current, original]
                      and rows[1:] == history["rows"])

    def review_version(self, scene):
        task = self.fixture.create_task("Review version fixture " + scene)
        if task is None:
            return None
        fields = {"workspace": self.workspace, "task": task, "command": "read"}
        control = {**fields, "apiVersion": 1}
        before = self.success(REVIEWS, control)
        board = self.state()
        if before is None or not board:
            return None
        invalid = {**fields, "apiVersion": 2} if scene == "unknown-version" else fields
        result = self.request(REVIEWS, invalid)
        return proved(result, 409, self.success(REVIEWS, control) == before and self.state() == board)

    def read_review(self, headers):
        task = self.fixture.create_task("Private round role fixture")
        lead = self.fixture.join_role("target-board-review-lead")
        seats = [self.fixture.join_role("target-board-seat-" + str(index)) for index in range(3)]
        if task is None or not lead or not all(seats):
            return None
        assigned = self.record(task, "/api/assignments", action="assign", patch={
            "owner": self.owner["X-Veritas-User"], "reviewer": lead["X-Veritas-User"],
        })
        state = self.state(lead)
        if assigned is None or not state:
            return None
        fields = {"workspace": self.workspace, "task": task, "apiVersion": 1}
        opened = self.success(REVIEWS, {
            **fields, "command": "open", "mode": "choice", "revision": state["revision"],
            "previous": None, "question": "Which fictional outcome should the fixture keep?",
            "deadline": int(time() * 1000) + 120_000, "starting": OPINION,
            "seats": [seat["X-Veritas-User"] for seat in seats],
        }, lead)
        if not opened or not opened.get("id"):
            return None
        body = {**fields, "command": "read", "id": opened["id"]}
        before = self.success(REVIEWS, body, lead)
        if not before or before.get("id") != opened["id"]:
            return None
        result = self.request(REVIEWS, body, headers)
        return proved(result, 403, self.success(REVIEWS, body, lead) == before)

    def save_by_role(self, role, headers):
        if role == "reviewer":
            return self.reviewer_save(headers)
        task = self.fixture.create_task("Editable task for " + role)
        state = self.state(headers)
        if task is None or not state or not task_in(state, task):
            return None
        if role == "viewer":
            dark = not state["prefs"].get("dark")
            result = self.request(SAVE, self.save(state, dark=dark), headers)
            after = self.state(headers)
            return proved(result, 200, after["prefs"].get("dark") is dark
                          and after["shared"] == state["shared"]
                          and after["version"] == state["version"] + 1)
        title = "Edited by " + role
        tasks = [{**row, "title": title} if row["id"] == task else row for row in state["shared"]["tasks"]]
        result = self.request(SAVE, self.save(state, tasks=tasks), headers)
        after = self.state()
        return proved(result, 200, task_in(after, task).get("title") == title
                      and after["revision"] == state["revision"] + 1)

    def reviewer_save(self, headers):
        task = self.fixture.create_task("Fictional review comment fixture")
        if task is None or self.record(task, "/api/assignments", action="assign", patch={
            "owner": self.owner["X-Veritas-User"], "reviewer": headers["X-Veritas-User"],
        }) is None:
            return None
        state = self.state(headers)
        original = task_in(state, task)
        if not original or original.get("reviewer") != state["slot"]:
            return None
        row = [state["slot"], "Fictional comment from the assigned reviewer", "Fixture clock", "comment"]
        updated = {**original, "events": [*original["events"], row]}
        board = state["shared"]
        tasks = [updated if item["id"] == task else item for item in board["tasks"]]
        result = self.request(SAVE, self.save(state, tasks=tasks), headers)
        after = self.state()
        return proved(result, 200, bool(after and after["shared"] == {**board, "tasks": tasks}
                                        and after["revision"] == state["revision"] + 1
                                        and result[1].get("revision") == after["revision"]))

    def schedule(self, role, headers):
        task = self.fixture.create_task("Fixture workflow source for " + role)
        state = self.state()
        if task is None or not state:
            return None
        identifier = str(uuid4())
        workflow = {"id": identifier, "archived": False, "editions": [{
            "name": "Fictional scheduled fixture", "edition": 1, "trigger": "manual",
            "steps": [{"kind": "result", "label": "Recorded fixture outcome", "field": "title"}],
        }]}
        workflows = [*state["shared"].get("workflows", []), workflow]
        if self.success(SAVE, self.save(state, workflows=workflows)) is None:
            return None
        selection = {"workspace": self.workspace, "workflow": identifier}
        body = {**selection, "action": "schedule", "id": str(uuid4()), "edition": 1,
                "due": int(time() * 1000) + 900_000, "project": 0,
                "event": {"title": "Fictional review input", "units": 0, "ready": True}}
        listing = {**selection, "action": "list"}
        if role in RESTRICTED:
            accepted = self.success(WORKFLOWS, body)
            before = self.success(WORKFLOWS, listing)
            if not accepted or accepted.get("status") != "scheduled" or not isinstance(before, list) or len(before) != 1:
                return None
            result = self.request(WORKFLOWS, {**body, "id": str(uuid4())}, headers)
            read, _, cookie = self.request(WORKFLOWS, listing, headers)
            return proved(result, 403, read["status"] == 403 and not cookie and self.success(WORKFLOWS, listing) == before)
        result = self.request(WORKFLOWS, body, headers)
        saved = self.success(WORKFLOWS, listing)
        return proved(result, 200, isinstance(saved, list) and len(saved) == 1
                      and result[1] == saved[0] and saved[0].get("actor") == headers["X-Veritas-User"]
                      and saved[0].get("id") == body["id"] and saved[0].get("status") == "scheduled")

    def capture(self, case):
        if not supported(case):
            return None
        self.fixture.start_owner()
        if not self.owner:
            return None
        actor, scene = case["actor"], case["scenario"]
        headers = self.fixture.join_role(actor)
        if not headers:
            return None
        path = case["route"].removeprefix("POST ")
        if path == DEFAULT:
            return self.default_agent(headers)
        if path == RESTORE:
            return self.restore_title(actor, headers)
        if path == REVIEWS:
            return self.read_review(headers) if scene == "valid" else self.review_version(scene)
        if path == SAVE:
            return self.save_by_role(actor, headers)
        return self.schedule(actor, headers)
