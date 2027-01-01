"""Action-specific authorization checks against disposable workspace records."""

from base64 import b64encode
from time import monotonic, sleep, time
from uuid import uuid4

EDITOR_ROLES = {"admin", "member"}
PEER_ROLES = EDITOR_ROLES | {"reviewer", "viewer"}
TASK_READS = {"/api/tasks", "/api/assignments", "/api/links"}
ROLE_ONLY = {"/api/migration-receipt", "/api/native/jobs"}
PROVIDER_ROLE_ONLY = {"/api/agent", "/api/agent/attempts", "/api/agent/capacity", "/api/agent/handoff"}
PROVIDER_PEER_SCOPES = {"/api/agent/controls", "/api/agent/launch", "/api/agent/status", "/api/defaultAgent", "/api/squad"}
ALL_PEER_SCOPES = {
    "/api/recordings", "/api/restore-field", "/api/save-inbox",
    "/api/workflow/runs", "/api/workspace",
}
FIXTURE_CLIP = b64encode(b"\x00\x00\x00\x14ftypisom scoped fixture bytes").decode()
OPINION = {
    "recommendation": "Choose the reviewed option",
    "alternative": "Defer",
    "evidence": "Fixture evidence",
    "reconsider": "After the next review",
}


def requires_dispatcher(case):
    path = case["route"].removeprefix("POST ")
    role, scenario = case["actor"], case["scenario"]
    if scenario == "role-denied":
        return role in PEER_ROLES and path in PROVIDER_ROLE_ONLY
    if scenario != "scoped-denied":
        return False
    if path == "/api/agent/cancel":
        return role in PEER_ROLES | {"owner"}
    if path == "/api/save":
        return role in EDITOR_ROLES
    return role in PEER_ROLES and path in PROVIDER_PEER_SCOPES


def supported(case):
    if requires_dispatcher(case):
        return True
    path = case["route"].removeprefix("POST ")
    role, scenario = case["actor"], case["scenario"]
    if scenario == "valid":
        return role == "owner" and path == "/api/migration-receipt"
    if scenario == "role-denied":
        return role in PEER_ROLES and path in ROLE_ONLY
    if scenario != "scoped-denied":
        return False
    if path in ALL_PEER_SCOPES:
        return role in PEER_ROLES
    if path in TASK_READS:
        return role in EDITOR_ROLES
    if path in {"/api/reviews", "/api/room"}:
        return role in {"admin", "member", "reviewer"}
    return path == "/api/save" and role in {"reviewer", "viewer"}


class ScopedRoles:
    def __init__(self, fixture):
        self.fixture = fixture
        self.archive_project = None
        self.migration = None
        self.private_notice = None
        self.restore_source = None
        self.review = None
        self.workflow = None
        self.provider_attempt = None
        self.provider_default = False

    @property
    def owner(self):
        return self.fixture.session

    @property
    def workspace(self):
        return self.owner["X-Veritas-Workspace"]

    def request(self, path, body, headers=None):
        return self.fixture.call(path, body, headers)

    def read(self, headers=None):
        return self.fixture.actor_state(headers or self.owner)

    def success(self, path, body, headers=None):
        reply, payload, _ = self.request(path, body, headers)
        return payload if reply["status"] == 200 else None

    def counters(self, headers=None):
        state = self.read(headers)
        if not state:
            return None
        return {"workspace": self.workspace, "mutation": str(uuid4()),
                "revision": state["revision"], "version": state["version"]}

    def write(self, path, body, headers=None):
        base = self.counters(headers)
        return self.success(path, {**base, **body}, headers) if base else None

    def save(self, state, headers, **board_fields):
        return {
            "workspace": self.workspace, "revision": state["revision"],
            "version": state["version"], "mutation": str(uuid4()),
            "name": state["accounts"][state["slot"]]["name"],
            "data": {**state["shared"], **state["prefs"], **board_fields},
        }

    @staticmethod
    def task_from(state, task):
        if not state or not isinstance(state.get("shared"), dict):
            return {}
        return next((row for row in state["shared"]["tasks"] if row["id"] == task), {})

    @staticmethod
    def verified(result, expected, unchanged):
        reply, _, _ = result
        reply["scopedRole"] = reply["status"] == expected and unchanged
        return result

    def archived_task_denial(self, path, role, headers):
        task = self.fixture.create_task("Scoped task " + role + " " + path.removeprefix("/api/"))
        if task is None:
            return None
        body = {"workspace": self.workspace, "task": task, "action": "list"}
        if path == "/api/room":
            body["project"] = 0
        if path == "/api/recordings":
            clip = self.success(path, {
                **body, "action": "save", "type": "video/mp4", "data": FIXTURE_CLIP,
            })
            if not clip or not clip.get("id"):
                return None
            body = {**body, "action": "play", "id": clip["id"]}
        baseline = self.success(path, body, headers)
        if baseline is None:
            return None
        if path == "/api/recordings" and baseline.get("data") != FIXTURE_CLIP:
            return None
        if self.write("/api/workspace", {"action": "archive", "task": task}) is None:
            return None
        result = self.request(path, body, headers)
        current = self.task_from(self.read(), task)
        return self.verified(result, 404, current.get("bin") == "archive")

    def readonly_recording(self, headers):
        task = self.fixture.create_task("Read-only recording scope")
        if task is None:
            return None
        base = {"workspace": self.workspace, "task": task}
        clip = self.success("/api/recordings", {
            **base, "action": "save", "type": "video/mp4", "data": FIXTURE_CLIP,
        })
        if not clip or not clip.get("id"):
            return None
        media = {**base, "id": clip["id"]}
        if self.success("/api/recordings", {**media, "action": "play"}, headers) is None:
            return None
        result = self.request("/api/recordings", {**media, "action": "unlink"}, headers)
        retained = self.success("/api/recordings", {**media, "action": "play"}, headers)
        return self.verified(result, 403, bool(retained and retained.get("data") == FIXTURE_CLIP))

    def migration_denial(self, headers):
        if self.migration is None:
            task = self.fixture.create_task("Receipt scope")
            body = self.counters()
            if task is None or not body:
                return None
            result = self.success("/api/tasks", {
                **body, "task": task, "action": "edit", "patch": {"title": "Saved receipt scope"},
            })
            if result is None:
                return None
            self.migration = ({"workspace": self.workspace, "mutation": body["mutation"]}, result["revision"])
        body, revision = self.migration
        positive = self.success("/api/migration-receipt", body)
        if positive != {"receipt": {"revision": revision}}:
            return None
        result = self.request("/api/migration-receipt", body, headers)
        if headers == self.owner:
            return self.verified(result, 200, result[1] == positive and not result[2])
        return self.verified(result, 403, self.success("/api/migration-receipt", body) == positive)

    def worker_management_denial(self, headers):
        body = {"workspace": self.workspace, "version": 1,
                "command": {"action": "capabilities", "kind": "builtin"}}
        if self.success("/api/native/jobs", body) is None:
            return None
        return self.verified(self.request("/api/native/jobs", body, headers), 403, True)

    def prepare_provider_attempt(self):
        if self.provider_attempt is not None:
            return self.provider_attempt
        # The collector exposes this only for a loopback model that returns an
        # inert error. Never submit the positive control on the regular host.
        calls = getattr(self.fixture, "dispatch_count", None)
        if not callable(calls) or calls() != 0:
            return None
        task = self.fixture.create_task("Private provider scope fixture")
        state = self.read()
        if task is None or not state or "Veritas" not in state.get("engines", []):
            return None
        thread = str(uuid4())
        chat = {"id": thread, "project": 0, "task": task,
                "title": "Private fixture conversation", "messages": []}
        chats = [*state["prefs"].get("chats", []), chat]
        if self.success("/api/save", self.save(state, self.owner, chats=chats)) is None:
            return None
        preview = self.success("/api/agent/controls", {"action": "preview", "engine": "Veritas"})
        if preview is None or "revision" not in preview:
            return None
        launch = {"requestId": str(uuid4()), "threadId": thread, "task": task,
                  "engine": "Veritas", "mode": "start", "previewRevision": preview["revision"],
                  "messages": [{"role": "user", "content": "Fictional private scope check"}]}
        if isinstance(preview.get("providerRevision"), str):
            launch["providerRevision"] = preview["providerRevision"]
        response, admitted, _ = self.request("/api/agent/launch", launch)
        if response["status"] not in {200, 201} or not all(
            isinstance(admitted.get(key), str) for key in ("queueId", "attemptId")
        ):
            return None
        ticket = {key: launch[key] for key in ("requestId", "threadId")}
        ticket.update({key: admitted[key] for key in ("queueId", "attemptId")})
        deadline = monotonic() + 5
        while monotonic() < deadline:
            receipt = self.success("/api/agent/status", ticket)
            if not receipt:
                return None
            if receipt.get("status") not in {"queued", "running"}:
                if (calls() != 1 or receipt.get("attemptId") != ticket["attemptId"]
                        or receipt.get("status") != "failed" or receipt.get("reply")):
                    return None
                self.provider_attempt = (task, launch, ticket, receipt)
                return self.provider_attempt
            sleep(0.025)
        return None

    def provider_preference_denial(self, path, headers):
        owner_state = self.read()
        if not owner_state or "Veritas" not in owner_state.get("engines", []):
            return None
        if not self.provider_default:
            body = {"revision": owner_state["revision"], "version": owner_state["version"], "engine": "Veritas"}
            if self.success("/api/defaultAgent", body) is None:
                return None
            owner_state = self.read()
            if not owner_state or owner_state["prefs"].get("defaultAgent") != "Veritas":
                return None
            self.provider_default = True
        state = self.read(headers)
        if not state or state["prefs"].get("defaultAgent") is not None:
            return None
        if path == "/api/save":
            if self.success(path, self.save(state, headers), headers) is None:
                return None
            state = self.read(headers)
            if not state or state["prefs"].get("defaultAgent") is not None:
                return None
            body = self.save(state, headers, defaultAgent="Veritas")
        else:
            body = {"revision": state["revision"], "version": state["version"], "engine": "Veritas"}
        reply = self.request(path, body, headers)
        after = self.read(headers)
        owner_after = self.read()
        return reply, bool(after and owner_after
                           and after["prefs"] == state["prefs"] and after["version"] == state["version"]
                           and owner_after["prefs"] == owner_state["prefs"]
                           and owner_after["version"] == owner_state["version"]
                           and owner_after["revision"] == owner_state["revision"])

    def provider_denial(self, path, role, headers):
        prepared = self.prepare_provider_attempt()
        if not prepared:
            return None
        task, launch, ticket, receipt = prepared
        calls = self.fixture.dispatch_count
        expected, scoped = 403, True
        if path in {"/api/defaultAgent", "/api/save"}:
            preference = self.provider_preference_denial(path, headers)
            if preference is None:
                return None
            result, scoped = preference
        elif path == "/api/squad":
            body = {"project": -1}
            baseline = self.success(path, body)
            if not isinstance(baseline, list) or not any(
                row.get("attemptId") == ticket["attemptId"] for row in baseline
            ):
                return None
            result = self.request(path, body, headers)
            expected, scoped = 200, result[1] == [] and self.success(path, body) == baseline
        else:
            baseline = None
            if path in {"/api/agent", "/api/agent/launch"}:
                body = {**launch, "requestId": str(uuid4())}
            elif path == "/api/agent/controls":
                body = {"action": "preview", "engine": "Veritas"}
                baseline = self.success(path, body)
                if baseline is None:
                    return None
            elif path == "/api/agent/handoff":
                body = {"action": "request", "task": task, "session": "0" * 10}
            elif path == "/api/agent/attempts":
                body = {"task": task}
                baseline = self.success(path, body)
                if not baseline or not baseline.get("items"):
                    return None
            elif path == "/api/agent/capacity":
                body = {}
                baseline = self.success(path, body)
                if baseline is None:
                    return None
            else:
                body = ticket if role != "owner" else {**ticket, "attemptId": str(uuid4())}
                expected = 404 if role == "owner" else 403
            result = self.request(path, body, headers)
            scoped = baseline is None or self.success(path, body) == baseline
        retained = self.success("/api/agent/status", ticket)
        return self.verified(result, expected, scoped and retained == receipt and calls() == 1)

    def history_denial(self, role, headers):
        if self.restore_source is None:
            source = self.fixture.create_task("Restore source title")
            if source is None or self.write("/api/tasks", {
                "action": "edit", "task": source, "patch": {"title": "Current source title"},
            }) is None:
                return None
            history = self.success("/api/history", {"workspace": self.workspace, "task": source})
            candidates = [row for row in history.get("rows", [])
                          if row.get("delta", {}).get("title") == ["Restore source title", "Current source title"]] if history else []
            if len(candidates) != 1:
                return None
            self.restore_source = (source, candidates[0]["seq"])
        source, seq = self.restore_source
        target = self.fixture.create_task("Other restoration target") if role in EDITOR_ROLES else source
        base = self.counters(headers)
        if target is None or not base:
            return None
        before = self.task_from(self.read(), target)
        if not before:
            return None
        result = self.request("/api/restore-field", {
            **base, "task": target, "seq": seq, "field": "title",
        }, headers)
        return self.verified(result, 400 if role in EDITOR_ROLES else 403,
                             self.task_from(self.read(), target) == before)

    def review_denial(self, headers):
        if self.review is None:
            task = self.fixture.create_task("Independent review scope")
            lead = self.fixture.join_role("target-review-lead")
            seats = [self.fixture.join_role("target-review-seat-" + str(index)) for index in range(3)]
            if task is None or not lead or not all(seats):
                return None
            if self.write("/api/assignments", {
                "action": "assign", "task": task, "patch": {
                    "owner": self.owner["X-Veritas-User"], "reviewer": lead["X-Veritas-User"],
                },
            }) is None:
                return None
            state = self.read(lead)
            if not state:
                return None
            body = {"workspace": self.workspace, "apiVersion": 1, "task": task}
            opened = self.success("/api/reviews", {
                **body, "command": "open", "mode": "choice", "revision": state["revision"],
                "previous": None, "question": "Which result should the fixture keep?",
                "deadline": int(time() * 1000) + 120_000, "starting": OPINION,
                "seats": [seat["X-Veritas-User"] for seat in seats],
            }, lead)
            if not opened or not opened.get("id"):
                return None
            self.review = (body, opened["id"], lead)
        body, identifier, lead = self.review
        result = self.request("/api/reviews", {**body, "command": "submit", "id": identifier, "body": OPINION}, headers)
        current = self.success("/api/reviews", {**body, "command": "read"}, lead)
        return self.verified(result, 403, bool(current and current.get("id") == identifier and not current.get("replies")))

    def inbox_denial(self, headers):
        if self.private_notice is None:
            task = self.fixture.create_task("Task with a private notice")
            sender = self.fixture.join_role("target-inbox-sender")
            if task is None or not sender:
                return None
            body = {"workspace": self.workspace, "task": task, "project": 0, "action": "send",
                    "request": str(uuid4()), "body": "Please check this @route-fixture"}
            if self.success("/api/room", body, sender) is None:
                return None
            self.private_notice = task
        task = self.private_notice
        owner = self.read()
        peer = self.read(headers)
        if not owner or not peer or not any(
            notice.get("task") == task and notice.get("reason") == "mention"
            for notice in owner["prefs"].get("notices", [])
        ) or any(notice.get("task") == task for notice in peer["prefs"].get("notices", [])):
            return None
        result = self.request("/api/save-inbox", {
            "workspace": self.workspace, "version": peer["version"], "alerts": [task],
        }, headers)
        saved = self.read(headers)
        return self.verified(result, 200, bool(saved and task not in saved["prefs"].get("alerts", [])))

    def scheduled_denial(self, role, headers):
        if self.workflow is None:
            if self.fixture.create_task("Scheduled workflow scope") is None:
                return None
            state = self.read()
            if not state:
                return None
            identifier = str(uuid4())
            workflow = {
                "id": identifier, "archived": False, "editions": [{
                    "name": "Scope fixture workflow", "edition": 1, "trigger": "manual",
                    "steps": [{"kind": "approval", "label": "Scope fixture owner", "next": 1},
                              {"kind": "result", "label": "Confirmed", "field": "title"}],
                }],
            }
            workflows = [*state["shared"].get("workflows", []), workflow]
            if self.success("/api/save", self.save(state, self.owner, workflows=workflows)) is None:
                return None
            run = self.success("/api/workflow/runs", {
                "workspace": self.workspace, "action": "schedule", "id": str(uuid4()),
                "workflow": identifier, "edition": 1, "due": int(time() * 1000) + 900_000,
                "project": 0, "approver": self.owner["X-Veritas-User"],
                "event": {"title": "Fictional approval fixture", "units": 0, "ready": True},
            })
            if not run or run.get("status") != "scheduled":
                return None
            self.workflow = (identifier, run)
        workflow, run = self.workflow
        result = self.request("/api/workflow/runs", {
            "workspace": self.workspace, "action": "approve" if role == "admin" else "cancel",
            "id": run["id"], "revision": run["revision"],
        }, headers)
        current = self.success("/api/workflow/runs", {
            "workspace": self.workspace, "action": "list", "workflow": workflow,
        })
        return self.verified(result, 404 if role == "member" else 403, bool(current and any(
            row.get("id") == run["id"] and row.get("status") == "scheduled" and
            row.get("revision") == run["revision"] for row in current
        )))

    def board_denial(self, path, role, headers):
        if role in EDITOR_ROLES:
            if self.archive_project is None:
                if self.fixture.create_task("Archived project scope anchor") is None:
                    return None
                prior = self.read()
                if not prior:
                    return None
                projects = prior["shared"]["projects"]
                index = len(projects)
                if self.write("/api/workspace", {
                    "action": "replace", "resource": "projects",
                    "patch": {"projects": [*projects, "Archived scope fixture"]},
                }) is None or self.write("/api/workspace", {
                    "action": "create", "project": index, "title": "Task in archived project",
                }) is None:
                    return None
                state = self.read()
                candidates = [] if not state else [
                    row["id"] for row in state["shared"]["tasks"] if row["p"] == index
                ]
                if len(candidates) != 1 or self.write("/api/workspace", {
                    "action": "replace", "resource": "projects",
                    "patch": {"archived": [*prior["shared"].get("archived", []), index]},
                }) is None:
                    return None
                self.archive_project = candidates[0]
            task = self.archive_project
            action = {"task": task, "action": "archive"}
            expected = 404
        else:
            task = self.fixture.create_task("Restricted edit scope")
            if task is None:
                return None
            action = {"task": task, "action": "archive"}
            expected = 403
        state = self.read(headers)
        before = self.task_from(state, task)
        if not before:
            # Archived projects can be omitted from a peer projection.
            before = self.task_from(self.read(), task)
        if not state or not before:
            return None
        if path == "/api/save":
            tasks = [{**row, "title": "Denied title edit"} if row["id"] == task else row
                     for row in state["shared"]["tasks"]]
            body = self.save(state, headers, tasks=tasks)
        else:
            body = {"workspace": self.workspace, "revision": state["revision"],
                    "version": state["version"], "mutation": str(uuid4()), **action}
        result = self.request(path, body, headers)
        return self.verified(result, expected, self.task_from(self.read(), task) == before)

    def exercise(self, case):
        if not supported(case):
            return None
        self.fixture.start_owner()
        if not self.owner:
            return None
        role = case["actor"]
        path = case["route"].removeprefix("POST ")
        headers = self.fixture.join_role(role)
        if not headers:
            return None
        if requires_dispatcher(case):
            return self.provider_denial(path, role, headers)
        if path in TASK_READS | {"/api/room", "/api/recordings"}:
            if path == "/api/recordings" and role == "viewer":
                return self.readonly_recording(headers)
            return self.archived_task_denial(path, role, headers)
        if path == "/api/migration-receipt":
            return self.migration_denial(headers)
        if path == "/api/native/jobs":
            return self.worker_management_denial(headers)
        if path == "/api/restore-field":
            return self.history_denial(role, headers)
        if path == "/api/reviews":
            return self.review_denial(headers)
        if path == "/api/save-inbox":
            return self.inbox_denial(headers)
        if path == "/api/workflow/runs":
            return self.scheduled_denial(role, headers)
        return self.board_denial(path, role, headers)
