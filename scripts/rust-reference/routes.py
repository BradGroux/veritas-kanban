#!/usr/bin/env python3
"""Inventory the active 7.0 Node routes and the current native task preview.

Run without arguments to write the source inventory. --check verifies that
inventory without starting servers. --probe --native PATH adds local protocol
observations from disposable workspaces. No configured providers are enabled.
"""
import argparse
from contextlib import contextmanager
import csv
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
OUTPUT = Path("docs/v7/rust/routes.json")
SERVER = "standalone/server.js"
OPERATIONS = "standalone/operations.js"
CALLER = "standalone/caller-actions.js"
STORE = "standalone/store.js"
ACCESS = "standalone/public/access.js"
LIVE = "standalone/live.js"
ASSETS = "crates/veritas-api/src/assets.rs"
BUILD = "crates/veritas-api/build.rs"
NATIVE = "crates/veritas-api/src"
OPEN_API = (
    "docs/v7/connection-v1.openapi.json",
    "docs/v7/task-caller.openapi.json",
    "docs/v7/examples/local-actions.swagger.json",
)
DEPRECATED = "docs/v7/route-audit.csv"
QUOTED = r"""["']([^"']+)["']"""
METHOD_CHAIN = re.compile(
    r'\.route\(\s*"([^"]+)"\s*,\s*(get|head|post|put|patch|delete|options)'
    r'\(\s*([\w:]+)\s*\)'
)
ASSET_NAME = re.compile(r"[a-z0-9-]+\.(css|html|js|png)")
ASSET_MIME = {"css": "text/css", "html": "text/html", "js": "text/javascript", "png": "image/png"}
PROBE_METHODS = ("GET", "HEAD", "POST", "OPTIONS")

# This describes entry-point authorization. Store and domain rules also apply.
AUTH = {
    "auth": {"setup", "join", "login", "recover"},
    "origin-only": {"state", "personal"},
    "bearer-totals": {"agent/summary"},
    "session-or-local-reader": {"changes", "connections/capabilities"},
    "local-caller": {"connections/caller"},
    "local-worker": {"connections/worker"},
    "local-reviewer": {"connections/reviewer"},
}
VERSION = {
    "changes": {"header": "X-Veritas-Connection-Version", "value": "1", "optional": True, "mismatchStatus": 406},
    "connections/capabilities": {"header": "X-Veritas-Connection-Version", "value": "1", "optional": False, "mismatchStatus": 406},
    "connections/reader": {"body": "version", "value": 1, "mismatchStatus": 406},
    "connections/caller": {"body": "version", "value": 1, "mismatchStatus": 403},
    "connections/owner": {"body": "version", "value": 1, "mismatchStatus": 403},
    "reviews": {"body": "apiVersion", "value": 1, "mismatchStatus": 409},
}
ROLE_CONDITIONS = {
    "setup": "Host only on a local installation before an owner exists.",
    "join": "Unexpired invitation. Team enrollment verifies username and role and requires separate sign-in.",
    "personal": "Local personal app only. Team installations refuse personal mode.",
    "connections/owner": "Local owner only.",
    "connections/reader": "Local owner creates, manages or disconnects a session-bound reader grant.",
    "recordings": "Session and exact workspace. Checks access to the linked task.",
    "workflow/runs": "Session and exact workspace. Webhook and watch setup are local-owner actions.",
    "migration-receipt": "Owner and original workspace.",
    "backups": "Owner only.",
    "defaultAgent": "Local endpoint. Store checks the current actor and configured agent.",
    "issueToken": "Owner or admin. Latest board revision; read-only bearer grant.",
    "revokeToken": "Owner or admin. Latest board revision.",
    "invite": "Owner or admin. Team invitations are verified and scoped to username and role.",
    "revoke": "Owner or admin.",
    "role": "Owner only. Cannot change own role and can check the previous role.",
    "remove": "Owner only. Target must be another account.",
    "resetMember": "Owner only. Target must be another account.",
    "browsers": "Own sessions, all as owner, or non-admin/non-owner sessions as admin.",
    "revoke-browser": "Same scope as browser list. Use logout for the current session.",
    "audit": "Owner or admin. Read-only.",
    "git": "Local owner of an installation outside team mode.",
    "pi/check": "Local owner with Pi configured.",
    "tailscale": "Local owner outside team mode.",
    "chat/workspace-models": "Owner or admin with workspace model configuration.",
    "chat/oauth": "Eligible member on configured private HTTPS team host.",
    "chat/connection": "Eligible member on configured private HTTPS team host, with personal model connections enabled.",
    "agent": "Local owner outside team mode with a configured dispatcher.",
    "agent/launch": "Local owner, or eligible team Chat actor using an enabled connection.",
    "agent/status": "Local owner, or eligible team Chat actor. Bound to the issuing session.",
    "agent/cancel": "Local owner, or eligible team Chat actor. Bound to the issuing session and attempt.",
    "agent/handoff": "Local owner outside team mode. Bound to the original attempt.",
    "agent/monitor": "Local owner outside team mode with a configured Rex monitor.",
    "agent/attempts": "Local owner outside team mode with a configured dispatcher.",
    "agent/capacity": "Local owner outside team mode with a configured dispatcher.",
    "agent/controls": "Local owner outside team mode, or eligible team Chat actor previewing provider use.",
}
ROUTE_DELEGATES = {
    "operations": (OPERATIONS,),
    "changes": ("standalone/journal.js", "standalone/public/feed.js"),
    "connections/capabilities": ("standalone/connection-reader.js",),
    "connections/reader": ("standalone/connection-reader.js",),
    "connections/worker": ("standalone/connection-brief.js", "standalone/connection-host.js"),
    "connections/reviewer": ("standalone/reviewer-host.js", "standalone/review-rounds.js"),
    "connections/owner": ("standalone/connection-host.js", "standalone/connection-runs.js"),
    "connections/caller": (
        CALLER, "standalone/connection-host.js", "standalone/connection-runs.js",
        "standalone/connection-events.js", "standalone/connection-files.js",
    ),
    "workflow/runs": ("standalone/workflow-schedule.js",),
    "reviews": ("standalone/review-rounds.js",),
    "recordings": ("standalone/team-recordings.js",),
    "recurring": ("standalone/public/recurrence.js", STORE),
    "save-inbox": ("standalone/notifications.js", STORE),
    "room": ("standalone/rooms.js", "standalone/notifications.js"),
    "audit": ("standalone/audit.js", STORE),
    "backups": ("standalone/automatic-backups.js",),
    "password": (STORE,),
    "workspace": ("standalone/workspace-api.js", STORE),
    "chat/oauth": ("standalone/chat-oauth.js",),
    "chat/workspace-models": ("standalone/team-chat-models.js",),
    "pi/check": ("standalone/pi-local.js",),
    "agent/monitor": ("standalone/rex-host.js", "standalone/rex-monitor.js", "standalone/admission.js"),
}
RATE_LIMITS = {
    "authentication": {"installation": 50, "normalizedUsername": 12, "windowSeconds": 60},
    "workflow/runs": {"actor": 60, "windowSeconds": 60},
    "password": {"actor": 8, "windowSeconds": 60},
    "git": {"actor": 30, "windowSeconds": 60},
    "agent/monitor": {"actor": 20, "windowSeconds": 60},
    "chat/workspace-models": {"actor": 20, "windowSeconds": 60},
    "chat/oauth": {"actor": 10, "windowSeconds": 60},
    "chat/connection": {"actor": 10, "windowSeconds": 60},
    "pi/check": {"installation": 6, "windowSeconds": 60},
    "tailscale": {"installation": 10, "windowSeconds": 60},
    "agent-submit-or-handoff": {"actor": 20, "windowSeconds": 60},
}
COMMON_GAPS = {
    "registered-compare": "The route is wired. Check the local observations and endpoint-specific parity cases for authorized content and failure coverage.",
    "missing-native": "No corresponding native route was found.",
    "static-bytes": "Compare the exact served bytes and content type on the identified native binary.",
    "generated-worker": "Compare worker source, cache revision, assets, scope and authorization across authorized hosts.",
    "authorization-matrix": "Verify roles, grant setup/expiry/rotation, proxy mode, fallback branches and session effects.",
    "provider": "Configured provider and installed-client outcomes require separate isolated qualification.",
    "live": "Compare authenticated frames, query/upgrade denial, shared presence, slow readers, reconnect, role change and clearing protected content.",
    "body-limit": "Compare inclusive limits with authorized requests, including non-default save capacity and 128 KiB caller input.",
    "subcommands": "Enumerate and exercise the operation variants and their errors in the delegated sources.",
    "additional-native": "Native-only route. Establish compatibility disposition separately.",
    "retired-compat": "Reference deliberately returns 410. Preserve that response for old clients.",
    "native-legacy-redirect": "Port redirect, trailing slash, task alias and permitted query behavior.",
}

def read(root, name):
    return (root / name).read_text(encoding="utf-8")


def anchor(root, name, needle, *, start=0):
    source = read(root, name)
    position = source.index(needle, start)
    return f"{name}:{source.count(chr(10), 0, position) + 1}"


def anchor_at(file, text, offset):
    return f"{file}:{text.count(chr(10), 0, offset) + 1}"


def capture(pattern, text, label, flags=0):
    match = re.search(pattern, text, flags)
    if not match:
        raise ValueError(f"Could not derive {label}; review upstream drift.")
    return match


def caller_routes(source):
    block = capture(r"const operations = \{\n(.*?)^\};", source, "named caller operations", re.S | re.M).group(1)
    prefix = capture(r"export const prefix = '([^']+)';", source, "caller prefix").group(1)
    download = capture(r"const download = '([^']+)';", source, "caller attachment download name").group(1)
    names = [
        m.group(1) or m.group(2)
        for m in re.finditer(r"^  (?:'([^']+)'|([a-z][\w]*)): \[", block, re.M)
    ]
    if len(names) != len(set(names)) or download not in names:
        raise ValueError("Missing or duplicated named Caller action.")
    return {prefix + name + ("/{linkId}" if name == download else ""): name for name in names}


def public_directory(source, named):
    groups = capture(r"export const operations = \{\s*GET: \{(.*?)\n  \},\s*POST: \{(.*?)\n  \},", source,
                     "operation directory", re.S).groups()
    result = set()
    for method, block in zip(("GET", "POST"), groups):
        keys = re.findall(r'^    (?:"([^"]+)"|([A-Za-z][\w]*)):', block, re.M)
        result.update((method, "/api/" + (quoted or plain)) for quoted, plain in keys)
    if "...callerRoutes," not in groups[1]:
        raise ValueError("Operation directory no longer includes the named caller routes.")
    result.update(("POST", path) for path in named)
    return result


def reference_api(root):
    source = read(root, SERVER)
    start = source.index("async function handle(req, res)")
    end = source.index('\nif (process.argv[2] === "reset")', start)
    boundary = source.index('req.method === "POST" && req.headers.origin === origin', start)
    handle = source[start:end]
    direct = {}
    for match in re.finditer(r'(?<![\w.])action\s*===\s*' + QUOTED, handle):
        name = match.group(1)
        position = start + match.start()
        direct.setdefault((("GET" if position < boundary else "POST"), "/api/" + name), position)
    # Compound routes share one branch in the dispatcher, including login and
    # task operations. The array used only to grant extra body capacity appears
    # on both sides of normal dispatch; record each name once.
    for match in re.finditer(r"\[((?:\s*['\"][A-Za-z0-9/_-]+['\"]\s*,?)+)\]\.includes\(action\)", handle):
        for name in re.findall(QUOTED, match.group(1)):
            direct.setdefault(("POST", "/api/" + name), start + match.start())
    # The final branch delegates member, invitation and token changes.
    access = read(root, ACCESS)
    admin = capture(r"export function workspaceActionAllowed.*?\n}", access, "workspace admin gate", re.S).group(0)
    for name in re.findall(QUOTED, admin):
        if name not in {"owner", "admin"}:
            direct[("POST", "/api/" + name)] = None
    named = caller_routes(read(root, CALLER))
    direct.update({("POST", path): None for path in named})
    documented = public_directory(read(root, OPERATIONS), named)
    if documented != set(direct):
        missing = sorted(set(direct) - documented)
        stale = sorted(documented - set(direct))
        raise ValueError(f"Reference routes and operation directory differ: undocumented={missing}; unhandled={stale}")
    return source, direct, named


def native_routes(root):
    result = {}
    for path in sorted((root / NATIVE).rglob("*.rs")):
        if path.name == "tests.rs" or "tests" in path.parts:
            continue
        name = path.relative_to(root).as_posix()
        source = path.read_text(encoding="utf-8").split("#[cfg(test)]", 1)[0]
        patterns = list(METHOD_CHAIN.finditer(source))
        if len(patterns) != source.count(".route(") or re.search(r"\.(?:route_service|nest_service|nest)\(", source):
            raise ValueError(f"Review native route syntax in {name}.")
        for match in patterns:
            path, method, handler = match.groups()
            key = (method.upper(), path)
            if key in result:
                raise ValueError(f"Duplicate native route {key}.")
            result[key] = {"source": anchor_at(name, source, match.start()), "handler": handler}
    return result


def open_api(root):
    routes = {}
    for filename in OPEN_API:
        document = json.loads(read(root, filename))
        prefix = document.get("basePath", "")
        for path, methods in document["paths"].items():
            for method, operation in methods.items():
                if method.upper() not in ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"):
                    continue
                routes.setdefault((method.upper(), prefix + path), []).append({
                    "document": filename,
                    "operationId": operation.get("operationId"),
                    "responses": {
                        str(code): response.get("description")
                        for code, response in operation.get("responses", {}).items()
                    },
                })
    return routes

def boundary_catalog(root):
    return {
        "transport": {
            "source": anchor(root, SERVER, "function authorize("),
            "localHosts": ["127.0.0.1:<bound port>", "localhost:<bound port>"],
            "remoteHost": "Enrolled private *.ts.net host. Requires x-forwarded-proto: https and rejects Forwarded.",
            "localProxyHeaders": "Reject Forwarded, X-Forwarded-* and Tailscale-*.",
            "origin": "Exact host and scheme. GET accepts an absent Origin. JSON POST and WS require exact Origin.",
            "exceptions": [
                "Retired task-only completion returns 410 before ordinary POST origin/method check.",
                "Agent summary dispatch is method-agnostic until authorization header gates it to exact GET.",
            ],
            "isolation": "Foreign workspace header or explicit mismatched workspace/workspaceId in JSON yields 404.",
            "apiQuery": "Only /api/changes accepts a query string. Other API paths with any query return 404.",
            "credentialMixing": "Reader/Caller/Worker/Reviewer credentials are route-bound, local, and cannot be mixed with a browser cookie. Bearer only on exact GET /api/agent/summary.",
        },
        "json": {
            "source": anchor(root, SERVER, "async function body("),
            "mime": "application/json",
            "maxBytesDefault": 8388608,
            "maxBytesCaller": 131072,
            "largerSave": {"settings": "VERITAS_SAVE_MIB", "minMiB": 8, "maxMiB": 64, "only": ["/api/save", "/api/workspace"], "sessionRequired": True},
            "rateLimits": RATE_LIMITS,
            "errors": {
                "shape": {"error": "<message>"},
                "400": "Malformed body, unexpected input or schema violation.",
                "401": "No valid session/grant or authorized bearer.",
                "403": "Origin, host, role, provider or credential boundary.",
                "404": "Unknown workspace/path or a scoped resource is missing.",
                "406": "Required connection version is missing or unsupported.",
                "409": "Actor, revision or version conflict.",
                "410": "Retired operation, unavailable/expired evidence, or compatibility condition.",
                "413": "Body exceeds its inclusive byte limit.",
                "429": "Throttle or service capacity limit.",
                "500": "Unhandled server error, sanitized.",
                "502": "Local upstream/provider unavailable.",
                "503": "A local agent dispatcher is unavailable.",
            },
        },
        "browserSession": {
            "source": anchor(root, SERVER, "const cookie = (value)"),
            "localCookie": "vk7",
            "teamCookie": "vk7_<workspace>",
            "nativePreviewCookie": "vk7_preview_<workspace simple UUID>",
            "cookieAttributes": {"HttpOnly": True, "Path": "/", "SameSite": "Lax", "Max-Age": 1209600, "Secure": "Remote only"},
            "logoutMaxAge": 0,
            "idleSeconds": 86400,
            "hardSeconds": 1209600,
            "scope": "Browser session and workspace bind all protected routes. Protected POST demands X-Veritas-User equal to its actor. Polling and other passive reads only touch idle expiry where the route allows it.",
        },
        "readerGrant": {
            "source": anchor(root, SERVER, "function changeReader("),
            "capabilitiesVersion": 1,
            "reuse": "Process lifetime only. Requires the original owner session, workspace and owner actor; cannot be mixed with Cookie or used on the private team origin.",
            "maxActive": 32,
            "ttlSeconds": 900,
            "maxRequests": 1000,
            "consumes": ["capabilities", "changes", "conditional 304 changes"],
            "ownerCommands": ["list", "pauseAll", "resumeAll", "pause", "resume", "rotate", "disconnect", "issue"],
            "secret": "Return code only at issuance or rotation. List and other management responses expose status only.",
        },
        "crossCuttingGaps": [
            "Private HTTPS and method fallback need endpoint-level wire parity. Local host alias, bare-Origin compatibility and strict content type have local boundary probes.",
            "Native routes currently use the preview's global limit. Node separately caps ordinary JSON and Caller requests.",
            "Compare all inclusive limit boundaries, auth throttles, Cookie attributes, and method fallbacks on the final binary.",
            "Do not expose the additional native endpoints or preview cookie namespace as a compatible mainline deployment without explicit disposition.",
        ],
    }


def compile_inventory(root=ROOT):
    server, api, named = reference_api(root)
    native = native_routes(root)
    documented = open_api(root)
    declared = {key: descriptions for key, descriptions in documented.items() if key in api}
    if len(declared) != len(documented):
        raise ValueError(f"OpenAPI contains unhandled routes: {sorted(set(documented) - set(api))}")
    rows = []

    def add(method, path, kind, reference, native_route=None, gaps=(), example=None):
        key = (method, path)
        native_route = native.pop(key, None) or native_route
        native_state = "mapped" if native_route else "missing"
        if not reference:
            native_state = "additional"
        rows.append({
            "method": method, "path": path, "kind": kind,
            **({"example": example} if example else {}),
            "reference": reference,
            "native": {"state": native_state, **(native_route or {})},
            "gaps": sorted(set(gaps) | ({"missing-native"} if native_state == "missing" else set())),
        })

    for (method, path), position in sorted(api.items()):
        action = path.removeprefix("/api/")
        entry_auth = next((role for role, endpoints in AUTH.items() if action in endpoints), "browser-session")
        if path in named:
            entry_auth = "local-caller"
            position = None
        policies = {"auth": entry_auth}
        files = set(ROUTE_DELEGATES.get(action, ()))
        if position is not None:
            source = anchor_at(SERVER, server, position)
        elif path in named:
            source = anchor(root, CALLER, "const operations =")
            files.add(CALLER)
        else:
            source = anchor(root, ACCESS, "export function workspaceActionAllowed(")
            files.add(STORE)
        if method == "POST":
            policies["body"] = "caller" if entry_auth == "local-caller" else "save" if action in {"save", "workspace"} else "default"
        version = VERSION.get("connections/caller" if path in named else action)
        if version:
            policies["version"] = version
        if action in ROLE_CONDITIONS:
            policies["role"] = ROLE_CONDITIONS[action]
        if action == "agent/summary":
            policies["methodFallback"] = "Other methods without Authorization also return 401 from Node's summary handler."
        if files:
            policies["delegates"] = sorted(files)
        if (method, path) in declared:
            policies["openAPI"] = declared[(method, path)]
        gaps = []
        if (method, path) in native:
            gaps.append("registered-compare")
        if method == "POST":
            gaps.append("body-limit")
        if files and method == "POST":
            gaps.append("subcommands")
        if entry_auth != "origin-only":
            gaps.append("authorization-matrix")
        if action.startswith(("agent", "chat/", "pi/", "tailscale", "git")):
            gaps.append("provider")
        add(method, path, "api", {"source": source, **policies}, gaps=gaps,
            example=path.replace("{linkId}", "00000000-0000-4000-8000-000000000001") if "{linkId}" in path else None)

    old_views = capture(r"const oldView = .*?\(([a-z|]+)\)", server, "old view paths").group(1).split("|")
    paths = [(f"/{view}", f"/?personal#{'reports' if view == 'reports' else 'legacy/' + view}", f"/{view}/?personal", "const oldView =")
             for view in old_views]
    paths.extend([
        ("/workflows/{id}", "/?personal#legacy/workflow", "/workflows/fixture/?personal", "const workflow ="),
        ("/workflows/{id}/edit", "/#legacy/workflow", "/workflows/fixture/edit", "const workflow ="),
        ("/workflows/{id}/duplicate", "/#legacy/workflow", "/workflows/fixture/duplicate/", "const workflow ="),
        ("/task/{ref}", "/?personal#task/VK-1?tab=proof", "/task/VK-1/?tab=proof&other=value&personal", "const taskPath ="),
        ("/tasks/{ref}", "/#task/task_demo?event=2", "/tasks/task_demo?event=2", "const taskPath ="),
    ])
    legacy = f"{NATIVE}/legacy.rs"
    legacy_source = {"source": anchor(root, legacy, "pub(super) fn redirect("), "handler": "legacy::redirect"} if (root / legacy).is_file() else None
    for path, redirect, example, needle in paths:
        add("GET", path, "redirect",
            {"source": anchor(root, SERVER, needle), "status": 302, "locationForExample": redirect,
             "pathRules": "Optional trailing slash. Task prefixes and IDs are case-insensitive; saved references preserve their original case." if "/task" in path else "Case-sensitive with optional trailing slash."},
            legacy_source, () if legacy_source else ("native-legacy-redirect",), example)
    add("GET", "/chat/oauth/google", "oauth-callback",
        {"source": anchor(root, SERVER, 'path === "/chat/oauth/google"'),
         "status": 303, "anonymousLocation": "/#provider-error", "authorizedLocation": "/#provider-connected"},
        legacy_source, ("provider",))
    task_source = f"{NATIVE}/task.rs"
    retirement = "VERITAS 7 retired task-only completion."
    retired_native = {"source": anchor(root, task_source, retirement), "handler": "authorize"} if retirement in read(root, task_source) else None
    add("POST", "/api/automation/{task}/complete", "retired",
        {"source": anchor(root, SERVER, retirement), "status": 410, "errorPrefix": retirement,
         "pathRules": "One nonempty slash-free task segment."},
        retired_native, ("retired-compat",), "/api/automation/1/complete")

    source = {"source": anchor(root, ASSETS, "pub async fn serve("), "handler": "assets::serve"}
    public = root / "standalone/public"
    assets = [("/", public / "index.html")]
    assets.extend((f"/{asset.name}", asset) for asset in sorted(public.iterdir())
                  if asset.is_file() and not asset.is_symlink() and ASSET_NAME.fullmatch(asset.name))
    for path, asset in assets:
        add("GET", path, "asset",
            {"source": anchor(root, SERVER, "const publicFiles ="), "asset": str(asset.relative_to(root)),
             "contentType": ASSET_MIME[asset.suffix[1:]], "sha256": hashlib.sha256(asset.read_bytes()).hexdigest()},
            {**source, "build": anchor(root, BUILD, "let public =")}, ("static-bytes",))
    for extra in ("personal-core.js", "personal-core.wasm"):
        add("GET", "/" + extra, "optional-asset", None,
            {**source, "build": anchor(root, BUILD, '("' + extra + '",'),
             "condition": "Local Personal host with VERITAS_PERSONAL_WASM set during compilation."},
            ("additional-native", "static-bytes", "generated-worker"))
    add("GET", "/personal-worker.js", "generated-worker",
        {"source": anchor(root, SERVER, "function personalWorker("),
         "contentType": "text/javascript", "exactPath": True,
         "scope": "Local non-team installation. Cache identifies precise worker and public asset bytes."},
        source, ("generated-worker",))
    for path, mime in (("/personal/", "text/html"), ("/personal/worker.js", "text/javascript")):
        add("GET", path, "native-personal-asset", None,
            {**source, "build": anchor(root, BUILD, '"personal-index.html"' if path == "/personal/" else '"personal-path-worker.js"'),
             "condition": "Local Personal host only.", "contentType": mime, "scope": "/personal/"},
            ("additional-native", "static-bytes", "generated-worker"))
    upgrade = ("GET", "/live/{workspace}")
    if upgrade in native:
        native[("WS", upgrade[1])] = native.pop(upgrade)
    add("WS", upgrade[1], "websocket",
        {"source": anchor(root, LIVE, 'server.on("upgrade"'), "status": 101, "denied": 403,
         "exactPath": True, "compression": False, "maxMessageBytes": 128, "maxBufferedBytes": 65536,
         "tickMs": 1000, "presenceExpiryMs": 35000,
         "frames": {"server": ["revision/version", "owner attempts/chat when available", "role-scoped presence"],
                    "client": ["refresh", {"away": "boolean", "editing": "integer or null", "field": "optional named field"}]},
         "close": {"1008": "Invalid presence", "1011": "Cannot verify session", "4000": "Presence expired",
                   "4401": "Sign in again", "4403": "Access changed"}},
        gaps=("live", "authorization-matrix"), example="/live/00000000-0000-4000-8000-000000000001")
    add("GET", upgrade[1], "http-fallback",
        {"source": anchor(root, SERVER, 'if (!path.startsWith("/api/"))'),
         "status": 404, "error": "Page not found."},
        {"source": f"{NATIVE}/task/live.rs", "handler": "live::connect"} if any(row["kind"] == "websocket" and row["native"]["state"] == "mapped" for row in rows) else None,
        ("live",), "/live/00000000-0000-4000-8000-000000000001")

    for (method, path), mapping in list(native.items()):
        add(method, path, "native-only", None, mapping, ("additional-native",))
    rows.sort(key=lambda row: (row["path"], row["method"]))
    former = list(csv.reader(read(root, DEPRECATED).splitlines()))[1:]
    return {
        "format": 1,
        "scope": {
            "reference": "VERITAS 7 standalone Node",
            "native": "Rust task preview. Only /health is exposed by the default serve command.",
            "selection": "All operative API dispatchers and named Caller routes, all regular matching public assets, legacy redirect families, generated worker, OAuth callback, retired compatibility route, HTTP and WebSocket live entry, and native-only paths.",
            "coverage": "Source inventory. A native mapping is not a parity decision. Local probes cover anonymous/default boundaries and a synthetic browser session. Authenticated operation variants, private HTTPS and configured external capabilities remain open.",
            "oldRouteModuleInventory": {"source": DEPRECATED, "entries": len(former), "scope": "6.4 source modules and dispositions"},
        },
        "policies": boundary_catalog(root),
        "gaps": COMMON_GAPS,
        "optionalNonHttp": [{
            "transport": "Unix stream",
            "source": anchor(root, "standalone/rex-host.js", "createServer("),
            "endpoint": "/tmp/vk7-{attempt}.sock",
            "handshake": "block:<UUID> followed by LF",
            "mode": "0600", "timeoutMs": 5000, "reconnectMs": 30000,
            "native": "Pending installed Rex/native compatibility verification.",
        }],
        "routes": rows,
    }


@contextmanager
def local_server(root, executable, native, save_mib="8"):
    with tempfile.TemporaryDirectory(prefix="vk-routes-") as tmp:
        data = str(Path(tmp) / "data")
        args = ([str(executable), "serve", "--task-preview", "--data", data, "--port", "0"]
                if native else [str(executable), str(root / "standalone/server.js")])
        # Do not inherit provider credentials, proxies, user git config or a
        # preexisting VERITAS workspace. Direct HTTP targets only the bound
        # IPv4 loopback address.
        child = subprocess.Popen(args, cwd=tmp, env={
            "PATH": "", "HOME": tmp, "LANG": "C", "PORT": "0", "VERITAS_DATA": data,
            "VERITAS_SAVE_MIB": save_mib,
        }, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(child.stdout, selectors.EVENT_READ)
                until = time.monotonic() + 15
                output = b""
                pattern = rb"VERITAS listening at http://127\.0\.0\.1:([0-9]+)\r?\n"
                while time.monotonic() < until and selector.select(max(0, until - time.monotonic())):
                    part = os.read(child.stdout.fileno(), 4096)
                    if not part:
                        break
                    output += part
                    match = re.search(pattern, output)
                    if match:
                        yield int(match[1])
                        return
                raise RuntimeError(f"{'Native' if native else 'Node'} did not announce an isolated loopback port.")
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
            child.stdout.close()


def exchange(port, method, path, *, body=None, headers=None, origin=True, fingerprint=False):
    headers = dict(headers or {})
    if origin:
        headers.setdefault("Origin", f"http://127.0.0.1:{port}")
    if body is not None:
        headers.setdefault("Content-Type", "application/json")
        if not isinstance(body, bytes):
            body = json.dumps(body, separators=(",", ":"))
    if method == "WS":
        method = "GET"
        headers.update({"Upgrade": "websocket", "Connection": "Upgrade",
                        "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==", "Sec-WebSocket-Version": "13"})
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        raw = response.read()
        mime = response.getheader("Content-Type")
        summary = {"status": response.status}
        for name in ("Location", "Content-Type", "Cache-Control", "Allow"):
            value = response.getheader(name)
            if value is not None:
                summary[name] = value
        payload = {}
        if mime and mime.startswith("application/json") and raw:
            payload = json.loads(raw)
            if isinstance(payload, dict) and isinstance(payload.get("error"), str):
                summary["error"] = payload["error"]
        if fingerprint and response.status == 200:
            summary["sha256"] = hashlib.sha256(raw).hexdigest()
        if response.status == 101:
            summary["websocketUpgrade"] = response.getheader("Upgrade", "").lower() == "websocket"
        return summary, payload, response.getheader("Set-Cookie")
    finally:
        connection.close()


def cookie_summary(cookie):
    name, _, tail = cookie.partition("=")
    token, _, attributes = tail.partition(";")
    flags = dict(part.strip().partition("=")[::2] for part in attributes.split(";"))
    return {
        "nameClass": "vk7_preview_<workspace>" if re.fullmatch("vk7_preview_[0-9a-f]+", name) else "vk7" if name == "vk7" else "other",
        "Path": flags.get("Path"),
        "SameSite": flags.get("SameSite"),
        "HttpOnly": "HttpOnly" in flags,
        "Secure": "Secure" in flags,
        "Max-Age": flags.get("Max-Age"),
        "hasValue": bool(token),
    }


def browser_session(port, inventory):
    credentials = {"username": "route-fixture", "name": "Route Fixture", "password": "Fictional route passphrase 731!"}
    setup, result, cookie = exchange(port, "POST", "/api/setup", body=credentials)
    if setup["status"] != 200 or not cookie:
        raise RuntimeError(f"Route fixture owner setup failed with status {setup['status']}.")
    setup["cookie"] = cookie_summary(cookie)
    setup["hasRecovery"] = bool(result.get("recovery"))
    actor = result.get("actor")
    session = {"Cookie": cookie.split(";", 1)[0]}
    state, result, _ = exchange(port, "GET", "/api/state", headers=session)
    actor_id = actor.get("id") if isinstance(actor, dict) else actor
    if actor_id is None and isinstance(result.get("slot"), int):
        actor_id = result["accounts"][result["slot"]]["id"]
    workspace = result.get("workspace")
    if not isinstance(actor_id, str) or not isinstance(workspace, str):
        raise RuntimeError("Route fixture state did not identify its actor and workspace.")
    state["hasWorkspace"] = True
    state["saveBytes"] = result.get("saveBytes")
    session.update({"X-Veritas-User": actor_id, "X-Veritas-Workspace": workspace})
    live_path = "/live/" + workspace
    cases = {
        "setup": setup,
        "state": state,
        "live": exchange(port, "WS", live_path, headers=session)[0],
        "liveQuery": exchange(port, "WS", live_path + "?ignored", headers=session)[0],
        "liveWithoutOrigin": exchange(port, "WS", live_path, headers=session, origin=False)[0],
        "capabilitiesVersionMissing": exchange(port, "GET", "/api/connections/capabilities", headers=session)[0],
        "capabilitiesVersion1": exchange(port, "GET", "/api/connections/capabilities",
                                         headers={**session, "X-Veritas-Connection-Version": "1"})[0],
        "feedVersionMissing": exchange(port, "GET", "/api/changes", headers=session)[0],
        "feedVersionInvalid": exchange(port, "GET", "/api/changes",
                                        headers={**session, "X-Veritas-Connection-Version": "2"})[0],
        "stateWrongWorkspace": exchange(port, "GET", "/api/state",
                                         headers={**session, "X-Veritas-Workspace": "wrong"})[0],
        "historyWrongActor": exchange(port, "POST", "/api/history", body={"task": 1},
                                       headers={**session, "X-Veritas-User": "wrong"})[0],
    }
    safe_exclusions = {
        "/api/setup", "/api/join", "/api/login", "/api/recover", "/api/logout",
        "/api/tailscale", "/api/pi/check", "/api/git", "/api/backups",
    }
    for row in inventory["routes"]:
        method = row["method"]
        path = row["path"]
        if row["kind"] != "api" or path in safe_exclusions:
            continue
        cases[f"owner-{'empty' if method == 'POST' else 'get'} {path}"] = exchange(
            port, method, row.get("example", path), body={} if method == "POST" else None, headers=session
        )[0]
    for size in (8388608, 8388609):
        cases[f"owner-save-body-{size}"] = exchange(
            port, "POST", "/api/save", body=fixture_body(size), headers=session
        )[0]
    reader = "/api/connections/reader"
    grant = {"workspace": workspace, "version": 1, "scope": "changes.read"}
    issued, item, _ = exchange(port, "POST", reader, body=grant, headers=session)
    cases["reader-issue"] = issued
    if issued["status"] == 200:
        grant_headers = {"X-Veritas-Reader": item["code"], "X-Veritas-User": actor_id,
                         "X-Veritas-Workspace": workspace, "X-Veritas-Connection-Version": "1"}
        issued["remaining"] = item["remaining"]
        cases["reader-capabilities"] = exchange(port, "GET", "/api/connections/capabilities",
                                                  headers=grant_headers)[0]
        cases["reader-feed"] = exchange(port, "GET", "/api/changes?limit=1", headers=grant_headers)[0]
        cases["reader-mixed-cookie"] = exchange(port, "GET", "/api/changes",
                                                 headers={**grant_headers, "Cookie": session["Cookie"]})[0]
        cases["reader-write-denied"] = exchange(port, "POST", "/api/history", headers=grant_headers,
                                                  body={"task": 1})[0]
        manage = {"workspace": workspace, "version": 1, "id": item["id"]}
        cases["reader-pause"] = exchange(port, "POST", reader, body={**manage, "manage": "pause"}, headers=session)[0]
        cases["reader-paused"] = exchange(port, "GET", "/api/changes", headers=grant_headers)[0]
        cases["reader-resume"] = exchange(port, "POST", reader, body={**manage, "manage": "resume"}, headers=session)[0]
        rotate, item, _ = exchange(port, "POST", reader, body={**manage, "manage": "rotate"}, headers=session)
        cases["reader-rotate"] = rotate
        if rotate["status"] == 200:
            rotate["remaining"] = item["remaining"]
            cases["reader-old-code"] = exchange(port, "GET", "/api/changes", headers=grant_headers)[0]
            grant_headers["X-Veritas-Reader"] = item["code"]
            cases["reader-new-code"] = exchange(port, "GET", "/api/changes", headers=grant_headers)[0]
            listed, reply, _ = exchange(port, "POST", reader, headers=session,
                                           body={"workspace": workspace, "version": 1, "manage": "list"})
            listed["exposesSecret"] = any("code" in entry or "session" in entry for entry in reply.get("readers", []))
            cases["reader-list"] = listed
    logout, _, cleared = exchange(port, "POST", "/api/logout", body={}, headers=session)
    if issued["status"] == 200:
        cases["reader-after-logout"] = exchange(port, "GET", "/api/changes", headers=grant_headers)[0]
    logout["cookie"] = cookie_summary(cleared) if cleared else None
    cases["logout"] = logout
    expired, result, _ = exchange(port, "GET", "/api/state", headers=session)
    expired["expired"] = bool(result.get("expired"))
    cases["revokedCookie"] = expired
    return cases


def anonymous_probes(inventory, port):
    observations = {}
    for row in inventory["routes"]:
        path = row["path"]
        example = row.get("example", path)
        method = row["method"]
        identifier = method + " " + path
        statuses = {}
        tests = (method,) + tuple(other for other in PROBE_METHODS if other != method)
        for test in tests:
            # The existing HTTP fallback gets its own canonical row. A WS
            # probe only records the upgrade response to avoid duplicate rows.
            if method == "WS" and test != "WS":
                continue
            body = {} if test == "POST" else None
            statuses[test] = exchange(port, test, example, body=body,
                                      fingerprint=row["kind"] in {"asset", "generated-worker", "optional-asset", "native-personal-asset"} and test == "GET")[0]
        observations[identifier] = statuses
    return observations


def fixture_body(size):
    prefix = b'{"note":"'
    suffix = b'"}'
    return prefix + b"x" * (size - len(prefix) - len(suffix)) + suffix


def boundary_probes(port):
    cases = {
        "get-localhost": ("GET", "/api/state", {"Host": f"localhost:{port}", "Origin": f"http://localhost:{port}"}),
        "get-foreign-origin": ("GET", "/api/state", {"Origin": "https://example.invalid"}),
        "get-forwarded": ("GET", "/api/state", {"Forwarded": "proto=https"}),
        "get-x-forwarded": ("GET", "/api/state", {"X-Forwarded-Proto": "https"}),
        "get-fake-tailscale": ("GET", "/api/state", {"Tailscale-User-Login": "fixture@example.invalid"}),
        "get-other-workspace": ("GET", "/api/state", {"X-Veritas-Workspace": "wrong"}),
        "get-state-query": ("GET", "/api/state?ignored", {}),
        "get-feed-query": ("GET", "/api/changes?limit=1", {}),
        "get-worker-query": ("GET", "/personal-worker.js?ignored", {}),
        "get-bearer-wrong-route": ("GET", "/api/state", {"Authorization": "Bearer " + "x" * 43}),
        "get-reader-wrong-route": ("GET", "/api/state", {"X-Veritas-Reader": "synthetic"}),
        "get-worker-wrong-route": ("GET", "/api/state", {"X-Veritas-Worker": "synthetic"}),
        "get-caller-wrong-route": ("GET", "/api/state", {"X-Veritas-Caller": "synthetic"}),
        "get-reviewer-wrong-route": ("GET", "/api/state", {"X-Veritas-Reviewer": "synthetic"}),
        "post-content-type-charset": ("POST", "/api/history", {"Content-Type": "application/json; charset=utf-8"}),
        "post-content-type-text": ("POST", "/api/history", {"Content-Type": "text/plain"}),
        "post-without-origin": ("POST", "/api/history", {}),
        "retired-without-origin": ("POST", "/api/automation/1/complete", {}),
    }
    result = {}
    for label, (method, path, headers) in cases.items():
        result[label] = exchange(port, method, path, headers=headers, body={} if method == "POST" else None,
                                 origin=not label.endswith("without-origin"))[0]
    cap = 131072
    for size in (cap, cap + 1):
        result[f"caller-body-{size}"] = exchange(
            port, "POST", "/api/connections/caller", body=fixture_body(size)
        )[0]
    return result


def compare_probes(root, inventory, node, native):
    with tempfile.TemporaryDirectory(prefix="vk-probe-binary-") as directory:
        target = Path(directory) / "vk"
        shutil.copy2(native, target)
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        with local_server(root, node, False) as node_port, local_server(root, target, True) as native_port:
            def pair(observe):
                left = observe(node_port)
                right = observe(native_port)
                result = {}
                for key in sorted(left.keys() | right.keys()):
                    reference = left.get(key, {"skipped": "Earlier reference step did not succeed."})
                    candidate = right.get(key, {"skipped": "Earlier native step did not succeed."})
                    result[key] = ({"both": reference} if reference == candidate else
                                   {"reference": reference, "native": candidate})
                return result
            return {
                "nativeBinarySha256": digest,
                "perRoute": pair(lambda port: anonymous_probes(inventory, port)),
                "sharedBoundaries": pair(boundary_probes),
                "browserSession": pair(lambda port: browser_session(port, inventory)),
            }


def json_text(document):
    return json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check saved route inventory against source.")
    parser.add_argument("--probe", action="store_true", help="Probe disposable local Node and native instances.")
    parser.add_argument("--node", type=Path, default=shutil.which("node"))
    parser.add_argument("--native", type=Path, default=ROOT / "target/debug/vk")
    args = parser.parse_args()
    if args.check and args.probe:
        parser.error("--check and --probe are separate operations")
    document = compile_inventory()
    output = ROOT / OUTPUT
    if args.check:
        saved = json.loads(output.read_text(encoding="utf-8"))
        saved.pop("localProbes", None)
        if saved != document:
            parser.exit(1, "Route inventory is stale. Run scripts/rust-reference/routes.py.\n")
    else:
        if args.probe:
            if not args.node or not args.native.is_file():
                parser.error("--probe requires Node and a compiled native vk binary")
            document["localProbes"] = compare_probes(ROOT, document, args.node.resolve(), args.native.resolve())
        output.write_text(json_text(document), encoding="utf-8")
    states = {state: sum(row["native"]["state"] == state for row in document["routes"])
              for state in ("mapped", "missing", "additional")}
    print(f"{len(document['routes'])} route entries; {states['mapped']} mapped, "
          f"{states['missing']} missing, {states['additional']} native-only.")


if __name__ == "__main__":
    main()
