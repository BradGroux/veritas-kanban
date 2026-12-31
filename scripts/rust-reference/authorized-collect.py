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
from uuid import uuid4

HERE = Path(__file__).resolve().parent
LEDGER = runpy.run_path(str(HERE / "authorized-ledger.py"))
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
    def __init__(self, port):
        self.port = port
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
        if role not in {"member", "target"}:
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
        expected = "member" if role == "target" else role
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

    def role_body(self, path, scene, headers):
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
                return {"workspace": workspace, "action": "send", "project": -1,
                        "request": str(uuid4()), "body": "Role boundary fixture"}
            return {"workspace": workspace, "action": "list", "project": -1}
        if path == "/api/workspace":
            if self.create_task() is None:
                return None
            return {"workspace": workspace, "action": "read", "resource": "projects"}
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
        if path == "/api/invite":
            return {"label": "Role boundary invite"}
        if path in {"/api/role", "/api/remove", "/api/resetMember"}:
            if (target := self.join_role("target")) is None:
                return None
            return {"id": target["X-Veritas-User"],
                    **({"role": "viewer", "previous": "member"} if path == "/api/role" else {})}
        if path == "/api/revoke":
            reply, _, _ = self.call("/api/invite", {"label": "Pending role boundary invite"})
            if reply["status"] != 200:
                return None
            _, state, _ = self.call("/api/state")
            invitations = [row for row in state.get("invites", []) if row.get("label") == "Pending role boundary invite"]
            return {"id": invitations[-1]["id"]} if invitations else None
        if path in {"/api/issueToken", "/api/revokeToken"}:
            if path == "/api/revokeToken" and not self.grant_headers("totals-token"):
                return None
            status, state, _ = self.call("/api/state")
            if status["status"] != 200:
                return None
            body = {"revision": state["revision"]}
            return {**body, "label": "Role boundary token"} if path == "/api/issueToken" else (
                {**body, "id": self.totals_id} if self.totals_id else None
            )
        return {}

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
        if method == "POST":
            size = LIMITS.get((route, actor, scene))
            body = ROUTES["fixture_body"](size) if size else {}
            if actor in LEDGER["ENTRY"].values():
                body = self.credential(actor)
            if actor in ROLES and scene in {"valid", "role-denied", "scoped-denied"}:
                body = self.role_body(row["path"], scene, headers)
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
        return ROUTES["exchange"](
            self.port, method, path, body=body, headers=headers, origin=origin,
            fingerprint=kind in {"asset", "generated-worker", "optional-asset"} and method == "GET",
        )


def check_contract(case, current, engine):
    summary, payload, cookie = current
    status = summary["status"]
    scene = case["scenario"]
    if scene == "local-cookie":
        if not cookie:
            return False
        flags = ROUTES["cookie_summary"](cookie)
        clearing = case["route"] == "POST /api/logout"
        return flags == {
            "HttpOnly": True, "Path": "/", "SameSite": "Lax", "Secure": False,
            "Max-Age": "0" if clearing else "1209600", "hasValue": not clearing,
            "nameClass": "vk7" if engine == "node" else "vk7_preview_<workspace>",
        }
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


def collect(plan, rows, selected, node, native):
    output = []
    with ExitStack() as stack:
        temp = Path(stack.enter_context(TemporaryDirectory(prefix="vk-authorized-bin-")))
        binary = temp / "vk"
        shutil.copy2(native, binary)
        artifacts = {"node": reference_digest(node), "native": sha256(binary.read_bytes()).hexdigest()}
        fixtures = {
            "node": Fixture(stack.enter_context(ROUTES["local_server"](ROOT, node, False))),
            "native": Fixture(stack.enter_context(ROUTES["local_server"](ROOT, binary, True))),
        }

        def order(slug):
            case = selected[slug]
            route, actor, scene = case["route"], case["actor"], case["scenario"]
            if actor == "bootstrap" and scene not in {"valid", "local-cookie"}:
                return 0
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

        for slug in sorted(selected, key=order):
            case = selected[slug]
            row = rows[case["route"]]
            outcomes = {}
            for engine in expected_engines(case, row):
                result = fixtures[engine].exchange(case, row)
                if result is not None:
                    outcomes[engine] = result
            pair = list(outcomes.values())
            same_status = len(pair) == 2 and pair[0][0]["status"] == pair[1][0]["status"]
            contract_matches = not same_status or wire_shape(pair[0]) == wire_shape(pair[1])
            for engine, result in outcomes.items():
                output.append({
                    "case": slug, "engine": engine, "method": case["actual_method"],
                    "httpStatus": result[0]["status"],
                    "contract": contract_matches and check_contract(case, result, engine),
                    "fixture": "authorized-collect.py",
                })

        if reference_digest(node) != artifacts["node"]:
            raise ValueError("Reference artifacts changed during collection")

    return {"format": 1, "planSha256": plan["planSha256"], "artifacts": artifacts,
            "observations": sorted(output, key=lambda entry: (entry["case"], entry["engine"]))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    select = parser.add_mutually_exclusive_group(required=True)
    select.add_argument("--route", action="append", help="select one exact canonical route per occurrence")
    select.add_argument("--all", action="store_true", help="collect every case supported by this fixture")
    select.add_argument("--list", action="store_true", help="show supported cases without starting any services")
    parser.add_argument("--node", type=Path, default=shutil.which("node"))
    parser.add_argument("--native", type=Path, default=ROOT / "target/debug/vk")
    parser.add_argument("--wasm-enabled", action="store_true", help="check public WASM assets on the candidate")
    args = parser.parse_args()
    try:
        plan, rows = plan_input()
        if args.route and set(args.route) - rows.keys():
            raise ValueError("Unknown route selection")
        selection = {
            slug: case for slug, case in plan["cases"].items()
            if (not args.route or case["route"] in args.route) and slug in plan["collectorCases"]
            and (args.wasm_enabled or rows[case["route"]]["kind"] != "optional-asset"
                 or case["scenario"] != "public")
        }
        if args.list:
            print(json.dumps(sorted(selection), indent=2))
            return
        if not args.node or not args.node.is_file() or not args.native.is_file():
            raise ValueError("Need a Node executable and compiled vk executable")
        print(json.dumps(collect(plan, rows, selection, args.node.resolve(), args.native.resolve()),
                         indent=2, sort_keys=True))
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        parser.exit(2, f"Authorized trace collection stopped ({type(error).__name__}).\n")


if __name__ == "__main__":
    sys.exit(main())
