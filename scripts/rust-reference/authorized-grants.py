"""Issued fixture grants for the authorized route collector."""

from base64 import b64encode
from hashlib import sha256
from hmac import compare_digest, digest
import json
import re
from pathlib import Path
import secrets
from shlex import quote
from time import time
from uuid import uuid4

CALLER = "/api/connections/caller"
NAMED = CALLER + "/v1/"
WORKER = "/api/connections/worker"
NATIVE = "/api/native/worker"
REVIEWER = "/api/connections/reviewer"
MACHINE_ACTORS = {"caller-grant", "worker-grant", "reviewer-grant"}
RECEIPT_ACTIONS = {"status", "decision", "cancel", "history"}
ATTACHMENTS = {"attachment", "attachment.link", "attachment.download"}
PROPOSALS = {
    "project.summary", "task.create", "task.update", "prd.generate", "brief.review",
    "demo.record", "quorum.request", "guide.generate", "workflow.start",
}
SAFE_POSITIVE = {
    "discover", "testReceipt", *RECEIPT_ACTIONS, "project.summary", "task.create",
    "task.update", "next", "ack", *ATTACHMENTS,
}
CALLER_FAILURES = {
    "published-400": 400, "published-401": 401, "published-403": 403, "published-404": 404,
}
SCOPED_BOUNDARIES = {
    "foreign-workspace", "mixed-browser-credential", "foreign-origin", "no-origin",
    "untrusted-forwarding", "wrong-mime", "revoked-or-expired", "unknown-version",
    "missing-version", "extra-body-version", "unknown-path-version",
}
WRONG_WORKSPACE = "00000000-0000-4000-8000-000000000001"
REVIEW_OUTPUT = "Private fixture result that stays outside the review packet"
TASK_TITLE = "Route machine fixture task"
FILE_NAME = "route-machine-fixture.txt"
FILE_BYTES = b64encode(b"Approved disposable caller fixture file").decode()
BRIEF_FIELDS = (
    "audience", "problem", "promise", "exclusions", "evidence", "baseline",
    "limits", "deadline", "failure", "question", "answerer", "cost", "impact",
    "alternatives", "recovery", "data", "load", "dependencies", "compatibility", "rollback",
)


def machine_path(path):
    return path in {CALLER, WORKER, REVIEWER, NATIVE} or path.startswith(NAMED)


def operation(path):
    return "discover" if path == CALLER else path.removeprefix(NAMED).split("/", 1)[0]


def collectible(case, path):
    actor, scene = case["actor"], case["scenario"]
    if not machine_path(path) or actor not in MACHINE_ACTORS | {"owner"}:
        return False
    if actor == "owner":
        return scene == "wrong-credential-class"
    if case["category"] == "method":
        return True
    if scene == "published-default":
        return path.startswith(NAMED)
    if scene in CALLER_FAILURES:
        return path == CALLER
    if scene in SCOPED_BOUNDARIES:
        return True
    if scene in {"valid", "published-200"}:
        return path in {WORKER, REVIEWER} or operation(path) in SAFE_POSITIVE
    return False


def status_contract(case):
    scene = case["scenario"]
    path = case["route"].split(" ", 1)[1]
    if scene == "published-default":
        return 404
    if scene in CALLER_FAILURES:
        return CALLER_FAILURES[scene]
    if case["category"] == "method" or scene in {
        "foreign-origin", "untrusted-forwarding", "mixed-browser-credential", "no-origin",
        "unknown-path-version", "unknown-version", "missing-version",
    }:
        return 403
    if scene == "wrong-credential-class":
        return 403 if path in {REVIEWER, WORKER} else 401
    if scene in {"wrong-mime", "extra-body-version"}:
        return 400
    if scene == "foreign-workspace":
        return 404
    if scene == "revoked-or-expired":
        return 403 if path in {REVIEWER, WORKER, NATIVE} else 401
    return None


def registry_launcher(directory, name, executable):
    launcher = directory / (name + "-reviewer-launch")
    registry = directory / (name + "-reviewers.json")
    launcher.write_text("#!/bin/sh\n" +
                        f"VERITAS_REVIEWERS={quote(str(registry))}\n" +
                        "export VERITAS_REVIEWERS\n" +
                        f'exec {quote(str(executable))} "$@"\n')
    launcher.chmod(0o700)
    return launcher, registry


class MachineGrants:
    def __init__(self, fixture, registry):
        self.fixture = fixture
        self.registry: Path | None = registry
        self.active = {}
        self.invalidated = set()
        self.worker = None
        self.native = None
        self.reviewer = None
        self.attachment = None

    @property
    def workspace(self):
        return self.fixture.session["X-Veritas-Workspace"]

    def manage(self, command, **fields):
        reply, payload, _ = self.fixture.call("/api/connections/owner", {
            "workspace": self.workspace, "version": 1, "command": command, **fields,
        })
        return payload if reply["status"] == 200 else None

    def caller(self, path, code, body):
        reply, payload, _ = self.fixture.call(path, body, {"X-Veritas-Caller": code})
        return payload if reply["status"] == 200 else None

    def grant(self, action="project.summary", fields=("revision",), paused=False, partition=None, maximum=40, **extra):
        name = (action, paused, partition, maximum)
        if name in self.active:
            return self.active[name]
        policy = {
            "caller": "Route machine fixture", "project": "0", "edition": "1",
            "action": action, "fields": list(fields), "approval": action != "project.summary",
            "maxRequests": maximum, "maxConcurrent": 1, "maxMillis": 15000,
            "maxCents": 0, "expires": int(time() * 1000) + 300_000,
        }
        if self.fixture.create_task(TASK_TITLE) is None:
            return None
        grant = self.manage("create", policy=policy, **extra)
        if not grant or not isinstance(grant.get("code"), str) or not isinstance(grant.get("grantId"), str):
            return None
        if not paused and self.manage("resume", grantId=grant["grantId"]) is None:
            return None
        self.active[name] = grant
        return grant

    def revoke(self, grant):
        identifier = grant["grantId"]
        if identifier not in self.invalidated:
            if self.manage("revoke", grantId=identifier) is None:
                return False
            self.invalidated.add(identifier)
        return True

    def proposal(self, **fields):
        state = self.fixture.actor_state(self.fixture.session)
        if state is None:
            return None
        return {
            "workspace": self.workspace, "project": "0", "key": str(uuid4()),
            "fields": {"revision": str(state["revision"]), **fields},
        }

    def task_fields(self, action):
        task = str(self.fixture.create_task(TASK_TITLE))
        fields = {
            "task.create": {"title": "Unapproved route proposal fixture"},
            "task.update": {"task": task, "desc": "Fictional proposed update"},
            "brief.review": {"task": task, "edition": "1"},
            "demo.record": {"task": task, "scene": "review", "theme": "light"},
            "quorum.request": {"task": task, "question": "Is the result clear?"},
            "workflow.start": {"title": "Fixture workflow input"},
            "guide.generate": {field: "Fixture instructions"
                               for field in ("title", "audience", "setup", "step", "check", "failure", "recovery")},
            "prd.generate": {field: "Fixture requirement"
                             for field in ("title", "audience", "problem", "promise", "exclusions",
                                           "failure", "outcome", "proof", "verifier")},
        }
        return fields.get(action, {})

    def receipt(self, grant):
        proposal = self.proposal(**self.task_fields("task.create"))
        if proposal is None:
            return None
        receipt = self.caller(NAMED + "task.create", grant["code"], proposal)
        if receipt and receipt.get("status") == "pending approval":
            return receipt
        return None

    def event(self, command, grant, body):
        caps = self.caller(NAMED + "discover", grant["code"], {"workspace": self.workspace})
        if not caps or not caps.get("pairing") or not self.manage(
            "confirmSubscriber", grantId=grant["grantId"], pairing=caps["pairing"],
        ):
            return None
        if self.fixture.create_task("Route subscription " + str(uuid4())[:12]) is None:
            return None
        if command == "next":
            return {**body, "cursor": caps["cursor"]}
        packet = self.caller(NAMED + "next", grant["code"], {"workspace": self.workspace, "cursor": caps["cursor"]})
        if not self.event_envelope(packet, grant["code"]):
            return None
        event = json.loads(packet["body"])
        return {**body, "event": event["id"], "attempt": event["attempt"]}

    @staticmethod
    def event_envelope(packet, code):
        if not isinstance(packet, dict) or not isinstance(packet.get("body"), str) or not isinstance(packet.get("signature"), str):
            return False
        if not compare_digest(digest(code.encode(), packet["body"].encode(), "sha256").hex(), packet["signature"]):
            return False
        event = json.loads(packet["body"])
        return event.get("types") == ["task.created"] and type(event.get("attempt")) is int

    def shared_attachment(self, grant):
        if self.attachment is not None:
            return self.attachment
        title = "Fixture approved attachment task"
        body = self.proposal(title=title)
        if body is None:
            return None
        receipt = self.caller(NAMED + "task.create", grant["code"], body)
        if not receipt or receipt.get("status") != "pending approval":
            return None
        selection = {"grantId": grant["grantId"], "job": receipt["id"]}
        approved = self.manage("accept", **selection, revision=int(body["fields"]["revision"]),
                               reason="Review the disposable attachment task")
        if not approved or approved.get("status") != "succeeded":
            return None
        state = self.fixture.actor_state(self.fixture.session)
        if not state:
            return None
        tasks = [row["id"] for row in state["shared"]["tasks"] if row["title"] == title]
        if len(tasks) != 1 or not self.save_task(tasks[0], sources=[{"name": FILE_NAME, "bytes": FILE_BYTES}]):
            return None
        files = self.manage("files", **selection)
        if not files or len(files.get("files", [])) != 1:
            return None
        entry = files["files"][0]
        if entry.get("name") != FILE_NAME or not self.manage(
            "shareFile", **selection, fingerprint=entry["fingerprint"], previous=None,
        ):
            return None
        self.attachment = {"workspace": self.workspace, "job": receipt["id"]}
        return self.attachment

    def caller_material(self, path, scene):
        if self.fixture.create_task(TASK_TITLE) is None:
            return None
        action = operation(path)
        live_operation = scene in {"valid", "published-200"}
        body = {"workspace": self.workspace}
        if path == CALLER:
            body.update(version=1, command="discover")
        if action in RECEIPT_ACTIONS - {"history"} or action in ATTACHMENTS:
            body["job"] = str(uuid4())
        if action == "ack":
            body.update(event="fixture", attempt=1)
        if action in PROPOSALS:
            # The three independently enabled operations have safe local
            # effects. Other shapes are used only behind transport boundaries.
            body.update(self.proposal(**self.task_fields(action)) or {})
        if action == "testReceipt":
            grant = self.grant(paused=True)
        elif live_operation and action in {"next", "ack"}:
            # A confirmed pairing cannot serve the second independent example.
            grant = self.grant("events.read", ("task", "revision"),
                               partition=(action, scene), events=["task.created"])
            body = self.event(action, grant, body) if grant else None
        elif live_operation and action in ATTACHMENTS:
            grant = self.grant("task.create", ("revision", "title"))
            body = self.shared_attachment(grant) if grant else None
            if action == "attachment.download" and body:
                link = self.caller(NAMED + "attachment.link", grant["code"], body)
                if not link or not re.fullmatch(NAMED + r"attachment\.download/[0-9a-f-]{36}", link.get("url", "")):
                    return None
                body = {**body, "_fixturePath": link["url"]}
        elif live_operation and action in RECEIPT_ACTIONS | {"task.create", "task.update"}:
            policy = action if action in {"task.create", "task.update"} else "task.create"
            grant = self.grant(policy, ("revision", *self.task_fields(policy)))
            if action in RECEIPT_ACTIONS:
                receipt = self.receipt(grant) if grant else None
                if not receipt:
                    return None
                if action != "history":
                    body["job"] = receipt["id"]
        else:
            grant = self.grant("project.summary", paused=scene == "revoked-or-expired")
        if not grant or body is None:
            return None
        if scene == "revoked-or-expired" and not self.revoke(grant):
            return None
        return {"X-Veritas-Caller": grant["code"]}, body

    def save_task(self, task, **changes):
        state = self.fixture.actor_state(self.fixture.session)
        if state is None or not isinstance(state.get("shared"), dict):
            return None
        board = state["shared"]
        tasks = [{**row, **changes} if row["id"] == task else row for row in board["tasks"]]
        reply, _, _ = self.fixture.call("/api/save", {
            "workspace": self.workspace, "revision": state["revision"], "version": state["version"],
            "name": state["accounts"][state["slot"]]["name"], "mutation": str(uuid4()),
            "data": {**board, **state["prefs"], "tasks": tasks},
        })
        return self.fixture.actor_state(self.fixture.session) if reply["status"] == 200 else None

    def saved_brief(self):
        task = self.fixture.create_task("Route worker brief")
        state = self.fixture.actor_state(self.fixture.session)
        if task is None or not state:
            return None
        values = dict.fromkeys(BRIEF_FIELDS, "")
        values.update(audience="Fixture audience", problem="Missing number", promise="Show the number",
                      exclusions="Keep the existing links", evidence=REVIEW_OUTPUT)
        draft = {
            "kind": "draft", "edition": 1, "actor": state["slot"], "workspace": self.workspace,
            "values": values, "outcomes": [{
                "id": str(uuid4()), "checkId": str(uuid4()), "label": "Show the number",
                "proof": "Check the result", "verifier": "Fixture reviewer", "targets": [],
                "proposal": "", "change": "",
            }],
        }
        if not self.save_task(task, briefs=[draft]):
            return None
        return task

    def worker_material(self, scene):
        if self.worker is None:
            task = self.saved_brief()
            if task is None:
                return None
            grant = self.grant("brief.review", ("task", "revision", "edition"))
            body = self.proposal(task=str(task), edition="1")
            if not grant or body is None:
                return None
            receipt = self.caller(NAMED + "brief.review", grant["code"], body)
            if not receipt or receipt.get("status") != "pending approval":
                return None
            accepted = self.manage("accept", grantId=grant["grantId"], job=receipt["id"],
                                   revision=int(body["fields"]["revision"]), reason="Review the fixture scope")
            if not accepted or accepted.get("status") != "running" or not accepted.get("workerCode"):
                return None
            self.worker = accepted["workerCode"], grant
        code, grant = self.worker
        if scene == "revoked-or-expired" and not self.revoke(grant):
            return None
        return {"X-Veritas-Worker": code}, {"workspace": self.workspace, "version": 1, "command": "pull"}

    def reviewer_material(self, scene):
        if self.registry is None:
            return None
        if self.reviewer is None:
            task = self.fixture.create_task("Route reviewer task")
            lead = self.fixture.join_role("member")
            if task is None or lead is None:
                return None
            state = self.fixture.actor_state(lead)
            if not state or not self.save_task(
                task, owner=0, reviewer=state["slot"], output=REVIEW_OUTPUT, checks=[["Route proof", True]],
            ):
                return None
            keys = [secrets.token_urlsafe(32) for _ in range(2)]
            identifiers = ["fixture-one", "fixture-two"]
            rows = [
                {
                    "keyHash": sha256(key.encode()).hexdigest(), "expires": int(time() * 1000) + 120_000,
                    "evidence": "Disposable local reviewer fixture",
                    "profile": {"id": ident, "identity": ident, "provider": "Fixture", "model": "offline",
                                "operator": None, "path": "local", "version": "1",
                                "role": "reviewer", "qualified": True},
                }
                for key, ident in zip(keys, identifiers, strict=True)
            ]
            self.registry.write_text(json.dumps({"workspace": self.workspace, "version": 1, "reviewers": rows}))
            self.registry.chmod(0o600)
            state = self.fixture.actor_state(lead)
            if not state:
                return None
            body = {
                "workspace": self.workspace, "apiVersion": 1, "task": task,
                "mode": "advice", "previous": None, "revision": state["revision"],
                "deadline": int(time() * 1000) + 60_000, "question": "Does the fixture provide the required proof?",
                "seats": [], "panel": {"ids": identifiers, "minimum": 2, "required": identifiers,
                                       "diversity": "identity", "omitResult": True},
            }
            reply, preview, _ = self.fixture.call("/api/reviews", {**body, "command": "preview"}, lead)
            if reply["status"] != 200 or not preview.get("consent"):
                return None
            reply, opened, _ = self.fixture.call("/api/reviews", {
                **body, "command": "open", "consent": preview["consent"],
            }, lead)
            if reply["status"] != 200 or not opened.get("id"):
                return None
            self.reviewer = keys[0], {"workspace": self.workspace, "version": 1, "command": "read",
                                      "task": task, "round": opened["id"]}
        code, body = self.reviewer
        if scene == "revoked-or-expired":
            self.registry.write_text(json.dumps({"workspace": self.workspace, "version": 1, "reviewers": []}))
        return {"X-Veritas-Reviewer": code}, dict(body)

    def native_material(self, scene):
        def jobs(command):
            reply, payload, _ = self.fixture.call("/api/native/jobs", {
                "workspace": self.workspace, "version": 1, "command": command,
            })
            return payload if reply["status"] == 200 else None

        if self.native is None:
            response = jobs({"action": "enroll", "kind": "remote"})
            grant = (response or {}).get("data")
            if not grant or not grant.get("worker") or not grant.get("token"):
                return None
            self.native = grant
        worker = self.native["worker"]
        headers = {"X-Veritas-Worker": self.native["token"]}
        body = {"workspace": self.workspace, "version": 1,
                "command": {"action": "pending-handoffs", "worker": worker}}
        if scene == "revoked-or-expired":
            # Verify access before revocation using the same read-only command.
            reply, payload, _ = self.fixture.call(NATIVE, body, headers)
            if (reply["status"] != 200 or payload.get("data") != []
                    or jobs({"action": "revoke", "worker": worker}) is None):
                return None
        return headers, body

    def material(self, case, row):
        scene, actor = case["scenario"], case["actor"]
        path = row.get("example", row["path"])
        route = row["path"]
        if route == NATIVE:
            selected = self.native_material(scene)
        elif route == REVIEWER:
            selected = self.reviewer_material(scene)
        elif route == WORKER:
            selected = self.worker_material(scene)
        else:
            selected = self.caller_material(route, scene)
        if selected is None:
            return None
        headers, body = selected
        path = body.pop("_fixturePath", path)
        if actor == "owner":
            headers = dict(self.fixture.session)
        elif scene == "mixed-browser-credential":
            headers["Cookie"] = self.fixture.session["Cookie"]
        if scene == "foreign-origin":
            headers["Origin"] = "https://fixture.invalid"
        elif scene == "untrusted-forwarding":
            headers["Forwarded"] = "proto=https"
        elif scene == "wrong-mime":
            headers["Content-Type"] = "text/plain"
        elif scene == "published-400":
            body["command"] = "status"  # missing required receipt ID
        elif scene == "published-401":
            headers = {}
        elif scene == "published-403":
            body["version"] = 2
        elif scene in {"foreign-workspace", "published-default", "published-404"}:
            body["workspace"] = WRONG_WORKSPACE
        elif scene in {"unknown-version", "extra-body-version"}:
            body["version"] = 2
        elif scene == "missing-version":
            body.pop("version", None)
        elif scene == "unknown-path-version":
            path = path.replace(NAMED, CALLER + "/v2/", 1)
        return path, headers, body

    def effect(self, path, headers, body, result):
        brief = result.get("brief")
        if path == WORKER:
            return (isinstance(brief, dict) and bool(result.get("attempt"))
                    and set(brief) == {"audience", "edition", "exclusions", "outcomes", "problem", "promise"}
                    and REVIEW_OUTPUT not in json.dumps(result))
        if path == REVIEWER:
            return bool(result.get("attempt")) and result.get("output") == "" and bool(result.get("checks"))
        action = operation(path)
        if action in {"task.create", "task.update", "status"}:
            if result.get("status") != "pending approval" or not result.get("id"):
                return False
            if action == "status":
                return True
            state = self.fixture.actor_state(self.fixture.session)
            if not state or not state.get("shared"):
                return False
            rows = state["shared"]["tasks"]
            fields = body["fields"]
            if action == "task.create":
                return all(row.get("title") != fields["title"] for row in rows)
            return any(str(row.get("id")) == fields["task"] and row.get("desc") != fields["desc"] for row in rows)
        if action == "cancel":
            return result.get("status") == "cancelled"
        if action == "decision":
            return result == {"decision": None}
        if action == "history":
            return any(row.get("status") == "pending approval" for row in result.get("receipts", []))
        if action == "attachment.link":
            return bool(re.fullmatch(NAMED + r"attachment\.download/[0-9a-f-]{36}", result.get("url", "")))
        if action in {"attachment", "attachment.download"}:
            return result.get("attachment") == {"name": FILE_NAME, "bytes": FILE_BYTES}
        if action == "testReceipt":
            return result.get("status") == "paused" and bool(result.get("testReceipt"))
        if action == "next":
            return self.event_envelope(result, headers["X-Veritas-Caller"])
        if action == "ack":
            return result.get("status") == "delivered"
        if action == "project.summary":
            return isinstance(result.get("result"), str) and result["result"].startswith("Open ")
        return result.get("version") == 1 and result.get("caller") == ["project.summary"]

    def exchange(self, case, row):
        selected = self.material(case, row)
        if selected is None:
            return None
        path, headers, body = selected
        scene, method = case["scenario"], case["actual_method"]
        reply, payload, cookie = self.fixture.request(
            self.fixture.port, method, path, headers=headers,
            body=body if method == "POST" else None, origin=scene != "no-origin",
        )
        if scene == "published-default" or scene in CALLER_FAILURES:
            error = payload.get("error") if isinstance(payload, dict) else None
            reply["callerError"] = (
                not cookie and isinstance(error, str) and bool(error) and set(payload) == {"error"}
                and (reply["status"] != 404 or error == "Unknown workspace.")
            )
        if scene in {"valid", "published-200"}:
            reply["effect"] = reply["status"] == 200 and self.effect(row["path"], headers, body, payload)
        return reply, payload, cookie
