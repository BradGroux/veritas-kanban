#!/usr/bin/env python3
"""Plan and reconcile sanitized RS08 route observations without starting a service."""

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import runpy
import sys
from typing import NamedTuple

HERE = Path(__file__).resolve().parent
ASSETS = runpy.run_path(str(HERE / "authorized-assets.py"))
BODIES = runpy.run_path(str(HERE / "authorized-bodies.py"))
INVENTORY = HERE.parents[1] / "docs/v7/rust/routes.json"
BINDINGS = HERE / "authorized-fixtures.json"
ROLES = ("owner", "admin", "member", "reviewer", "viewer")
METHODS = ("GET", "HEAD", "POST", "OPTIONS")
HISTORICAL_ENGINES = {"reference": "node", "native": "native"}
SHA256 = re.compile(r"[a-f0-9]{64}")
HANDOFF_CASE = "POST /api/agent/handoff|owner|valid"
HANDOFF_DIFFERENCE = "approved-reference-difference"

# Entry-point boundaries. Cases that are scoped by action, project, target or
# provider use role-operation and scoped-denied, allowing a fixture to exercise
# each branch without assuming the whole route is allowed or forbidden.
OWNER = {
    "/api/backups", "/api/connections/owner", "/api/connections/reader",
    "/api/migration-receipt", "/api/role", "/api/remove", "/api/resetMember",
    "/api/git", "/api/pi/check", "/api/tailscale", "/api/native/jobs",
    "/api/agent", "/api/agent/attempts", "/api/agent/capacity",
    "/api/agent/handoff", "/api/agent/monitor", "/api/retention",
}
ADMIN = {
    "/api/audit", "/api/invite", "/api/revoke", "/api/issueToken",
    "/api/revokeToken", "/api/chat/workspace-models", "/api/recurring",
    "/api/agents",
}
SCOPED = {
    "/api/agent/cancel", "/api/agent/controls", "/api/agent/launch",
    "/api/agent/status", "/api/assignments", "/api/browsers",
    "/api/chat/connection", "/api/chat/oauth", "/api/defaultAgent",
    "/api/links", "/api/recordings", "/api/restore-field",
    "/api/reviews", "/api/revoke-browser", "/api/room", "/api/save",
    "/api/save-inbox", "/api/squad", "/api/tasks", "/api/transfer-settings",
    "/api/workflow/runs", "/api/workspace",
}
ENTRY = {
    "/api/setup": "bootstrap",
    "/api/join": "invite-holder",
    "/api/login": "login-user",
    "/api/recover": "recovery-holder",
}
RATE_KEYS = {
    **{path: "authentication" for path in ENTRY},
    "/api/agent": "agent-submit-or-handoff",
    "/api/agent/launch": "agent-submit-or-handoff",
    "/api/agent/handoff": "agent-submit-or-handoff",
}
PROVIDER = {
    "/api/agent", "/api/agent/launch", "/api/agent/controls", "/api/agent/monitor",
    "/api/chat/oauth", "/api/chat/connection", "/api/pi/check", "/api/tailscale",
    "/api/git", "/api/backups", "/chat/oauth/google",
}
PERSONAL_ASSETS = {"optional-asset", "native-personal-asset"}
PUBLIC = PERSONAL_ASSETS | {"asset", "generated-worker", "redirect", "http-fallback", "retired"}
# Native additions have no Node entry, so their session check is named here.
NATIVE_SESSIONS = {"/api/native/jobs", "/api/native/coding", "/api/retention", "/api/agents"}
SESSION_AUTH = {"browser-session", "origin-only", "session-or-local-reader"}
GRANTS = {
    "local-caller": "caller-grant", "local-worker": "worker-grant",
    "local-reviewer": "reviewer-grant", "bearer-totals": "totals-token",
    "bearer-agent": "agent-token",
}


ANONYMOUS = {
    "public", "reference-absent", "anonymous-empty-body", "invalid-state",
    "no-credential", "anonymous-missing-version", "signed-out",
}
LIMITS = {
    ("POST /api/connections/caller", "anonymous", "body-exact"): 131072,
    ("POST /api/connections/caller", "anonymous", "body-over"): 131073,
    ("POST /api/save", "owner", "body-exact"): 8388608,
    ("POST /api/save", "owner", "body-over"): 8388609,
}
SESSION_CHECKS = {
    ("POST /api/setup", "bootstrap", "valid"),
    ("POST /api/setup", "bootstrap", "local-cookie"),
    ("GET /api/state", "owner", "valid"),
    ("POST /api/logout", "owner", "valid"),
    ("POST /api/logout", "owner", "local-cookie"),
    ("GET /api/state", "owner", "revoked-or-expired"),
}
TRANSPORT = {
    "foreign-origin", "no-origin", "untrusted-forwarding", "query-path",
    "untrusted-x-forwarding", "untrusted-tailscale-identity",
    "foreign-workspace", "localhost-alias", "wrong-mime", "mime-with-charset",
    "wrong-actor", "missing-version", "unknown-version", "query", "wrong-route",
}
TRANSIENT_READS = {
    "GET /api/connections/capabilities", "GET /api/changes", "WS /live/{workspace}",
}
# Authenticated requests to these routes require dedicated synthetic fixtures.
# Keep them out of the ordinary dispatcher even when the request should fail.
HOST_ACTIONS = {"/api/tailscale", "/api/git", "/api/pi/check", "/api/backups"}

PEER_READS = {
    "/api/state", "/api/personal", "/api/operations", "/api/changes", "/api/connections/capabilities",
    "/api/activity", "/api/metrics", "/api/tasks", "/api/assignments", "/api/links",
    "/api/history", "/api/workspace", "/api/room", "/api/browsers", "/api/recordings",
    "/api/squad", "/api/connections/reader", "/api/connections/owner", "/api/audit", "/api/native/coding",
    "/api/retention",
}
ROLE_WRITES = {"/api/invite", "/api/revoke", "/api/role", "/api/remove", "/api/resetMember",
               "/api/issueToken", "/api/revokeToken"}
ROLE_OPERATIONS = ROLE_WRITES | {
    "/api/revoke-browser", "/api/save-inbox", "/api/transfer-settings",
    "/api/recurring", "/api/reviews",
}
ROLE_DENIALS = ROLE_WRITES | {"/api/audit", "/api/retention", "/api/agents", "/api/connections/owner", "/api/connections/reader", "/api/recurring"}
SCOPED_OPERATIONS = {"/api/browsers", "/api/revoke-browser", "/api/transfer-settings"}
EDIT_DENIALS = {"/api/tasks", "/api/assignments", "/api/links", "/api/room"}
REVOKED_READS = {"/api/state", "/api/operations", "/api/changes", "/api/connections/capabilities"}
MACHINE = runpy.run_path(str(HERE / "authorized-grants.py"))
SCOPED_ROLES = runpy.run_path(str(HERE / "authorized-roles.py"))
BOARD = runpy.run_path(str(HERE / "authorized-board.py"))
LOCAL_AGENT = runpy.run_path(str(HERE / "authorized-local-agent.py"))
CHAT_CASES = frozenset(json.loads((HERE / "authorized-chat.json").read_text()))
ACCOUNTS = runpy.run_path(str(HERE / "authorized-accounts.py"))
PROPOSALS = runpy.run_path(str(HERE / "authorized-proposals.py"))
FEED = runpy.run_path(str(HERE / "authorized-feed.py"))
READERS = runpy.run_path(str(HERE / "authorized-readers.py"))
HOSTS = runpy.run_path(str(HERE / "authorized-hosts.py"))
RATE = runpy.run_path(str(HERE / "authorized-rate.py"))


def body_case(case, route_row):
    return (case["route"].split(" ", 1)[1] not in HOST_ACTIONS
            and (case["route"], case["actor"], case["scenario"]) not in LIMITS
            and BODIES["supported"](case, route_row))


def javascript_fixture(case):
    route, actor, scene = (case[name] for name in ("route", "actor", "scenario"))
    if scene == "valid" and (route, actor) in {
        ("POST /api/native/jobs", "owner"), ("POST /api/native/worker", "worker-grant"),
    }:
        return "jobs.mjs"
    if route == "POST /api/agent/tasks" and (actor == "agent-token" or scene == "wrong-credential-class"):
        return "agent-tasks.mjs"
    if route == "POST /api/agents" and scene == "valid":
        return "agent-tasks.mjs"
    if route == "WS /live/{workspace}":
        if scene in {"restart-reconnect", "old-cursor-after-restore"}:
            return "live-recovery.mjs"
        if scene in {"valid", "role-changed-live", "oversize-message", "stalled-reader"}:
            return "live-wire.mjs"
    if case_key(route, actor, scene) in CHAT_CASES:
        return "authorized-chat.mjs"
    if actor == "owner" and (
        scene == "valid" and route in {"POST /api/agent/attempts", "POST /api/agent/capacity", "POST /api/agent/handoff"}
        or scene == "scoped-denied" and route == "POST /api/agent/status"
    ):
        return "authorized-handoff.mjs"
    if route == "POST /api/agent/monitor" and (
        actor in ROLES[1:] and scene == "role-denied"
        or actor == "owner" and scene in {"valid", "rate-boundary", "rate-over", "unavailable-dependency"}
    ):
        return "authorized-monitor.mjs"
    if (actor in ROLES and scene == "valid"
            and route in {"POST /api/agent/" + part for part in ("controls", "launch", "status", "cancel")}):
        return "live-attempts.mjs" if actor == "owner" else "authorized-agents.mjs"
    if actor == "team-owner":
        return "authorized-team.mjs"
    return None


def collectible_case(case, route_row):
    route, actor, scenario = (case[name] for name in ("route", "actor", "scenario"))
    kind = route_row["kind"]
    path = route.split(" ", 1)[1]
    if actor != "team-owner" and javascript_fixture(case):
        return True
    if BOARD["supported"](case) or LOCAL_AGENT["supported"](case):
        return True
    if route == "GET /health" and scenario == "store-unavailable":
        return True
    if actor != "anonymous" and path in HOST_ACTIONS:
        return HOSTS["supported"](case) or (actor == "team-owner" and scenario == "team-scope")
    if actor == "team-owner":
        return scenario in {"team-scope", "team-cookie", "team-denied"}
    if (MACHINE["collectible"](case, path) or SCOPED_ROLES["supported"](case)
            or RATE["supported"](case) or READERS["supported"](case) or FEED["supported"](case)
            or PROPOSALS["supported"](case) or ACCOUNTS["supported"](case)):
        return True
    if actor in ROLES and (route_row["auth"] in SESSION_AUTH or path in NATIVE_SESSIONS):
        if scenario == "valid" and path in PEER_READS | ROLE_OPERATIONS | {"/api/logout"}:
            return path != "/api/reviews" or actor != "viewer"
        if scenario == "role-denied" and path in ROLE_DENIALS:
            return True
        if scenario == "scoped-denied":
            if path in SCOPED_OPERATIONS:
                return True
            if path == "/api/reviews":
                return actor == "viewer"
            return actor in {"viewer", "reviewer"} and path in EDIT_DENIALS and (
                actor == "viewer" or path != "/api/room"
            )
        if scenario in {"wrong-actor", "foreign-workspace", "revoked-or-expired"}:
            return case["actual_method"] == "POST" or path in REVOKED_READS or path == "/api/personal"
    if kind in PERSONAL_ASSETS and scenario == "public":
        return True
    if (route, actor, scenario) in SESSION_CHECKS | LIMITS.keys():
        return True
    if case["category"] == "method":
        return actor in {"anonymous", "owner", "reader-grant", "totals-token", *ENTRY.values()}
    if actor == "anonymous" and scenario in ANONYMOUS | TRANSPORT | {"retired-no-origin"}:
        return True
    if actor.startswith("synthetic-") and scenario == "wrong-route":
        return True
    if actor == "owner":
        if scenario == "empty-body-or-default-query":
            return kind == "api"
        if scenario == "wrong-actor":
            return route == "POST /api/history"
        if scenario in TRANSPORT:
            return (scenario not in {"missing-version", "unknown-version"} or
                    route in TRANSIENT_READS)
        return (scenario == "valid" and route in TRANSIENT_READS or
                scenario == "upgrade" and kind == "websocket" or
                scenario == "public" and kind in {"http-fallback", "retired"})
    if actor == "reader-grant":
        if route == "POST /api/history":
            return scenario == "wrong-credential-class"
        return scenario in {
            "valid", "foreign-origin", "untrusted-forwarding", "mixed-browser-credential",
            "revoked-or-expired", "paused",
        }
    if actor == "totals-token":
        return scenario in {
            "valid", "foreign-origin", "untrusted-forwarding", "mixed-browser-credential", "revoked-or-expired",
        }
    return actor in ENTRY.values() and scenario in TRANSPORT


class Case(NamedTuple):
    actor: str
    scenario: str
    category: str
    actual_method: str
    expect_status: int | None = None
    capability: str | None = None
    engine: str | None = None


def unique_object(pairs):
    value = {}
    for key, entry in pairs:
        if key in value:
            raise ValueError("Duplicate JSON field")
        value[key] = entry
    return value


def read_json(path):
    return json.loads(path.read_bytes(), object_pairs_hook=unique_object)


def digest(data):
    return sha256(data).hexdigest()


def key(row):
    return row["method"] + " " + row["path"]


def case_key(route, actor, scenario):
    return "|".join((route, actor, scenario))


def owner_allowed(path, role):
    return role == "owner" or path in ADMIN and role == "admin"


def route_cases(row, policy):
    kind, method, path = (row[k] for k in ("kind", "method", "path"))
    ref = row["reference"] or {}
    auth = ref.get("auth")
    if path in NATIVE_SESSIONS:
        auth = "browser-session"
    if path == "/api/native/worker":
        auth = "local-worker"
    if path == "/api/agent/tasks":
        auth = "bearer-agent"

    result = []

    def add(actor, scenario, category, status=None, capability=None, actual_method=method, engine=None):
        result.append(Case(actor, scenario, category, actual_method, status, capability, engine))

    if kind in PERSONAL_ASSETS:
        capability = "personal-wasm-build" if kind == "optional-asset" else None
        add("anonymous", "public", "positive", 200, capability, engine="native")
        add("anonymous", "reference-absent", "positive", 404, engine="node")
        add("team-owner", "team-denied", "denial", 403, "private-https-fixture", engine="native")
        if path == "/personal/worker.js":
            add("anonymous", "query-path", "transport", 404)
    elif kind in PUBLIC:
        add("anonymous", "public", "positive", ref.get("status", 200))
        if kind == "retired":
            add("anonymous", "retired-no-origin", "transport", 410)
        if kind in {"http-fallback", "retired"}:
            add("owner", "public", "positive", ref.get("status") or 404)
    elif path == "/health":
        add("anonymous", "public", "positive", 200)
        add("anonymous", "store-unavailable", "denial", 503)
    elif kind == "oauth-callback":
        add("anonymous", "invalid-state", "denial", 303)
        add("team-member", "linked-provider", "positive", 303, "approved-provider-fixture")
    elif kind == "websocket":
        add("anonymous", "no-credential", "denial", 403)
        add("owner", "upgrade", "positive", 101)
        for role in ROLES:
            add(role, "valid", "positive", 101)
            add(role, "role-changed-live", "denial")
        for scenario, category, status in (
            ("foreign-workspace", "denial", 403), ("no-origin", "denial", 403),
            ("query", "denial", 403), ("oversize-message", "limit", None),
            ("stalled-reader", "limit", None), ("restart-reconnect", "positive", 101),
            ("old-cursor-after-restore", "denial", None),
        ):
            add("owner", scenario, category, status)
    elif auth == "auth":
        add(ENTRY[path], "valid", "positive")
        add("anonymous", "invalid-or-used-credential", "denial")
    elif auth in GRANTS:
        grant = GRANTS[auth]
        add(grant, "valid", "positive")
        add(grant, "revoked-or-expired", "denial")
        add(grant, "foreign-workspace", "denial")
        if grant in {"totals-token", "agent-token"}:
            add(grant, "mixed-browser-credential", "positive", 200)
        else:
            add(grant, "mixed-browser-credential", "denial")
        add("owner", "wrong-credential-class", "denial")
        add("anonymous", "no-credential", "denial")
    elif auth in SESSION_AUTH:
        add("anonymous", "signed-out" if auth == "origin-only" else "no-credential",
            "positive" if auth == "origin-only" else "denial")
        for role in ROLES:
            if path in OWNER | ADMIN and not owner_allowed(path, role):
                add(role, "role-denied", "denial")
            else:
                # A well-formed request can still require a more privileged role.
                restricted = (
                    path == "/api/defaultAgent" and role != "owner"
                    or path == "/api/reviews" and role == "viewer"
                    or role in {"viewer", "reviewer"} and path in {
                        "/api/restore-field", "/api/workflow/runs", "/api/agent/controls",
                        "/api/agent/launch", "/api/agent/status", "/api/agent/cancel",
                        "/api/chat/connection", "/api/chat/oauth",
                    }
                )
                add(role, "valid", "denial" if restricted else "positive", 403 if restricted else None)
                if path in SCOPED and (role != "owner" or path in {"/api/agent/status", "/api/agent/cancel", "/api/chat/oauth", "/api/chat/connection"}):
                    add(role, "scoped-denied", "denial")
            add(role, "foreign-workspace", "denial", 404 if auth != "origin-only" or path in {"/api/state", "/api/personal"} else None)
            add(role, "revoked-or-expired", "denial",
                200 if path == "/api/state" else 401 if path in REVOKED_READS or method == "POST" else None)
            if method == "POST":
                add(role, "wrong-actor", "denial", 409)
        if auth == "session-or-local-reader":
            add("reader-grant", "valid", "positive")
            add("reader-grant", "revoked-or-expired", "denial")
            add("reader-grant", "mixed-browser-credential", "denial")
            add("reader-grant", "paused", "denial")
    else:
        raise ValueError("Unclassified route authorization")

    if kind != "websocket":
        for alternate in METHODS:
            if alternate != method:
                add("anonymous", "method-" + alternate.lower(), "method", actual_method=alternate)
                if auth in SESSION_AUTH | set(GRANTS) or auth == "auth" or kind == "oauth-callback":
                    if auth == "auth":
                        actor = ENTRY[path]
                    elif kind == "oauth-callback":
                        actor = "team-member"
                    else:
                        actor = GRANTS.get(auth, "owner")
                    add(actor, "method-" + alternate.lower(), "method", actual_method=alternate)
                    if auth == "session-or-local-reader":
                        add("reader-grant", "method-" + alternate.lower(), "method", actual_method=alternate)

    # The transport distinguishes denied request provenance from route-specific
    # authorization. Retired requests and the plain live GET have fixed fallbacks.
    origin_actor = GRANTS.get(auth) or ENTRY.get(path) or (
        "owner" if auth in SESSION_AUTH else "anonymous"
    )
    if kind not in {"retired", "http-fallback", "websocket", "native-only"} or auth:
        add(origin_actor, "foreign-origin", "transport", 403)
        if method == "POST":
            add(origin_actor, "no-origin", "transport")
        if kind in PERSONAL_ASSETS | {"api", "generated-worker", "oauth-callback"}:
            add(origin_actor, "untrusted-forwarding", "transport", 403)
    if auth == "session-or-local-reader":
        add("reader-grant", "foreign-origin", "transport", 403)
        add("reader-grant", "untrusted-forwarding", "transport", 403)
    if auth in SESSION_AUTH and kind == "api":
        add("team-owner", "team-scope", "transport", capability="private-https-fixture")

    body = ref.get("body")
    if body or kind == "native-only" and method == "POST":
        for name, category, expected in (
            ("body-exact", "limit", None), ("body-over", "limit", 413),
            ("chunked-body-over", "limit", 413), ("malformed-json", "validation", None),
            ("wrong-mime", "validation", None),
        ):
            add(origin_actor, name, category, expected)
        if body == "save":
            add(origin_actor, "configured-body-exact", "limit")
            add(origin_actor, "configured-body-over", "limit", 413)
            add("anonymous", "configured-body-without-session", "limit", 413)
    if version := ref.get("version"):
        if path.startswith("/api/connections/caller/v1/"):
            # Named v1 input uses a strict schema and gets version 1 from
            # commandFor. The generic caller's body version is a different case.
            add(origin_actor, "extra-body-version", "version")
            add(origin_actor, "unknown-path-version", "version")
        else:
            add(origin_actor, "unknown-version", "version", version["mismatchStatus"])
            add(origin_actor, "missing-version", "version")
    rate = RATE_KEYS.get(path, path.removeprefix("/api/"))
    if rate in policy["json"]["rateLimits"]:
        add(origin_actor, "rate-boundary", "limit")
        add(origin_actor, "rate-over", "limit", 429)
        if rate == "authentication":
            add(origin_actor, "installation-rate-boundary", "limit")
            add(origin_actor, "installation-rate-over", "limit", 429)

    if path in {"/api/setup", "/api/login", "/api/recover", "/api/logout", "/api/password"}:
        add(ENTRY.get(path, "owner"), "local-cookie", "cookie")
        add("team-owner", "team-cookie", "cookie", capability="private-https-fixture")
    if path in PROVIDER:
        add("team-member" if path.startswith("/api/chat/") else "owner",
            "unavailable-dependency", "denial", capability="offline-fixture")
    if path == "/api/changes":
        for actor in (*ROLES, "reader-grant"):
            for scenario, expected in (("conditional-page", 304), ("expired-cursor", 410), ("paged-replay", 200)):
                add(actor, scenario, "limit", expected)
        add("reader-grant", "budget-over", "limit", 429)
    for operation in ref.get("openAPI", []):
        for status in operation["responses"]:
            expected = None if status == "default" else int(status)
            # The published response describes operation-specific evidence,
            # so an unrelated anonymous 403 cannot satisfy the obligation.
            reader = path == "/api/changes" or (
                path == "/api/connections/capabilities" and status in {"403", "429"}
            )
            add("reader-grant" if reader else origin_actor,
                "published-" + status, "protocol", expected)

    return result


# These are probe labels defined in routes.py. The tuple identifies the
# effective credential, not the name of the JavaScript/Python client variable.
HISTORICAL = {
    "setup": ("POST /api/setup", "bootstrap", "valid"),
    "state": ("GET /api/state", "owner", "valid"),
    "live": ("WS /live/{workspace}", "owner", "valid"),
    "liveQuery": ("WS /live/{workspace}", "owner", "query"),
    "liveWithoutOrigin": ("WS /live/{workspace}", "owner", "no-origin"),
    "historyWrongActor": ("POST /api/history", "owner", "wrong-actor"),
    "stateWrongWorkspace": ("GET /api/state", "owner", "foreign-workspace"),
    "capabilitiesVersion1": ("GET /api/connections/capabilities", "owner", "valid"),
    "capabilitiesVersionMissing": ("GET /api/connections/capabilities", "owner", "missing-version"),
    "feedVersionInvalid": ("GET /api/changes", "owner", "unknown-version"),
    "feedVersionMissing": ("GET /api/changes", "owner", "missing-version"),
    "reader-issue": ("POST /api/connections/reader", "owner", "valid"),
    "reader-capabilities": ("GET /api/connections/capabilities", "reader-grant", "valid"),
    "reader-feed": ("GET /api/changes", "reader-grant", "valid"),
    "reader-mixed-cookie": ("GET /api/changes", "reader-grant", "mixed-browser-credential"),
    "reader-paused": ("GET /api/changes", "reader-grant", "paused"),
    "reader-old-code": ("GET /api/changes", "reader-grant", "revoked-or-expired"),
    "reader-after-logout": ("GET /api/changes", "reader-grant", "revoked-or-expired"),
    "reader-new-code": ("GET /api/changes", "reader-grant", "valid"),
    "reader-write-denied": ("POST /api/history", "reader-grant", "wrong-credential-class"),
    "logout": ("POST /api/logout", "owner", "valid"),
    "revokedCookie": ("GET /api/state", "owner", "revoked-or-expired"),
    "owner-save-body-8388608": ("POST /api/save", "owner", "body-exact"),
    "owner-save-body-8388609": ("POST /api/save", "owner", "body-over"),
    "get-foreign-origin": ("GET /api/state", "anonymous", "foreign-origin"),
    "get-forwarded": ("GET /api/state", "anonymous", "untrusted-forwarding"),
    "get-x-forwarded": ("GET /api/state", "anonymous", "untrusted-x-forwarding"),
    "get-fake-tailscale": ("GET /api/state", "anonymous", "untrusted-tailscale-identity"),
    "retired-without-origin": ("POST /api/automation/{task}/complete", "anonymous", "retired-no-origin"),
}
HISTORICAL_SHARED = {
    "get-localhost": ("GET /api/state", "anonymous", "localhost-alias", "transport"),
    "get-other-workspace": ("GET /api/state", "anonymous", "foreign-workspace", "denial"),
    "get-state-query": ("GET /api/state", "anonymous", "query-path", "transport"),
    "get-feed-query": ("GET /api/changes", "anonymous", "query-path", "transport"),
    "get-worker-query": ("GET /personal-worker.js", "anonymous", "query-path", "transport"),
    "post-content-type-charset": ("POST /api/history", "anonymous", "mime-with-charset", "validation"),
    "post-content-type-text": ("POST /api/history", "anonymous", "wrong-mime", "validation"),
    "post-without-origin": ("POST /api/history", "anonymous", "no-origin", "transport"),
    "caller-body-131072": ("POST /api/connections/caller", "anonymous", "body-exact", "limit"),
    "caller-body-131073": ("POST /api/connections/caller", "anonymous", "body-over", "limit"),
}
HISTORICAL_SHARED.update({
    "get-" + label + "-wrong-route": ("GET /api/state", "synthetic-" + label + "-credential", "wrong-route", "denial")
    for label in ("bearer", "reader", "worker", "caller", "reviewer")
})
HISTORICAL_MANAGE = ("reader-list", "reader-pause", "reader-resume", "reader-rotate")


def status(value):
    if type(value) is not int or not 100 <= value <= 599:
        raise ValueError("Invalid HTTP status")
    return value


def saved_status(probe, request_method=None):
    def extract(value):
        if request_method is not None:
            value = value.get(request_method, {})
        return status(value["status"]) if "status" in value else None

    if "both" in probe:
        value = extract(probe["both"])
        return {"node": value, "native": value} if value is not None else {}
    pairs = {}
    for source, engine in HISTORICAL_ENGINES.items():
        value = extract(probe.get(source, {}))
        if value is not None:
            pairs[engine] = value
    return pairs


def historical(plan, raw):
    """Project historical probes to HTTP statuses. Ignore bodies and headers."""
    cases = plan["cases"]

    def attach(slug, label, values):
        if values:
            cases[slug].setdefault("historical", []).append({"probe": label, "httpStatus": values})

    for slug, entry in cases.items():
        route = entry["route"]
        actual = entry["actual_method"]
        if entry["actor"] == "anonymous" and entry["scenario"] in {
            "public", "invalid-state", "anonymous-empty-body",
            "anonymous-missing-version", "signed-out", "no-credential",
        } | {"method-" + method.lower() for method in METHODS}:
            dedicated_probe = (
                (actual == "POST" and route.startswith("POST ") and plan["routes"][route]["kind"] in {"api", "native-only"})
                or route == "GET /api/connections/capabilities" and actual == "GET"
            )
            if dedicated_probe and entry["scenario"] not in {"anonymous-empty-body", "anonymous-missing-version"}:
                continue
            values = saved_status(raw["perRoute"].get(route, {}), actual)
            if plan["routes"][route]["kind"] == "optional-asset" and entry["scenario"] == "public":
                # The saved candidate may have been built without WASM.
                entry["historicalProfile"] = "wasm-availability-unspecified"
            attach(slug, "perRoute", values)
        if entry["scenario"] == "reference-absent":
            values = saved_status(raw["perRoute"].get(route, {}), actual)
            attach(slug, "perRoute", {engine: observed for engine, observed in values.items() if engine == "node"})

    for bucket in ("browserSession", "sharedBoundaries"):
        for label, probe in raw[bucket].items():
            values = saved_status(probe)
            if label in HISTORICAL:
                slug = case_key(*HISTORICAL[label])
                attach(slug, label, values)
            elif label in HISTORICAL_SHARED:
                attach(case_key(*HISTORICAL_SHARED[label][:3]), label, values)
            elif label in HISTORICAL_MANAGE:
                attach(case_key("POST /api/connections/reader", "owner", label),
                       label, values)
            elif label.startswith(("owner-get ", "owner-empty ")):
                method, _, path = label.partition(" ")
                method = {"owner-get": "GET", "owner-empty": "POST"}[method]
                route = f"{method} {path}"
                # An empty request is an observation of validation or dispatch.
                # A 2xx does not imply that the authorized operation was tested.
                attach(case_key(route, "owner", "empty-body-or-default-query"), label, values)

    # Setup/logout probes include cookie attributes. Retain only the comparison
    # of the exact contract, excluding both the names and the issued values.
    for label in ("setup", "logout"):
        slug = case_key(*HISTORICAL[label][:2], "local-cookie")
        expected_age = 1209600 if label == "setup" else 0
        checks = {}
        for source, engine in HISTORICAL_ENGINES.items():
            reply = raw["browserSession"].get(label, {}).get(source, {})
            cookie = reply.get("cookie")
            if isinstance(cookie, dict):
                checks[engine] = (
                    cookie.get("HttpOnly") is True and cookie.get("Secure") is False
                    and cookie.get("Path") == "/" and cookie.get("SameSite") == "Lax"
                    and cookie.get("Max-Age") == str(expected_age)
                    and cookie.get("hasValue") is (expected_age != 0)
                    and cookie.get("nameClass") == ("vk7" if engine == "node" else "vk7_<workspace>")
                )
        attach(slug, label, saved_status(raw["browserSession"].get(label, {})))
        if checks:
            cases[slug]["historicalCookieAttributes"] = checks


def build_plan(inventory_path=INVENTORY, bindings_path=BINDINGS):
    inventory_bytes = inventory_path.read_bytes()
    inventory = json.loads(inventory_bytes)
    if inventory["format"] != 1:
        raise ValueError("Unsupported route inventory format")

    cases = {}
    routes = {}
    probes = inventory["localProbes"]
    plans = {
        name: {"sha256": digest((HERE / name).read_bytes()), "engines": ["node", "native"]}
        for name in ("routes.py", "authorized-collect.py", "authorized-assets.py", "authorized-grants.py",
                     "authorized-bodies.py", "authorized-roles.py", "authorized-team.mjs", "identity-support.mjs",
                     "authorized-rate.py", "authorized-hosts.py", "authorized-readers.py", "authorized-feed.py",
                     "authorized-proposals.py", "authorized-accounts.py", "live-support.mjs",
                     "authorized-agents.mjs", "authorized-handoff.mjs", "authorized-chat.mjs", "authorized-chat.json",
                     "authorized-monitor.mjs", "authorized-board.py", "authorized-local-agent.py",
                     "network.mjs")
    }
    for row in inventory["routes"]:
        route = key(row)
        if route in routes:
            raise ValueError("Duplicate route")
        ref = row["reference"] or {}
        routes[route] = {
            "kind": row["kind"],
            "auth": ref.get("auth"),
            "statedRole": ref.get("role"),
            "openApiOperations": sorted(item["operationId"] for item in ref.get("openAPI", [])),
            "gaps": row["gaps"],
            "body": ref.get("body"),
            "version": ref.get("version"),
        }
        entries = route_cases(row, inventory["policies"])
        if route == "POST /api/history":
            entries.append(Case("reader-grant", "wrong-credential-class", "denial", "POST"))
        if route == "GET /api/state":
            entries.extend(Case("anonymous", scenario, "transport", "GET")
                           for scenario in ("foreign-origin", "untrusted-forwarding",
                                            "untrusted-x-forwarding", "untrusted-tailscale-identity"))
        if route == "POST /api/connections/reader":
            entries.extend(Case("owner", label, "positive", "POST") for label in HISTORICAL_MANAGE)
        if row["method"] == "POST" and row["kind"] in {"api", "native-only"}:
            entries.append(Case("anonymous", "anonymous-empty-body", "diagnostic", "POST"))
        if route == "GET /api/connections/capabilities":
            entries.append(Case("anonymous", "anonymous-missing-version", "diagnostic", "GET"))
        if row["kind"] == "api" and f"owner-{'get' if row['method'] == 'GET' else 'empty'} {row['path']}" in probes["browserSession"]:
            entries.append(Case("owner", "empty-body-or-default-query", "diagnostic", row["method"]))
        entries.extend(
            Case(actor, scenario, category, row["method"])
            for parent, actor, scenario, category in HISTORICAL_SHARED.values() if route == parent
        )
        for entry in entries:
            slug = case_key(route, entry.actor, entry.scenario)
            value = {"route": route, **entry._asdict(), "fixtures": []}
            if slug in cases and cases[slug] != value:
                raise ValueError("Conflicting case definition")
            cases[slug] = value

    archive = read_json(bindings_path)
    if archive["format"] != 1:
        raise ValueError("Unsupported fixture binding format")
    restricted = archive.get("engines", {})
    if not restricted.keys() <= archive["fixtures"].keys():
        raise ValueError("Unknown restricted fixture")
    for name, rows in archive["fixtures"].items():
        if re.fullmatch(r"standalone/test/[a-z][a-z0-9-]*\.test\.js", name) or name == (
            "crates/veritas-api/src/task/providers/verify.mjs"
        ):
            fixture_path = HERE.parents[1] / name
        elif re.fullmatch(r"[a-z][a-z0-9-]*\.(mjs|py)", name) and not name.startswith("authorized-"):
            fixture_path = HERE / name
        else:
            raise ValueError("Invalid fixture filename")
        source = fixture_path.read_bytes()
        engines = restricted.get(name, ["node", "native"])
        if engines not in (["node"], ["native"], ["node", "native"]):
            raise ValueError("Invalid fixture engine binding")
        plans[name] = {"sha256": digest(source), "engines": engines}
        for route, actors, scenario, anchor in rows:
            for actor in (ROLES if actors == "all-roles" else actors.split(",")):
                slug = case_key(route, actor, scenario)
                if slug not in cases or not anchor or anchor.encode() not in source:
                    raise ValueError(f"Unknown fixture case for {name}: {slug}, anchor {anchor}")
                if f"{name}#{anchor}" in cases[slug]["fixtures"]:
                    raise ValueError(f"Duplicate fixture binding for {name}")
                cases[slug]["fixtures"].append(f"{name}#{anchor}")

    plan = {"format": 1, "inventorySha256": digest(inventory_bytes),
            "historicalNativeSha256": probes["nativeBinarySha256"],
            "nativeAssetSources": ASSETS["inputs"](HERE.parents[1]),
            "fixtures": plans, "routes": routes, "cases": cases,
            "rateLimits": inventory["policies"]["json"]["rateLimits"]}
    # The unchanged Node host explicitly restarts. Rust transfers the existing call.
    cases[HANDOFF_CASE]["expect_status"] = 200
    cases[HANDOFF_CASE]["expectedLoopbackCalls"] = {"node": 2, "native": 1}
    historical(plan, probes)
    plan["collectorCases"] = {
        slug: True for slug, case in cases.items()
        if collectible_case(case, routes[case["route"]]) or body_case(case, routes[case["route"]])
    }
    plan["planSha256"] = digest(json.dumps(plan, sort_keys=True, separators=(",", ":")).encode())
    return plan


def exact_fields(value, fields):
    if not isinstance(value, dict) or set(value) != set(fields):
        raise ValueError("Unexpected trace fields")


def artifact(value):
    if not isinstance(value, str) or not SHA256.fullmatch(value):
        raise ValueError("Invalid artifact digest")
    return value


def handoff_observation(row, case):
    """Keep the observed count and require it to match the engine contract."""
    expected = case.get("expectedLoopbackCalls")
    if expected is None:
        return {}
    calls = row.get("loopbackCalls")
    if row["fixture"] != "authorized-collect.py" or type(calls) is not int or calls < 0:
        raise ValueError("Missing or invalid handoff loopback count")
    if type(row["contract"]) is not bool:
        raise ValueError("Contract assertion must be a boolean")
    return {"loopbackCalls": calls, "contract": row["contract"] and calls == expected[row["engine"]]}


def load_traces(path, plan):
    """Reject extra or unknown fields before copying any trace data."""
    packet = read_json(path)
    exact_fields(packet, ("format", "planSha256", "artifacts", "observations"))
    if type(packet["format"]) is not int or packet["format"] != 1 or packet["planSha256"] != plan["planSha256"]:
        raise ValueError("Trace does not identify the current ledger plan")
    exact_fields(packet["artifacts"], ("node", "native"))
    for value in packet["artifacts"].values():
        artifact(value)
    if not isinstance(packet["observations"], list):
        raise ValueError("Observations must be an array")
    entries = {}
    for row in packet["observations"]:
        if not isinstance(row, dict) or not isinstance(row.get("case"), str) or row["case"] not in plan["cases"]:
            raise ValueError("Unknown observation case")
        slug = row["case"]
        case = plan["cases"][slug]
        extra = ("loopbackCalls",) if slug == HANDOFF_CASE else ()
        exact_fields(row, ("case", "engine", "method", "httpStatus", "contract", "fixture", *extra))
        requested = case["engine"]
        if row["engine"] not in ("node", "native") or requested and row["engine"] != requested:
            raise ValueError("Unknown observation engine")
        engine = row["engine"]
        if row["method"] != case["actual_method"]:
            raise ValueError("Observation method does not match the case")
        allowed = {binding.split("#", 1)[0] for binding in case["fixtures"]}
        if plan["collectorCases"].get(slug, False) and javascript_fixture(case) not in {
            "live-wire.mjs", "live-recovery.mjs", "live-attempts.mjs", "jobs.mjs", "agent-tasks.mjs",
        }:
            allowed.add("authorized-collect.py")
        if "historical" in case:
            allowed.add("routes.py")
        # A new focused test may provide an open case in a later run.
        allowed.add("authorized-fixture")
        if not isinstance(row["fixture"], str) or row["fixture"] not in allowed:
            raise ValueError("Fixture is not bound to the observation case")
        fixture = row["fixture"]
        if fixture in plan["fixtures"] and engine not in plan["fixtures"][fixture]["engines"]:
            raise ValueError("Fixture is not bound to the observation engine")
        if type(row["contract"]) is not bool:
            raise ValueError("Contract assertion must be a boolean")
        pair = entries.setdefault(slug, {})
        if engine in pair:
            raise ValueError("Duplicate observation for a case and engine")
        pair[engine] = {"httpStatus": status(row["httpStatus"]), "contract": row["contract"],
                        "fixture": row["fixture"], **handoff_observation(row, case)}
    return packet["artifacts"], entries


def reconcile(plan, artifacts=None, observations=None):
    outcomes = Counter()
    category_counts = Counter()
    for slug, row in plan["cases"].items():
        only_native = plan["routes"][row["route"]]["kind"] == "native-only"
        category_counts[row["category"]] += 1
        current = (observations or {}).get(slug, {})
        required = {row["engine"]} if row["engine"] else {"native"} if only_native else {"node", "native"}
        if current:
            row["current"] = current
        if not required <= current.keys():
            disposition = "partial" if current else "pending"
        elif not all(current[engine]["contract"] for engine in required):
            disposition = "contract-failed"
        elif (expected := row["expect_status"]) is not None and any(
            current[engine]["httpStatus"] != expected for engine in required
        ):
            disposition = "unexpected-status"
        elif len(required) == 1:
            disposition = f"{next(iter(required))}-contract"
        elif current["node"]["httpStatus"] != current["native"]["httpStatus"]:
            disposition = "status-difference"
        elif slug == HANDOFF_CASE:
            disposition = HANDOFF_DIFFERENCE
        else:
            disposition = "matched"
        row["disposition"] = disposition
        outcomes[disposition] += 1
    plan["artifacts"] = artifacts
    plan["counts"] = {"routes": len(plan["routes"]), "cases": len(plan["cases"]),
                      "categories": dict(category_counts), "dispositions": dict(outcomes),
                      "historicalCases": sum("historical" in x for x in plan["cases"].values()),
                      "automaticCases": len(plan["collectorCases"]),
                      "fixtureBoundCases": sum(bool(x["fixtures"]) for x in plan["cases"].values()),
                      "unboundCases": sum(not x["fixtures"] and slug not in plan["collectorCases"]
                                          for slug, x in plan["cases"].items()),
                      "withoutHistoricalOrNamedFixture": sum(
                          not x["fixtures"] and "historical" not in x for x in plan["cases"].values()
                      ),
                      "historicalStatusDifferences": sum(
                          len(set(a["httpStatus"].values())) > 1
                          for x in plan["cases"].values() for a in x.get("historical", [])
                      )}
    return plan


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--observations", type=Path, help="a private, sanitized current-run trace")
    parser.add_argument("--summary", action="store_true", help="print counts instead of the ledger")
    parser.add_argument("--require-complete", action="store_true",
                        help="exit 1 unless every current case matches its applicable contract")
    args = parser.parse_args()
    try:
        plan = build_plan()
        identities, observations = load_traces(args.observations, plan) if args.observations else (None, None)
        report = reconcile(plan, identities, observations)
        print(json.dumps(report["counts"] if args.summary else report, indent=2, sort_keys=True))
        complete = {"matched", "native-contract", "node-contract", HANDOFF_DIFFERENCE}
        if args.require_complete and report["counts"]["dispositions"].keys() - complete:
            return 1
        return 0
    except (KeyError, TypeError, ValueError, OSError) as error:
        # Built-in exceptions can contain raw untrusted input, including
        # unexpected keys, filenames, or JSON fragments.
        parser.exit(2, f"Authorized ledger input is invalid ({type(error).__name__}).\n")


if __name__ == "__main__":
    sys.exit(main())
