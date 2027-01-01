#!/usr/bin/env python3
"""Collect dispatch and transport evidence against disposable loopback services."""

import argparse
from contextlib import ExitStack
from hashlib import sha256
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import time
from uuid import uuid4

HERE = Path(__file__).resolve().parent
LEDGER = runpy.run_path(str(HERE / "authorized-ledger.py"))
ASSETS = LEDGER["ASSETS"]
BODIES = LEDGER["BODIES"]
ROUTES = runpy.run_path(str(HERE / "routes.py"))
ROOT = HERE.parents[1]
INVENTORY = LEDGER["INVENTORY"]
CREDS = {"username": "route-fixture", "name": "Route Fixture",
         "password": "Fictional route passphrase 731!"}
MEMBER = {"username": "route-peer", "name": "Route Peer",
          "password": "Fictional route phrase 482!"}
LIMITS = LEDGER["LIMITS"]
SESSION_CHECKS = LEDGER["SESSION_CHECKS"]
ROLES = LEDGER["ROLES"]
MACHINE = LEDGER["MACHINE"]
SCOPED_ROLES = LEDGER["SCOPED_ROLES"]
HOSTS = LEDGER["HOSTS"]
READERS = LEDGER["READERS"]
FEED = LEDGER["FEED"]
PROPOSALS = LEDGER["PROPOSALS"]
ACCOUNTS = LEDGER["ACCOUNTS"]
BOARD = LEDGER["BOARD"]
LOCAL_AGENT = LEDGER["LOCAL_AGENT"]
RATE = LEDGER["RATE"]
TRANSFER_FILE = {
    "format": "veritas-settings", "version": 1,
    "settings": {
        "dark": False, "systemTheme": False, "highlight": 3, "notify": False,
        "hideDemos": False, "hideHelp": False,
        "boardDefaults": {"layout": "list", "compact": False, "expanded": False,
                          "due": True, "owner": True, "checks": True, "activity": True},
    },
}
SYNTHETIC_HEADERS = {
    "bearer": "Authorization", "caller": "X-Veritas-Caller",
    "reviewer": "X-Veritas-Reviewer", "reader": "X-Veritas-Reader",
    "worker": "X-Veritas-Worker",
}


def plan_input():
    plan = LEDGER["build_plan"]()
    inventory = LEDGER["read_json"](INVENTORY)
    return plan, {LEDGER["key"](row): row for row in inventory["routes"]}




def expected_engines(case, row):
    engine = case["engine"]
    if engine:
        return (engine,)
    return ("native",) if row["kind"] == "native-only" else ("node", "native")


def reference_digest(executable):
    # Hash the exact tracked reference sources and runtime, without opening
    # untracked workspace files or inspecting any installed app data.
    manifest = sha256()
    paths = subprocess.run(
        ["git", "ls-files", "-z", "--", "standalone", "docs/v7"],
        cwd=ROOT, check=True, capture_output=True,
    ).stdout.split(b"\0")
    manifest.update(sha256(executable.read_bytes()).digest())
    for entry in sorted(filter(None, paths)):
        path = ROOT / entry.decode()
        if path.is_symlink() or not path.is_file():
            raise ValueError("Expected a regular tracked reference file")
        manifest.update(entry + b"\0")
        manifest.update(sha256(path.read_bytes()).digest())
    return manifest.hexdigest()


def need_owner(case):
    return case["actor"] in {
        *ROLES, "invite-holder", "login-user", "recovery-holder", "reader-grant", "totals-token",
    }


class Fixture:
    def __init__(self, port, reviewer_registry=None):
        self.port = port
        self.machine = MACHINE["MachineGrants"](self, reviewer_registry)
        self.scoped = SCOPED_ROLES["ScopedRoles"](self)
        self.session = None
        self.setup = None
        self.state = None
        self.sessions = {}
        self.revoked = {}
        self.board = False
        self.tasks = {}
        self.invitation = None
        self.reader = None
        self.reader_id = None
        self.totals = None
        self.totals_id = None
        self.invalidated_grants = set()
        self.reader_paused = False
        self.pending_revoke = {}

    def start_owner(self):
        if self.session is not None or self.setup is not None:
            return
        self.setup = ROUTES["exchange"](self.port, "POST", "/api/setup", body=CREDS)
        setup, payload, cookie = self.setup
        if setup["status"] != 200 or not cookie:
            return
        headers = {"Cookie": cookie.split(";", 1)[0]}
        self.state = ROUTES["exchange"](self.port, "GET", "/api/state", headers=headers)
        response, state, _ = self.state
        if response["status"] != 200 or not isinstance(state, dict):
            return
        actor = payload.get("actor")
        if isinstance(actor, dict):
            actor = actor.get("id")
        if actor is None and isinstance(slot := state.get("slot"), int):
            actor = state["accounts"][slot]["id"]
        if isinstance(actor, str) and isinstance(workspace := state.get("workspace"), str):
            self.session = {**headers, "X-Veritas-User": actor, "X-Veritas-Workspace": workspace}

    def request(self, *args, **fields):
        return ROUTES["exchange"](*args, **fields)

    def call(self, path, body=None, headers=None):
        return ROUTES["exchange"](
            self.port, "GET" if body is None else "POST", path,
            body=body, headers=self.session if headers is None else headers,
        )

    def join_role(self, role):
        if role == "owner":
            return self.session
        if role in self.sessions:
            return self.sessions[role]
        issued, invite, _ = self.call("/api/invite", {"label": "Route peer " + role})
        if issued["status"] != 200 or not isinstance(invite.get("code"), str):
            return None
        data = {**MEMBER, "username": "route-" + role, "code": invite["code"]}
        accepted, joined, cookie = self.call("/api/join", data, {})
        actor = joined.get("actor")
        if accepted["status"] != 200 or not cookie or not isinstance(actor, str):
            return None
        if role != "member" and not role.startswith("target-"):
            change, _, _ = self.call("/api/role", {"id": actor, "previous": "member", "role": role})
            if change["status"] != 200:
                return None
        headers = {
            "Cookie": cookie.split(";", 1)[0],
            "X-Veritas-User": actor,
            "X-Veritas-Workspace": self.session["X-Veritas-Workspace"],
        }
        reply, state, _ = self.call("/api/state", headers=headers)
        slot = state.get("slot")
        expected = "member" if role.startswith("target-") else role
        accounts = state.get("accounts", [])
        if (reply["status"] != 200 or type(slot) is not int or not 0 <= slot < len(accounts)
                or accounts[slot].get("id") != actor or accounts[slot].get("role") != expected):
            return None
        self.sessions[role] = headers
        return headers

    def revoke_browser(self, role, headers):
        if role not in self.revoked:
            result = self.call("/api/logout", {}, headers)
            self.revoked[role] = result
        return self.revoked[role]

    def create_task(self, title="Route fixture task"):
        if title in self.tasks:
            return self.tasks[title]
        if not self.board:
            status, state, _ = self.call("/api/state")
            if status["status"] != 200:
                return None
            reply, _, _ = self.call("/api/workspace", {
                "action": "initialize", "project": "Route fixture board",
                "workspace": self.session["X-Veritas-Workspace"],
                "revision": state["revision"], "version": state["version"], "mutation": str(uuid4()),
            })
            if reply["status"] != 200:
                return None
            self.board = True
        status, state, _ = self.call("/api/state")
        if status["status"] != 200:
            return None
        reply, _, _ = self.call("/api/workspace", {
            "action": "create", "title": title, "project": 0,
            "workspace": self.session["X-Veritas-Workspace"],
            "revision": state["revision"], "version": state["version"], "mutation": str(uuid4()),
        })
        if reply["status"] != 200:
            return None
        snapshot, state, _ = self.call("/api/state")
        if snapshot["status"] != 200 or not isinstance(state.get("shared"), dict):
            return None
        tasks = state["shared"].get("tasks", [])
        found = [task["id"] for task in tasks if task.get("title") == title and type(task.get("id")) is int]
        if len(found) != 1:
            return None
        self.tasks[title] = found[0]
        return found[0]

    def actor_state(self, headers):
        response, state, _ = self.call("/api/state", headers=headers)
        return state if response["status"] == 200 and isinstance(state.get("slot"), int) else None

    def sibling_browser(self, role, headers):
        response, initial, _ = self.call("/api/browsers", {}, headers)
        if response["status"] != 200:
            return None
        credentials = CREDS if role == "owner" else {**MEMBER, "username": "route-" + role}
        response, profile, cookie = self.call("/api/login", credentials, {})
        if response["status"] != 200 or not cookie or profile.get("actor") != headers["X-Veritas-User"]:
            return None
        sibling = {**headers, "Cookie": cookie.split(";", 1)[0]}
        before = {session["id"] for session in initial}
        response, sessions, _ = self.call("/api/browsers", {}, headers)
        if response["status"] != 200:
            return None
        added = [session["id"] for session in sessions
                 if session["id"] not in before and session["user"] == headers["X-Veritas-User"]]
        return (added[0], sibling) if len(added) == 1 else None

    def management_body(self, path, role, scene, headers):
        actor = headers["X-Veritas-User"]
        workspace = headers["X-Veritas-Workspace"]
        valid = scene == "valid"
        operator = headers if valid else self.session
        if path == "/api/invite":
            return {"label": "Authorized route " + role}
        if path in {"/api/role", "/api/remove", "/api/resetMember"}:
            action = path.removeprefix("/api/")
            if (target := self.join_role("target-" + (action.lower() if valid else "denied"))) is None:
                return None
            return {"id": target["X-Veritas-User"],
                    **({"role": "viewer", "previous": "member"} if path == "/api/role" else {})}
        if path == "/api/revoke":
            label = "Route invitation " + str(uuid4())[:12]
            reply, issued, _ = self.call("/api/invite", {"label": label}, operator)
            if reply["status"] != 200 or not issued.get("code") or (state := self.actor_state(operator)) is None:
                return None
            invitations = [row for row in state.get("invites", []) if row.get("label") == label]
            if len(invitations) != 1:
                return None
            target = invitations[0]["id"]
            if valid:
                self.pending_revoke[target] = issued["code"]
            return {"id": target}
        if path in {"/api/issueToken", "/api/revokeToken"}:
            if (state := self.actor_state(operator)) is None:
                return None
            label = "Route token " + str(uuid4())[:12]
            body = {"revision": state["revision"], "label": label}
            if path == "/api/issueToken":
                return body
            request, issued, _ = self.call("/api/issueToken", body, operator)
            if request["status"] != 200 or not issued.get("code") or (state := self.actor_state(operator)) is None:
                return None
            tokens = [row for row in state.get("agentTokens", []) if row.get("label") == label]
            if len(tokens) != 1:
                return None
            target = tokens[0]["id"]
            if valid:
                self.pending_revoke[target] = issued["code"]
            return {"revision": state["revision"], "id": target}
        if path == "/api/recurring":
            if self.create_task() is None or (state := self.actor_state(headers)) is None:
                return None
            return {"workspace": workspace, "action": "add", "revision": state["revision"],
                    "project": 0, "kind": "task", "title": "Route recurrence " + role,
                    "frequency": "daily", "next": int(time() * 1000) + 86_400_000}
        if path == "/api/reviews":
            if self.create_task() is None:
                return None
            return {"workspace": workspace, "apiVersion": 1, "command": "inbox"}
        if path == "/api/save-inbox":
            if (task := self.create_task()) is None or (state := self.actor_state(headers)) is None:
                return None
            return {"workspace": workspace, "version": state["version"], "alerts": [], "mutedTasks": [task]}
        if path == "/api/transfer-settings":
            if (state := self.actor_state(headers)) is None:
                return None
            return {"actor": actor if valid else self.session["X-Veritas-User"],
                    "role": role, "confirmed": True, "operation": "import", "file": TRANSFER_FILE,
                    "revision": state["revision"], "version": state["version"]}
        return {}

    def browser_change(self, role, scene, headers):
        valid = scene == "valid"
        owner = self.session
        if valid:
            sibling = self.sibling_browser(role, headers)
            if sibling is None:
                return None
            target, peer = sibling
        else:
            reply, sessions, _ = self.call("/api/browsers", {}, owner)
            if reply["status"] != 200:
                return None
            current = [session["id"] for session in sessions if session["current"]]
            if len(current) != 1:
                return None
            target, peer = current[0], owner
        reply, payload, cookie = self.call("/api/revoke-browser", {"id": target}, headers)
        status, state, _ = self.call("/api/state", headers=peer)
        reply["effect"] = (
            status["status"] == 200 and (
                state.get("expired") is True if valid else state.get("workspace") == owner["X-Veritas-Workspace"]
            )
        )
        return reply, payload, cookie

    def management_effect(self, path, body, headers, payload):
        state = self.actor_state(headers)
        if state is None:
            return False
        if path == "/api/invite":
            return isinstance(payload.get("code"), str) and any(
                row.get("label") == body["label"] for row in state.get("invites", [])
            )
        if path == "/api/revoke":
            code = self.pending_revoke.pop(body["id"])
            reply, _, _ = self.call("/api/join", {
                **MEMBER, "username": "route-revoked-" + str(uuid4())[:8], "code": code,
            }, {})
            return reply["status"] == 403 and not any(
                row.get("id") == body["id"] for row in state.get("invites", [])
            )
        if path in {"/api/role", "/api/remove", "/api/resetMember"}:
            if path == "/api/role":
                return any(row.get("id") == body["id"] and row.get("role") == "viewer"
                           for row in state.get("accounts", []))
            target = self.sessions["target-" + path.removeprefix("/api/").lower()]
            status, current, _ = self.call("/api/state", headers=target)
            return status["status"] == 200 and current.get("expired") is True and (
                path == "/api/remove" or isinstance(payload.get("code"), str)
            )
        if path in {"/api/issueToken", "/api/revokeToken"}:
            if path == "/api/issueToken":
                return isinstance(payload.get("code"), str) and any(
                    row.get("label") == body["label"] for row in state.get("agentTokens", [])
                )
            code = self.pending_revoke.pop(body["id"])
            reply, _, _ = self.call("/api/agent/summary", headers={"Authorization": "Bearer " + code})
            return reply["status"] == 401 and not any(
                row.get("id") == body["id"] for row in state.get("agentTokens", [])
            )
        if path == "/api/recurring":
            return payload.get("changed") is True and any(
                rule.get("title") == body["title"] and rule.get("frequency") == "daily"
                for rule in state.get("shared", {}).get("recurring", [])
            )
        if path == "/api/reviews":
            return payload.get("entries") == []
        if path == "/api/save-inbox":
            return (payload.get("version") == body["version"] + 1 and
                    state.get("prefs", {}).get("mutedTasks") == body["mutedTasks"])
        if path == "/api/transfer-settings":
            prefs = state.get("prefs", {})
            return (payload.get("version") == body["version"] + 1 and payload.get("settings") == TRANSFER_FILE["settings"]
                    and all(prefs.get(key) == value for key, value in TRANSFER_FILE["settings"].items()))
        return True

    def role_body(self, path, role, scene, headers):
        workspace = headers["X-Veritas-Workspace"]
        if path in {"/api/tasks", "/api/assignments", "/api/links", "/api/history", "/api/recordings"}:
            if (task := self.create_task()) is None:
                return None
            if path == "/api/history":
                return {"workspace": workspace, "task": task}
            if scene != "scoped-denied":
                return {"workspace": workspace, "task": task, "action": "list"}
            reply, state, _ = self.call("/api/state", headers=headers)
            if reply["status"] != 200:
                return None
            edit = {"workspace": workspace, "task": task, "revision": state["revision"],
                    "version": state["version"], "mutation": str(uuid4())}
            if path == "/api/tasks":
                return {**edit, "action": "edit", "patch": {"title": "Denied route edit"}}
            if path == "/api/assignments":
                return {**edit, "action": "assign", "patch": {"owner": headers["X-Veritas-User"]}}
            if (target := self.create_task("Route fixture dependency")) is None:
                return None
            status, state, _ = self.call("/api/state", headers=headers)
            if status["status"] != 200:
                return None
            return {**edit, "revision": state["revision"], "version": state["version"],
                    "action": "add", "link": {"v": 1, "kind": "dependsOn", "target": target}}
        if path == "/api/room":
            if scene == "scoped-denied":
                return {"workspace": workspace, "action": "send", "project": -1, "task": None,
                        "request": str(uuid4()), "body": "Role boundary fixture"}
            return {"workspace": workspace, "action": "list", "project": -1}
        if path == "/api/workspace":
            if self.create_task() is None:
                return None
            return {"workspace": workspace, "action": "read", "resource": "projects"}
        if path == "/api/native/coding":
            if (task := self.create_task()) is None:
                return None
            return {"workspace": workspace, "version": 1, "command": {"action": "view", "task": task}}
        if path == "/api/connections/reader":
            return {"workspace": workspace, "version": 1, "manage": "list"}
        if path == "/api/connections/owner":
            return {"workspace": workspace, "version": 1, "command": "list"}
        if path == "/api/activity":
            if self.create_task() is None:
                return None
            return {"project": 0, "actor": self.session["X-Veritas-User"]}
        if path == "/api/squad":
            return {"project": -1}
        if path == "/api/audit":
            return {"category": "access"}
        return self.management_body(path, role, scene, headers) if path in LEDGER["ROLE_OPERATIONS"] else {}

    def grant_headers(self, actor):
        if actor == "reader-grant":
            if self.reader is None:
                _, reply, _ = ROUTES["exchange"](
                    self.port, "POST", "/api/connections/reader",
                    body={"workspace": self.session["X-Veritas-Workspace"], "version": 1,
                          "scope": "changes.read"},
                    headers=self.session,
                )
                self.reader = reply.get("code")
                self.reader_id = reply.get("id")
            if isinstance(self.reader, str):
                return {"X-Veritas-User": self.session["X-Veritas-User"],
                        "X-Veritas-Workspace": self.session["X-Veritas-Workspace"],
                        "X-Veritas-Reader": self.reader, "X-Veritas-Connection-Version": "1"}
        elif actor == "totals-token":
            if self.totals is None:
                summary, state, _ = ROUTES["exchange"](
                    self.port, "GET", "/api/state", headers=self.session,
                )
                if summary["status"] != 200 or not isinstance(revision := state.get("revision"), int):
                    return None
                _, reply, _ = ROUTES["exchange"](
                    self.port, "POST", "/api/issueToken", headers=self.session,
                    body={"revision": revision, "label": "Route totals fixture"},
                )
                self.totals = reply.get("code")
                snapshot, state, _ = self.call("/api/state")
                if snapshot["status"] == 200:
                    for record in state.get("agentTokens", []):
                        if record.get("label") == "Route totals fixture":
                            self.totals_id = record.get("id")
            if isinstance(self.totals, str):
                return {"Authorization": "Bearer " + self.totals}
        return None

    def prepare_grant(self, actor, scene):
        workspace = self.session["X-Veritas-Workspace"]
        if actor == "reader-grant":
            if not self.reader_id:
                return False
            base = {"workspace": workspace, "version": 1}
            if scene == "paused":
                reply, _, _ = self.call("/api/connections/reader", {
                    **base, "manage": "pause", "id": self.reader_id,
                })
                self.reader_paused = reply["status"] == 200
                return self.reader_paused
            if scene == "revoked-or-expired" and actor not in self.invalidated_grants:
                reply, result, _ = self.call("/api/connections/reader", {
                    **base, "disconnect": self.reader_id,
                })
                if reply["status"] != 200 or result.get("disconnected") is not True:
                    return False
                self.invalidated_grants.add(actor)
        if actor == "totals-token" and scene == "revoked-or-expired" and actor not in self.invalidated_grants:
            snapshot, state, _ = self.call("/api/state")
            if snapshot["status"] != 200 or not self.totals_id:
                return False
            reply, _, _ = self.call("/api/revokeToken", {"id": self.totals_id, "revision": state["revision"]})
            if reply["status"] != 200:
                return False
            self.invalidated_grants.add(actor)
        return True

    def credential(self, actor):
        if actor == "bootstrap":
            return dict(CREDS)
        if actor == "login-user":
            return dict(CREDS)
        if actor == "recovery-holder":
            if isinstance(code := self.setup[1].get("recovery"), str):
                return {**CREDS, "code": code}
        if actor == "invite-holder":
            if self.invitation is None:
                _, reply, _ = ROUTES["exchange"](
                    self.port, "POST", "/api/invite", body={"label": "Route peer"}, headers=self.session,
                )
                self.invitation = reply.get("code")
            if isinstance(self.invitation, str):
                return {**MEMBER, "code": self.invitation}
        return None

    def exchange(self, case, row):
        route, actor, scene, method = (case[name] for name in ("route", "actor", "scenario", "actual_method"))
        kind = row["kind"]
        if SCOPED_ROLES["supported"](case):
            return self.scoped.exercise(case)
        if MACHINE["collectible"](case, row["path"]):
            self.start_owner()
            return self.machine.exchange(case, row) if self.session else None
        if need_owner(case):
            self.start_owner()
        if (route, actor, scene) in SESSION_CHECKS and route == "POST /api/setup":
            self.start_owner()
            return self.setup
        if need_owner(case) and self.session is None:
            return None
        path = row.get("example", row["path"])
        headers = self.join_role(actor) if actor in ROLES else {}
        if headers is None:
            return None
        headers = dict(headers)
        if actor in ROLES and (scene == "revoked-or-expired" or route == "POST /api/logout" and scene in {"valid", "local-cookie"}):
            logout = self.revoke_browser(actor, headers)
            if route == "POST /api/logout" and scene != "revoked-or-expired":
                return logout
            if logout[0]["status"] != 200:
                return None
        if actor in {"reader-grant", "totals-token"}:
            headers = self.grant_headers(actor)
            if headers is None or not self.prepare_grant(actor, scene):
                return None
            if scene == "mixed-browser-credential":
                headers["Cookie"] = self.session["Cookie"]
        if kind in {"websocket", "http-fallback"} and headers:
            path = "/live/" + headers["X-Veritas-Workspace"]
        if scene in {"query", "query-path"}:
            path += "?" + ("limit=1" if route == "GET /api/changes" else "ignored")
        if actor.startswith("synthetic-"):
            label = actor.removeprefix("synthetic-").removesuffix("-credential")
            headers[SYNTHETIC_HEADERS[label]] = "Bearer " + "x" * 43 if label == "bearer" else "synthetic"
        origin = scene not in {"no-origin", "retired-no-origin"}
        if scene == "localhost-alias":
            headers.update(Host=f"localhost:{self.port}", Origin=f"http://localhost:{self.port}")
        elif scene == "foreign-origin":
            headers["Origin"] = "https://fixture.invalid"
        elif scene == "untrusted-forwarding":
            headers["Forwarded"] = "proto=https"
        elif scene == "untrusted-x-forwarding":
            headers["X-Forwarded-Proto"] = "https"
        elif scene == "untrusted-tailscale-identity":
            headers["Tailscale-User-Login"] = "fixture@example.invalid"
        elif scene == "foreign-workspace":
            headers["X-Veritas-Workspace"] = "00000000-0000-4000-8000-000000000001"
        elif scene == "wrong-actor":
            other = self.join_role("member" if actor == "owner" else "owner")
            if other is None:
                return None
            headers["X-Veritas-User"] = other["X-Veritas-User"]
        elif scene in {"wrong-mime", "mime-with-charset"}:
            headers["Content-Type"] = "text/plain" if scene == "wrong-mime" else "application/json; charset=utf-8"
        elif scene == "unknown-version":
            headers["X-Veritas-Connection-Version"] = "2"
        elif route == "GET /api/connections/capabilities" and scene not in {
            "empty-body-or-default-query", "missing-version", "anonymous-missing-version",
        }:
            headers["X-Veritas-Connection-Version"] = "1"
        if route == "POST /api/revoke-browser" and scene in {"valid", "scoped-denied"}:
            return self.browser_change(actor, scene, headers)
        if method == "POST":
            size = LIMITS.get((route, actor, scene))
            body = ROUTES["fixture_body"](size) if size else {}
            if path in {"/api/native/jobs", "/api/native/coding"} and scene in {"wrong-actor", "revoked-or-expired", "foreign-workspace"}:
                body = {"workspace": headers["X-Veritas-Workspace"], "version": 1,
                        "command": {"action": "view", "task": 1} if path == "/api/native/coding"
                        else {"action": "capabilities", "kind": "builtin"}}
            if actor in LEDGER["ENTRY"].values():
                body = self.credential(actor)
            if actor in ROLES and scene in {"valid", "role-denied", "scoped-denied"}:
                body = self.role_body(row["path"], actor, scene, headers)
            if body is None:
                return None
        else:
            body = None
        if method == "POST" and scene == "foreign-workspace" and body == {}:
            body = {"workspace": headers["X-Veritas-Workspace"]}
        if method == "POST" and route == "POST /api/history" and scene == "wrong-credential-class":
            body = {"task": 1}
        if method == "POST" and scene == "wrong-actor" and route == "POST /api/history":
            body = {"task": 1}
        result = ROUTES["exchange"](
            self.port, method, path, body=body, headers=headers, origin=origin,
            fingerprint=kind in LEDGER["PERSONAL_ASSETS"] | {"asset", "generated-worker"} and method == "GET",
        )
        reply, payload, _ = result
        if actor in ROLES and scene == "valid" and method == "POST" and path in LEDGER["ROLE_OPERATIONS"]:
            reply["effect"] = reply["status"] == 200 and self.management_effect(
                path, body, headers, payload,
            )
        if route == "POST /api/browsers" and scene == "scoped-denied":
            reply["effect"] = (
                reply["status"] == 200 and isinstance(payload, list)
                and any(row.get("user") == headers["X-Veritas-User"] and row.get("current") is True for row in payload)
                and all(row.get("user") != self.session["X-Veritas-User"] for row in payload)
            )
        return result


def check_contract(case, current, engine):
    summary, payload, cookie = current
    status = summary["status"]
    scene = case["scenario"]
    if scene == "store-unavailable":
        return status == 503 and summary.get("restoredHealth") is True
    if case["route"] == "POST /api/automation/{task}/complete" and scene in {"public", "retired-no-origin"}:
        return status == 410 and payload == {
            "error": "VERITAS 7 retired task-only completion. Do not retry. Check the original attempt with agent/status or finish on the 6.4 host."
        }
    if BOARD["supported"](case):
        return summary.get("boardContract") is True
    if LOCAL_AGENT["supported"](case):
        return summary.get("localAgent") is True
    if ACCOUNTS["supported"](case):
        return summary.get("accountContract") is True
    if PROPOSALS["supported"](case):
        return summary.get("proposalContract") is True
    if case["actor"] in MACHINE["MACHINE_ACTORS"] or scene == "wrong-credential-class" and (
        MACHINE["machine_path"](case["route"].split(" ", 1)[1])
    ):
        expected = MACHINE["status_contract"](case)
        if expected is not None and status != expected:
            return False
        if scene == "published-default" or scene in MACHINE["CALLER_FAILURES"]:
            return summary.get("callerError") is True
    if SCOPED_ROLES["supported"](case):
        return summary.get("scopedRole") is True
    if FEED["supported"](case):
        return summary.get("feedContract") is True
    if READERS["supported"](case):
        return summary.get("readerContract") is True
    if HOSTS["supported"](case):
        return summary.get("hostContract") is True
    if RATE["supported"](case):
        return summary.get("rateContract") is True
    if "effect" in summary:
        if case["route"] == "POST /api/revoke-browser":
            return summary["effect"] and status == (404 if scene == "scoped-denied" else 200)
        return summary["effect"] and status == 200
    if scene == "local-cookie":
        if not cookie:
            return False
        flags = ROUTES["cookie_summary"](cookie)
        clearing = case["route"] == "POST /api/logout"
        return flags == {
            "HttpOnly": True, "Path": "/", "SameSite": "Lax", "Secure": False,
            "Max-Age": "0" if clearing else "1209600", "hasValue": not clearing,
            "nameClass": "vk7" if engine == "node" else "vk7_<workspace>",
        }
    if case["route"] == "GET /api/personal" and scene in {
        "valid", "signed-out", "revoked-or-expired",
    }:
        # This local capability is public even without a current workspace.
        return status == 200 and payload == {"available": True}
    if case["route"] == "GET /api/state":
        equivalent = {
            "valid": bool(payload.get("workspace")) if isinstance(payload, dict) else False,
            "signed-out": isinstance(payload, dict) and payload.get("login") is True,
            "revoked-or-expired": isinstance(payload, dict) and payload.get("expired") is True,
        }
        if scene in equivalent:
            return status == 200 and equivalent[scene]
    if scene == "valid" and case["route"] == "POST /api/setup":
        return (status == 200 and isinstance(payload, dict) and bool(cookie)
                and bool(payload.get("actor")) and bool(payload.get("recovery")))
    if scene == "valid" and (case["route"], case["actor"], scene) in SESSION_CHECKS:
        return status == 200
    if scene == "public" and case["route"].startswith("GET /personal-core."):
        mime = "application/wasm" if case["route"].endswith(".wasm") else "text/javascript"
        return status == 200 and summary.get("Content-Type") == mime
    if case["actor"] == "totals-token" and scene in {"valid", "mixed-browser-credential"}:
        return (status == 200 and isinstance(payload, dict) and payload.keys() == {"agent", "counts"}
                and isinstance(payload["agent"], str) and isinstance(payload["counts"], list)
                and len(payload["counts"]) == 4
                and all(type(count) is int and count >= 0 for count in payload["counts"]))
    if scene == "valid" and case["actor"] in ROLES and case["route"].split(" ", 1)[1] in LEDGER["PEER_READS"]:
        if case["route"] == "POST /api/tasks":
            return status == 200 and isinstance(payload, dict) and payload.get("title") == "Route fixture task"
        return status == 200 and isinstance(payload, (list, dict))
    if scene == "role-denied" or scene == "scoped-denied":
        return status == 403
    if scene == "revoked-or-expired" and case["actor"] in {"reader-grant", "totals-token"}:
        return status == 401
    if scene == "paused" and case["actor"] == "reader-grant":
        return status == 403
    if scene == "valid" and case["actor"] == "reader-grant":
        return status == 200 and isinstance(payload, dict)
    if status == 101:
        return summary.get("websocketUpgrade") is True
    return isinstance(status, int) and 100 <= status <= 599


def wire_shape(result):
    summary, _, _ = result
    # Comparison stays in fixture memory. The selected error text and the
    # redirect location are never copied into an observation.
    fields = ("Content-Type", "Cache-Control", "Allow", "Location", "error", "sha256", "websocketUpgrade")
    return tuple(summary.get(field) for field in fields)


def live_headers_match(outcomes):
    # The native host applies no-store to successful and denied upgrades.
    # Require both exact policies and compare every remaining response field.
    if set(outcomes) != {"node", "native"}:
        return False
    reference, native = (wire_shape(outcomes[engine]) for engine in ("node", "native"))
    return reference[1] is None and native == (reference[0], "no-store", *reference[2:])


def collect(plan, rows, selected, node, native, wasm=None):
    output = []
    fingerprints = None
    with ExitStack() as stack:
        temp = Path(stack.enter_context(TemporaryDirectory(prefix="vk-authorized-bin-")))
        binary = temp / "vk"
        shutil.copy2(native, binary)
        artifacts = {"node": reference_digest(node), "native": sha256(binary.read_bytes()).hexdigest()}
        batches = {}
        for slug, case in selected.items():
            if script := LEDGER["javascript_fixture"](case):
                batches.setdefault(script, []).append(slug)
        for script, batch in batches.items():
            result = subprocess.run(
                [node, HERE / script, binary, json.dumps(sorted(batch))],
                cwd=temp, env={"HOME": str(temp), "PATH": "/usr/bin:/bin", "LANG": "C"},
                capture_output=True, check=True, timeout=240,
            )
            observations = json.loads(result.stdout)
            expected = {(slug, engine) for slug in batch
                        for engine in expected_engines(selected[slug], rows[selected[slug]["route"]])}
            if (len(observations) != len(expected)
                    or {(item["case"], item["engine"]) for item in observations} != expected):
                raise ValueError("Incomplete or unexpected JavaScript fixture output")
            for item in observations:
                item.update(LEDGER["handoff_observation"](item, selected[item["case"]]))
            output.extend(observations)
        selected = {slug: case for slug, case in selected.items() if not LEDGER["javascript_fixture"](case)}
        fixtures = {}
        needs_registry = any(
            case["route"] == "POST " + MACHINE["REVIEWER"]
            and MACHINE["collectible"](case, MACHINE["REVIEWER"]) for case in selected.values()
        )
        host_cases = {slug: case for slug, case in selected.items() if HOSTS["supported"](case)}
        hosts = {}
        if host_cases:
            for engine, executable in (("node", node), ("native", binary)):
                hosts[engine] = HOSTS["capture"](
                    ROOT, temp / ("host-" + engine), engine, executable, Fixture,
                    host_cases, rows, plan["rateLimits"], BODIES, RATE,
                )
        dispatchers = {}
        isolated = {}
        proposals = {}

        def ordinary_fixture(engine):
            if engine not in fixtures:
                executable = node if engine == "node" else binary
                registry = None
                if needs_registry:
                    executable, registry = MACHINE["registry_launcher"](temp, engine, executable)
                port = stack.enter_context(ROUTES["local_server"](ROOT, executable, engine == "native"))
                fixtures[engine] = Fixture(port, registry)
            return fixtures[engine]

        def proposal_fixture(engine, case):
            # A second brief review cannot reuse the first saved brief.
            group = "valid" if case["scenario"] == "valid" else "published"
            key = (engine, group)
            if key not in proposals:
                directory = temp / ("proposals-" + engine + "-" + group)
                directory.mkdir()
                executable = node if engine == "node" else binary
                launcher = RATE["launcher"](directory, engine, executable, {"VERITAS_DEMO_RUNNER": "1"})
                port = stack.enter_context(ROUTES["local_server"](ROOT, launcher, engine == "native"))
                proposals[key] = Fixture(port)
            return proposals[key]

        def order(slug):
            case = selected[slug]
            route, actor, scene = case["route"], case["actor"], case["scenario"]
            if actor == "bootstrap" and scene not in {"valid", "local-cookie"}:
                return 0
            if actor in MACHINE["MACHINE_ACTORS"]:
                return 4 if scene == "revoked-or-expired" else 2
            if not need_owner(case) and actor != "bootstrap":
                return 1
            if actor in {"reader-grant", "totals-token"}:
                if scene == "paused":
                    return 3
                if scene == "revoked-or-expired":
                    return 4
            if (route == "POST /api/logout" and scene in {"valid", "local-cookie"}
                    or scene == "revoked-or-expired"):
                return 5
            return 2

        body_fixtures = {}
        rate_fixtures = {}
        rate_edges = {}
        for case in selected.values():
            if RATE["supported"](case):
                rate_edges.setdefault(RATE["group"](case), set()).add(RATE["edge"](case))

        def rate_result(engine, case):
            route_group = RATE["group"](case)
            cache = (engine, route_group)
            if cache not in rate_fixtures:
                executable = node if engine == "node" else binary
                path = case["route"].removeprefix("POST ")
                key = LEDGER["RATE_KEYS"].get(path, path.removeprefix("/api/"))
                rate_fixtures[cache] = RATE["capture"](
                    ROOT, temp / f"rate-{engine}-{len(rate_fixtures)}", engine, executable,
                    ROUTES, Fixture, CREDS, plan["rateLimits"], key, case, rate_edges[route_group],
                )
            return rate_fixtures[cache].get(RATE["edge"](case))

        def health_failure():
            directory = temp / "health"
            directory.mkdir()
            data = directory / "data"
            saved = directory / "isolated"
            launcher = RATE["launcher"](directory, "native", binary, {}, data)
            with ROUTES["local_server"](ROOT, launcher, True) as port:
                def read():
                    return ROUTES["exchange"](port, "GET", "/health")

                before = read()
                data.rename(saved)
                try:
                    unavailable = read()
                finally:
                    saved.rename(data)
                recovered = read()
                unavailable[0]["restoredHealth"] = (
                    before[0]["status"] == recovered[0]["status"] == 200
                    and before[1] == recovered[1] and before[1].get("status") == "ok"
                    and unavailable[1] == {"status": "unavailable"}
                )
                return unavailable

        def isolated_fixture(engine, module):
            key = engine, module["__file__"]
            if key not in isolated:
                def fresh():
                    executable = node if engine == "node" else binary
                    port = stack.enter_context(ROUTES["local_server"](ROOT, executable, engine == "native"))
                    return Fixture(port)

                if module is FEED:
                    isolated[key] = FEED["BrowserFeedFixture"](fresh(), READERS, fresh)
                else:
                    isolated[key] = READERS["ReaderFixture"](fresh(), fresh)
            return isolated[key]

        def dispatcher_fixture(engine):
            if engine not in dispatchers:
                directory = temp / ("dispatcher-" + engine)
                directory.mkdir()
                model, endpoint = stack.enter_context(RATE["sentinel"]())
                env = RATE["fixture_environment"]("/api/agent", endpoint)
                executable = node if engine == "node" else binary
                launcher = RATE["launcher"](directory, engine, executable, env)
                port = stack.enter_context(ROUTES["local_server"](ROOT, launcher, engine == "native"))
                fixture = Fixture(port)
                fixture.dispatch_count = lambda: model.calls
                dispatchers[engine] = fixture
            return dispatchers[engine]

        def board_case(engine, case):
            executable = node if engine == "node" else binary
            with ExitStack() as scope:
                if BOARD["requires_dispatcher"](case):
                    directory = Path(scope.enter_context(TemporaryDirectory(dir=temp)))
                    model, endpoint = scope.enter_context(RATE["sentinel"]())
                    env = RATE["fixture_environment"]("/api/agent", endpoint)
                    executable = RATE["launcher"](directory, engine, executable, env)
                port = scope.enter_context(ROUTES["local_server"](ROOT, executable, engine == "native"))
                fixture = Fixture(port)
                if BOARD["requires_dispatcher"](case):
                    fixture.dispatch_count = lambda: model.calls
                return BOARD["BoardFixture"](fixture).capture(case)

        def parser_fixture(engine, case):
            size = BODIES["CONFIGURED_MIB"] if case["scenario"] in BODIES["CONFIGURED"] else 8
            key = engine, size
            if key not in body_fixtures:
                executable = node if engine == "node" else binary
                launcher, registry = MACHINE["registry_launcher"](temp, f"{engine}-parser-{size}", executable)
                port = stack.enter_context(ROUTES["local_server"](ROOT, launcher, engine == "native", str(size)))
                body_fixtures[key] = Fixture(port, registry)
            return body_fixtures[key]

        for slug in sorted(selected, key=order):
            case = selected[slug]
            row = rows[case["route"]]
            outcomes = {}
            for engine in expected_engines(case, row):
                if case["scenario"] == "store-unavailable":
                    result = health_failure()
                elif BOARD["supported"](case):
                    result = board_case(engine, case)
                elif LOCAL_AGENT["supported"](case):
                    if case["scenario"] == "valid":
                        executable = node if engine == "node" else binary
                        result = LOCAL_AGENT["one_shot"](ROOT, temp / ("legacy-" + engine), engine,
                                                         executable, ROUTES, Fixture, RATE)
                    else:
                        result = LOCAL_AGENT["unavailable"](ordinary_fixture(engine), case)
                elif ACCOUNTS["supported"](case):
                    executable = node if engine == "node" else binary
                    with ExitStack() as scope:
                        def fresh():
                            return Fixture(scope.enter_context(ROUTES["local_server"](ROOT, executable, engine == "native")))
                        result = ACCOUNTS["Accounts"](fresh, CREDS, MEMBER, engine).capture(case)
                elif PROPOSALS["supported"](case):
                    result = PROPOSALS["capture"](proposal_fixture(engine, case), case)
                elif FEED["supported"](case):
                    result = isolated_fixture(engine, FEED).capture(case)
                elif READERS["supported"](case):
                    result = isolated_fixture(engine, READERS).capture(case)
                elif HOSTS["supported"](case):
                    result = hosts[engine].get(slug)
                elif RATE["supported"](case):
                    result = rate_result(engine, case)
                elif SCOPED_ROLES["requires_dispatcher"](case):
                    result = dispatcher_fixture(engine).exchange(case, row)
                elif LEDGER["body_case"](case, plan["routes"][case["route"]]):
                    result = BODIES["exercise"](parser_fixture(engine, case), case, row)
                else:
                    result = ordinary_fixture(engine).exchange(case, row)
                if result is not None:
                    outcomes[engine] = result
            pair = list(outcomes.values())
            same_status = len(pair) == 2 and pair[0][0]["status"] == pair[1][0]["status"]
            if case["scenario"] == "public" and row["kind"] in LEDGER["PERSONAL_ASSETS"] | {"asset", "generated-worker"}:
                if fingerprints is None:
                    fingerprints = ASSETS["expected"](ROOT, wasm)
                contract_matches = ASSETS["matches"](case, outcomes, fingerprints, wire_shape)
            elif case["route"] == "WS /live/{workspace}" and same_status:
                contract_matches = live_headers_match(outcomes)
            else:
                contract_matches = not same_status or wire_shape(pair[0]) == wire_shape(pair[1])
            for engine, result in outcomes.items():
                output.append({
                    "case": slug, "engine": engine, "method": case["actual_method"],
                    "httpStatus": result[0]["status"],
                    "contract": contract_matches and result[0].get("parser", True) and check_contract(case, result, engine),
                    "fixture": "authorized-collect.py",
                })

        if fingerprints is not None and (ASSETS["inputs"](ROOT) != plan["nativeAssetSources"]
                                         or ASSETS["expected"](ROOT, wasm) != fingerprints):
            raise ValueError("Browser sources changed during collection")
        if reference_digest(node) != artifacts["node"]:
            raise ValueError("Reference artifacts changed during collection")

    return {"format": 1, "planSha256": plan["planSha256"], "artifacts": artifacts,
            "observations": sorted(output, key=lambda entry: (entry["case"], entry["engine"]))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    select = parser.add_mutually_exclusive_group(required=True)
    select.add_argument("--route", action="append", help="select one exact canonical route per occurrence")
    select.add_argument("--case", action="append", help="select one exact case identifier per occurrence")
    select.add_argument("--all", action="store_true", help="collect every case supported by this fixture")
    select.add_argument("--list", action="store_true", help="show supported cases without starting any services")
    parser.add_argument("--node", type=Path, default=shutil.which("node"))
    parser.add_argument("--native", type=Path, default=ROOT / "target/debug/vk")
    parser.add_argument("--wasm-enabled", action="store_true", help="check public WASM assets on the candidate")
    parser.add_argument("--wasm-file", type=Path, help="absolute Personal module path used in the native build")
    args = parser.parse_args()
    if args.wasm_file and not args.wasm_enabled:
        parser.error("--wasm-file requires --wasm-enabled")
    try:
        plan, rows = plan_input()
        if args.route and set(args.route) - rows.keys():
            raise ValueError("Unknown route selection")
        selection = {
            slug: case for slug, case in plan["cases"].items()
            if (not args.route or case["route"] in args.route) and (not args.case or slug in args.case)
            and slug in plan["collectorCases"]
            and (args.wasm_enabled or rows[case["route"]]["kind"] != "optional-asset"
                 or case["scenario"] not in {"public", "team-denied"})
        }
        if args.case and set(args.case) - selection.keys():
            raise ValueError("Unknown case or fixture unavailable for this profile")
        if args.list:
            print(json.dumps(sorted(selection), indent=2))
            return
        if not args.node or not args.node.is_file() or not args.native.is_file():
            raise ValueError("Need a Node executable and compiled vk executable")
        wasm = None
        if args.wasm_enabled:
            wasm = args.wasm_file or ROOT / "target/wasm32-unknown-unknown/release/veritas_browser.wasm"
        print(json.dumps(collect(plan, rows, selection, args.node.resolve(), args.native.resolve(), wasm),
                         indent=2, sort_keys=True))
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        parser.exit(2, f"Authorized trace collection stopped ({type(error).__name__}).\n")


if __name__ == "__main__":
    sys.exit(main())
