"""Pending Caller proposals on disposable workspaces. Never approve or run the proposed work."""

from uuid import uuid4

BASE = "/api/connections/caller"
PREFIX = BASE + "/v1/"
ACTIONS = {"brief.review", "demo.record", "guide.generate", "prd.generate", "quorum.request", "workflow.start"}
CONFLICT = "Use a new request key for changed input."
LIMIT = "Notification limit reached."


def supported(case):
    if case["actor"] != "caller-grant":
        return False
    if case["route"] == "POST " + BASE:
        return case["scenario"] in {"published-409", "published-429"}
    return case["scenario"] in {"valid", "published-200"} and case["route"] in {"POST " + PREFIX + action for action in ACTIONS}


def result(reply, valid):
    summary, _, cookie = reply
    summary["proposalContract"] = bool(valid) and not cookie
    return reply


def procedure(machine):
    fixture = machine.fixture
    state = fixture.actor_state(fixture.session)
    sop = {
        "name": "Check the launch brief", "author": fixture.session["X-Veritas-User"],
        "change": "Initial draft", "steps": ["Identify a decision", "Check its due date"],
        "owner": 0, "kind": 0, "version": 1, "history": [], "tools": [], "allowed": [],
    }
    existing = state["shared"].get("sops", [])
    response, _, _ = fixture.call("/api/workspace", {
        "workspace": machine.workspace, "action": "replace", "resource": "procedures",
        "patch": {"sops": [*existing, sop]}, "revision": state["revision"],
        "version": state["version"], "mutation": str(uuid4()),
    })
    if response["status"] != 200:
        return None
    return {"workflow": len(existing), "workflowVersion": 1, "workflowName": sop["name"],
            "revision": fixture.actor_state(fixture.session)["revision"]}


def proposal(machine, action):
    fields = machine.task_fields(action)
    pin = procedure(machine) if action == "workflow.start" else {}
    if pin is None:
        return None
    if action == "brief.review":
        task = machine.saved_brief()
        if task is None:
            return None
        fields["task"] = str(task)
    allowed = ["revision", *fields]
    if action == "prd.generate":
        allowed.extend(("evidence", "baseline", "limits", "deadline", "question", "answerer", "cost",
                        "impact", "alternatives", "recovery", "data", "load", "dependencies",
                        "compatibility", "rollback"))
    grant = machine.grant(action, allowed, **pin)
    body = machine.proposal(**fields)
    if not grant or not body:
        return None
    fixture = machine.fixture
    before = fixture.actor_state(fixture.session)
    reply = fixture.call(PREFIX + action, body, {"X-Veritas-Caller": grant["code"]})
    receipt = reply[1]
    if reply[0]["status"] != 200 or not receipt.get("id"):
        return result(reply, False)
    status = machine.caller(PREFIX + "status", grant["code"], {
        "workspace": machine.workspace, "job": receipt["id"],
    })
    after = fixture.actor_state(fixture.session)
    return result(reply, receipt.get("status") == "pending approval" and status
                  and status.get("id") == receipt["id"] and status.get("status") == "pending approval"
                  and before["revision"] == after["revision"] and before["shared"] == after["shared"])


def conflict(machine):
    grant = machine.grant("task.create", ("revision", "title"))
    body = machine.proposal(title="First fictional request")
    if not grant or not body:
        return None
    request = {key: body[key] for key in ("project", "key", "fields")}
    request.update(action="task.create", edition="1")
    envelope = {"workspace": machine.workspace, "command": "submit", "version": 1, "request": request}
    receipt = machine.caller(BASE, grant["code"], envelope)
    if not receipt or receipt.get("status") != "pending approval":
        return None
    changed = {**request, "fields": {**request["fields"], "title": "Changed fictional request"}}
    reply = machine.fixture.call(BASE, {**envelope, "request": changed}, {"X-Veritas-Caller": grant["code"]})
    replay = machine.caller(BASE, grant["code"], envelope)
    return result(reply, reply[0]["status"] == 409 and reply[1] == {"error": CONFLICT}
                  and replay and receipt["id"] == replay["id"])


def notification_limit(machine):
    grant = machine.grant("events.read", ("task", "revision"), events=["task.created"], maximum=1)
    base = {"workspace": machine.workspace, "version": 1}
    ack = machine.event("ack", grant, {**base, "command": "ack"}) if grant else None
    delivered = machine.caller(BASE, grant["code"], ack) if ack else None
    if not delivered or delivered.get("status") != "delivered":
        return None
    if machine.fixture.create_task("Second event for a one-notification grant") is None:
        return None
    body = {**base, "command": "next", "cursor": delivered["cursor"]}
    reply = machine.fixture.call(BASE, body, {"X-Veritas-Caller": grant["code"]})
    return result(reply, reply[0]["status"] == 429 and reply[1] == {"error": LIMIT})


def capture(fixture, case):
    fixture.start_owner()
    if not fixture.session or fixture.create_task("Route machine fixture task") is None:
        return None
    if case["scenario"] == "published-409":
        return conflict(fixture.machine)
    if case["scenario"] == "published-429":
        return notification_limit(fixture.machine)
    return proposal(fixture.machine, case["route"].removeprefix("POST " + PREFIX))
