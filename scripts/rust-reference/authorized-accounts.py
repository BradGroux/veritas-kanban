"""Local account and connection-management assertions for the authorized ledger."""

import json
import re
from uuid import UUID

READER = "/api/connections/reader"
OWNER = "/api/connections/owner"
FEED = "/api/changes"
SUMMARY = "/api/agent/summary"
PASSWORD = "/api/password"
LOGIN = "/api/login"
RECOVER = "/api/recover"
PASSWORD_ROLES = {"owner", "admin", "member", "reviewer", "viewer"}
JOIN = "/api/join"
SETUP = "/api/setup"
COOKIE_ROUTES = {LOGIN: "login-user", RECOVER: "recovery-holder", PASSWORD: "owner"}
VERSIONS = {"missing-version", "unknown-version"}
MANAGEMENT = {"reader-list", "reader-pause", "reader-resume", "reader-rotate"}
READER_FIELDS = ["seq", "revision", "task", "actor", "at", "kind", "fields"]
READER_STATUS = {"id", "actor", "paused", "expires", "remaining", "scope", "projects", "fields", "spend"}
NEW_PASSWORD = "Fictional replacement account passphrase 864!"


def supported(case):
    route, actor, scene = case["route"], case["actor"], case["scenario"]
    if route == "GET " + SUMMARY:
        return ((actor, scene) in {("owner", "wrong-credential-class"), ("totals-token", "foreign-workspace")})
    if not route.startswith("POST "):
        return False
    path = route.removeprefix("POST ")
    if scene == "invalid-or-used-credential":
        return actor == "anonymous" and path in {LOGIN, JOIN, RECOVER, SETUP}
    if scene == "valid" and path in {LOGIN, JOIN, RECOVER}:
        return actor == ("invite-holder" if path == JOIN else COOKIE_ROUTES[path])
    if scene == "local-cookie":
        return COOKIE_ROUTES.get(path) == actor
    if path == PASSWORD:
        return scene == "valid" and actor in PASSWORD_ROLES
    if path in {OWNER, READER} and actor == "owner":
        return scene in VERSIONS or path == READER and scene in MANAGEMENT
    return False


def check_cookie(cookie, engine, workspace):
    """Validate private cookie attributes and return only its request form."""
    if not isinstance(cookie, str):
        return None
    pair, *attributes = [part.strip() for part in cookie.split(";")]
    name, sep, token = pair.partition("=")
    expected = "vk7" if engine == "node" else "vk7_preview_" + UUID(workspace).hex
    if (sep != "=" or name != expected or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token)
            or len(attributes) != 4
            or set(attributes) != {"HttpOnly", "Max-Age=1209600", "Path=/", "SameSite=Lax"}):
        return None
    return pair


def checked(reply, expected, valid):
    reply[0]["accountContract"] = reply[0]["status"] == expected and bool(valid)
    return reply


def signed_in(snapshot, actor, workspace):
    if not isinstance(snapshot, dict) or snapshot.get("workspace") != workspace:
        return False
    slot = snapshot.get("slot")
    accounts = snapshot.get("accounts")
    return (type(slot) is int and isinstance(accounts, list) and 0 <= slot < len(accounts)
            and accounts[slot].get("id") == actor)


def reader_status(value, identifier, actor, paused):
    return (
        isinstance(value, dict) and value.keys() == READER_STATUS and value.get("id") == identifier
        and value.get("actor") == actor and value.get("paused") is paused
        and type(value.get("expires")) is int and value["expires"] > 0
        and type(value.get("remaining")) is int and value["remaining"] >= 0
        and value.get("scope") == "changes.read" and value.get("projects") == "all"
        and value.get("fields") == READER_FIELDS and value.get("spend") == 0
    )


class Accounts:
    def __init__(self, fresh, credentials, peer_credentials, engine):
        self.fresh = fresh
        self.credentials = credentials
        self.peer_credentials = peer_credentials
        self.engine = engine

    @staticmethod
    def workspace(fixture):
        return fixture.session["X-Veritas-Workspace"]

    @staticmethod
    def state(fixture, headers):
        reply, body, _ = fixture.call("/api/state", headers=headers)
        return body if reply["status"] == 200 else {}

    def accepted_browser(self, fixture, headers, reply):
        response, _, cookie = reply
        workspace = self.workspace(fixture)
        actor = headers["X-Veritas-User"]
        pair = check_cookie(cookie, self.engine, workspace)
        if response["status"] != 200 or pair is None or pair == headers["Cookie"]:
            return False
        snapshot = self.state(fixture, {**headers, "Cookie": pair})
        return signed_in(snapshot, actor, workspace)

    def login(self, fixture):
        headers = fixture.session
        reply = fixture.call(LOGIN, dict(self.credentials), {})
        return checked(reply, 200, self.accepted_browser(fixture, headers, reply)
                       and signed_in(self.state(fixture, headers), headers["X-Veritas-User"], self.workspace(fixture)))

    def password(self, fixture, role):
        headers = fixture.join_role(role)
        if not headers:
            return None
        current = self.credentials if role == "owner" else self.peer_credentials
        snapshot = self.state(fixture, headers)
        if not signed_in(snapshot, headers["X-Veritas-User"], self.workspace(fixture)):
            return None
        account = snapshot["accounts"][snapshot["slot"]]
        if account.get("role") != role or not isinstance(account.get("username"), str):
            return None
        reply = fixture.call(PASSWORD, {"current": current["password"], "password": NEW_PASSWORD}, headers)
        if not self.accepted_browser(fixture, headers, reply):
            return checked(reply, 200, False)
        expired = self.state(fixture, headers)
        prior = fixture.call(LOGIN, {"username": account["username"], "password": current["password"]}, {})[0]
        replacement = fixture.call(LOGIN, {"username": account["username"], "password": NEW_PASSWORD}, {})
        return checked(reply, 200, expired.get("expired") is True and prior["status"] == 403
                       and self.accepted_browser(fixture, headers, replacement))

    def recover(self, fixture):
        headers = fixture.session
        if fixture.setup is None or not isinstance(code := fixture.setup[1].get("recovery"), str):
            return None
        body = {**self.credentials, "password": NEW_PASSWORD, "code": code}
        reply = fixture.call(RECOVER, body, {})
        if not self.accepted_browser(fixture, headers, reply):
            return checked(reply, 200, False)
        new_code = reply[1].get("recovery")
        expired = self.state(fixture, headers)
        replay = fixture.call(RECOVER, body, {})[0]
        return checked(reply, 200, expired.get("expired") is True and replay["status"] == 403
                       and isinstance(new_code, str) and new_code != code)

    def version(self, fixture, path, scene):
        body = {"workspace": self.workspace(fixture), "version": 1,
                **({"manage": "list"} if path == READER else {"command": "list"})}
        baseline = fixture.call(path, body)
        if baseline[0]["status"] != 200:
            return None
        invalid = dict(body)
        if scene == "missing-version":
            invalid.pop("version")
        else:
            invalid["version"] = 2
        denied = fixture.call(path, invalid)
        after = fixture.call(path, body)
        return checked(denied, 406 if path == READER else 403,
                       after[0]["status"] == 200 and after[1] == baseline[1] and not denied[2])

    def issue_reader(self, fixture):
        request = {"workspace": self.workspace(fixture), "version": 1}
        response, grant, _ = fixture.call(READER, {**request, "scope": "changes.read"})
        if response["status"] != 200 or not isinstance(grant.get("code"), str) or not isinstance(grant.get("id"), str):
            return None
        headers = {
            "X-Veritas-Reader": grant["code"], "X-Veritas-Workspace": self.workspace(fixture),
            "X-Veritas-Connection-Version": "1", "X-Veritas-User": fixture.session["X-Veritas-User"],
        }
        return grant, headers

    def listed(self, fixture, first, second):
        reply = fixture.call(READER, {"workspace": self.workspace(fixture), "version": 1, "manage": "list"})
        body = reply[1]
        entries = body.get("readers")
        if not isinstance(entries, list) or len(entries) != 2:
            return checked(reply, 200, False)
        grants = {grant["id"]: grant for grant in (first, second)}
        actor = fixture.session["X-Veritas-User"]
        observed = {entry["id"]: entry for entry in entries if isinstance(entry.get("id"), str)}
        serialized = json.dumps(body)
        return checked(reply, 200, body.get("readersPaused") is False and observed.keys() == grants.keys()
                       and all(reader_status(observed[key], key, actor, False)
                               and grant["code"] not in serialized for key, grant in grants.items()))

    def manage_reader(self, fixture, scene):
        issued = self.issue_reader(fixture)
        sibling = self.issue_reader(fixture)
        if issued is None or sibling is None:
            return None
        grant, headers = issued
        other, other_headers = sibling
        if scene == "reader-list":
            return self.listed(fixture, grant, other)
        baseline, _, _ = fixture.call(FEED, headers=headers)
        if baseline["status"] != 200:
            return None
        actor = fixture.session["X-Veritas-User"]
        base = {"workspace": self.workspace(fixture), "version": 1, "id": grant["id"]}
        switch = scene.removeprefix("reader-")
        if switch == "resume":
            paused = fixture.call(READER, {**base, "manage": "pause"})
            blocked = fixture.call(FEED, headers=headers)[0]
            if paused[0]["status"] != 200 or blocked["status"] != 403:
                return None
        reply = fixture.call(READER, {**base, "manage": switch})
        if reply[0]["status"] != 200 or not isinstance(reply[1], dict):
            return checked(reply, 200, False)
        body = reply[1]
        current, _, _ = fixture.call(FEED, headers=headers)
        other_status, _, _ = fixture.call(FEED, headers=other_headers)
        if switch == "rotate":
            code = body.get("code")
            if not isinstance(code, str) or code == grant["code"]:
                return checked(reply, 200, False)
            swapped, _, _ = fixture.call(FEED, headers={**headers, "X-Veritas-Reader": code})
            status = {label: item for label, item in body.items() if label not in {"code", "workspace"}}
            valid = (reader_status(status, grant["id"], actor, False)
                     and body.get("workspace") == self.workspace(fixture)
                     and current["status"] == 401 and swapped["status"] == 200)
        else:
            paused = switch == "pause"
            valid = (reader_status(body.get("reader"), grant["id"], actor, paused)
                     and body.get("readersPaused") is False and "code" not in body
                     and current["status"] == (403 if paused else 200))
        return checked(reply, 200, valid and other_status["status"] == 200 and not reply[2])

    def join(self, fixture, replay):
        credentials = fixture.credential("invite-holder")
        if not credentials:
            return None
        reply = fixture.call(JOIN, credentials, {})
        actor = reply[1].get("actor")
        if not isinstance(actor, str) or actor == fixture.session["X-Veritas-User"]:
            return None
        peer = {**fixture.session, "X-Veritas-User": actor}
        valid = self.accepted_browser(fixture, peer, reply)
        if replay:
            retry = fixture.call(JOIN, {**credentials, "username": "fictional-again"}, {})
            return checked(retry, 403, valid and not retry[2])
        return checked(reply, 200, valid)

    def invalid(self, fixture, path):
        if path == JOIN:
            return self.join(fixture, True)
        if path == SETUP:
            attempt = fixture.call(SETUP, dict(self.peer_credentials), {})
            current = self.state(fixture, fixture.session)
            return checked(attempt, 409, not attempt[2] and signed_in(
                current, fixture.session["X-Veritas-User"], self.workspace(fixture)))
        code = fixture.setup[1].get("recovery")
        if not isinstance(code, str):
            return None
        change = {**self.credentials, "code": code, "password": NEW_PASSWORD}
        changed = fixture.call(RECOVER, change, {})
        if not self.accepted_browser(fixture, fixture.session, changed):
            return None
        denied = fixture.call(path, change if path == RECOVER else self.credentials, {})
        return checked(denied, 403, not denied[2] and signed_in(
            self.state(fixture, {**fixture.session, "Cookie": changed[2].split(";", 1)[0]}),
            fixture.session["X-Veritas-User"], self.workspace(fixture)))

    def summary(self, fixture, foreign=False):
        grant = fixture.grant_headers("totals-token")
        if not grant:
            return None
        allowed = fixture.call(SUMMARY, headers=grant)
        if allowed[0]["status"] != 200 or allowed[1].keys() != {"agent", "counts"}:
            return None
        if foreign:
            sibling = self.fresh()
            sibling.start_owner()
            if not sibling.session or self.workspace(sibling) == self.workspace(fixture):
                return None
            denied = sibling.call(SUMMARY, headers=grant)
        else:
            denied = fixture.call(SUMMARY, headers=fixture.session)
        still_allowed = fixture.call(SUMMARY, headers=grant)
        return checked(denied, 401, not denied[2] and still_allowed[0]["status"] == 200
                       and still_allowed[1] == allowed[1])

    def capture(self, case):
        if not supported(case):
            return None
        fixture = self.fresh()
        fixture.start_owner()
        if not fixture.session:
            return None
        route, scene = (case[key] for key in ("route", "scenario"))
        path = route.split(" ", 1)[1]
        if scene == "invalid-or-used-credential":
            return self.invalid(fixture, path)
        if path == JOIN:
            return self.join(fixture, False)
        if path == LOGIN:
            return self.login(fixture)
        if path == PASSWORD:
            return self.password(fixture, case["actor"])
        if path == RECOVER:
            return self.recover(fixture)
        if scene in VERSIONS:
            return self.version(fixture, path, scene)
        if path == READER:
            return self.manage_reader(fixture, scene)
        return self.summary(fixture, scene == "foreign-workspace")
