"""Published HTTP rate edges on fresh disposable workspaces."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from shlex import quote
import subprocess
from threading import Thread
from time import monotonic
from uuid import uuid4

AUTH = {"/api/login", "/api/join", "/api/recover", "/api/setup"}
AGENT = {"/api/agent", "/api/agent/handoff", "/api/agent/launch"}
TEAM = {"/api/chat/connection", "/api/chat/oauth", "/api/chat/workspace-models"}
ROUTES = AUTH | AGENT | TEAM | {"/api/password", "/api/workflow/runs"}
SCENARIOS = {"rate-boundary", "rate-over", "installation-rate-boundary", "installation-rate-over"}
WRONG_PASSWORD = "Fictional incorrect fixture phrase 682!"
DISABLED_CODE = "Fictional-authorization-fixture-code-unused"
MODEL = "fixture-rate-model"
HOST = "rate.fixture.ts.net"


def supported(case):
    route, scene = case["route"], case["scenario"]
    return (route.startswith("POST ") and route.removeprefix("POST ") in ROUTES
            and scene in SCENARIOS)


def group(case):
    return case["route"], "installation" if case["scenario"].startswith("installation-") else "actor"


def edge(case):
    return "over" if case["scenario"].endswith("-over") else "boundary"


def rate_budget(published, key, bucket):
    policy = published[key]
    if key == "authentication":
        count = {
            "installation": policy["installation"], "actor": policy["normalizedUsername"],
        }[bucket]
    else:
        count = policy["actor"]
    return count, policy["windowSeconds"]


@contextmanager
def sentinel():
    """Only loopback transport is configured. Normal rate probes send no work."""
    class Model(BaseHTTPRequestHandler):
        def log_message(self, *_):
            return

        def do_POST(self):
            self.server.calls += 1
            self.send_response(503)
            self.send_header("Content-Length", "0")
            self.end_headers()

    with ThreadingHTTPServer(("127.0.0.1", 0), Model) as model:
        model.calls = 0
        worker = Thread(target=model.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        worker.start()
        try:
            yield model, f"http://127.0.0.1:{model.server_port}/fixture-model"
        finally:
            model.shutdown()
            worker.join()


def launcher(directory, engine, executable, env, team_data=None):
    script = directory / "launch"
    arguments = (f"serve --task-preview --data {quote(str(team_data))} --port 0"
                 if engine == "native" and team_data is not None else '"$@"')
    script.write_text("#!/bin/sh\n" + "".join(
        f"export {key}={quote(str(value))}\n" for key, value in env.items()
    ) + f"exec {quote(str(executable))} {arguments}\n")
    script.chmod(0o700)
    return script


def prepare_team(root, directory, engine, executable, credentials):
    data = (directory / "workspace").resolve()
    args = [str(data), HOST, "Rate fixture team", credentials["username"]]
    base = [str(executable), *(["workspace.js"] if engine == "node" else [])]

    def command(action, fields):
        proc = subprocess.run(base + [action, *fields], capture_output=True, check=True,
                              cwd=root / "standalone", timeout=15,
                              env={"HOME": str(directory), "PATH": "/usr/bin:/bin", "LANG": "C"})
        return json.loads(proc.stdout)

    plan = command("plan-team", args)
    enrollment = command("enroll-team", [*args, plan["workspace"]])
    key_path = Path(enrollment["keyFile"]).resolve()
    if key_path.parent != data or key_path.stat().st_mode & 0o777 != 0o600:
        raise ValueError("Invalid disposable enrollment key path")
    return data, plan["workspace"], key_path.read_text().strip()


def fixture_environment(path, endpoint):
    if path in AGENT:
        return {"VERITAS_NATIVE_LOOPBACK_CHAT": "1", "VERITAS_MODEL_URL": endpoint,
                "VERITAS_MODEL_NAME": MODEL}
    if path not in TEAM:
        return {}
    env = {"VERITAS_TEAM_HOST": HOST}
    if path == "/api/chat/connection":
        env["VERITAS_TEAM_PERSONAL_OPENAI"] = "1"
    if path == "/api/chat/oauth":
        env.update(VERITAS_TEAM_GOOGLE_CLIENT_ID="fixture-inert-client",
                   VERITAS_TEAM_GOOGLE_CLIENT_SECRET="fictional-rate-fixture-only",
                   VERITAS_TEAM_GOOGLE_PROJECT="fixture-rate-project",
                   VERITAS_TEAM_GOOGLE_MODEL="gemini-test")
    if path == "/api/chat/workspace-models":
        env.update(VERITAS_NATIVE_LOOPBACK_CHAT="1", VERITAS_TEAM_MODEL_URL=endpoint,
                   VERITAS_TEAM_MODEL_NAME=MODEL, VERITAS_TEAM_MODEL_MONTHLY_REQUESTS="10")
    return env


def prepared_request(path, port, fixture, exchange, credentials, actor_headers, workspace, bucket):
    if path in AUTH:
        def auth_attempt(index):
            username = ("rate-budget-" + str(index) if bucket == "installation" else
                        "Fixture-Rate-Account" if index % 2 else "fixture-rate-account")
            body = {**credentials, "username": username, "code": DISABLED_CODE}
            return exchange(port, "POST", path, body=body, headers={})
        return auth_attempt, (409 if path == "/api/setup" else 403)

    if path == "/api/password":
        payload = {"current": WRONG_PASSWORD, "password": "Fictional unused replacement phrase 872!"}
        return (lambda _: exchange(port, "POST", path, body=payload, headers=actor_headers)), 403

    if path == "/api/workflow/runs":
        if fixture.create_task("Rate workflow fixture") is None:
            return None
        state = fixture.actor_state(actor_headers)
        if not state:
            return None
        identifier = str(uuid4())
        definition = {
            "id": identifier, "archived": False, "editions": [{
                "name": "Rate workflow fixture", "edition": 1, "trigger": "manual",
                "steps": [{"kind": "result", "label": "Fictional result", "field": "title"}],
            }],
        }
        reply, _, _ = fixture.call("/api/save", {
            "workspace": workspace, "revision": state["revision"], "version": state["version"],
            "mutation": str(uuid4()), "name": credentials["name"],
            "data": {**state["shared"], **state["prefs"], "workflows": [definition]},
        })
        if reply["status"] != 200:
            return None
        body = {"workspace": workspace, "workflow": identifier, "action": "list"}
        return (lambda _: exchange(port, "POST", path, body=body, headers=actor_headers)), 200

    if path in AGENT:
        visibility, info, _ = fixture.call("/api/state")
        if visibility["status"] != 200 or "Veritas" not in info.get("engines", []):
            return None
        if path == "/api/agent/handoff":
            handoff = {"action": "request", "task": 9_007_199_254_740_991, "session": "0" * 10}
            return (lambda _: exchange(port, "POST", path, body=handoff, headers=actor_headers)), 409
        controls, preview, _ = fixture.call("/api/agent/controls", {"action": "preview", "engine": "Veritas"})
        if controls["status"] != 200:
            return None

        def launch(_):
            # This task and thread do not exist. The dispatch gate must reject
            # them before looking up or opening any provider connection.
            body = {"engine": "Veritas", "task": 9_007_199_254_740_991, "requestId": str(uuid4()),
                    "threadId": str(uuid4()), "messages": [{"role": "user", "content": "Fictional rate fixture"}],
                    "previewRevision": preview["revision"]}
            if isinstance(preview.get("providerRevision"), str):
                body["providerRevision"] = preview["providerRevision"]
            return exchange(port, "POST", path, body=body, headers=actor_headers)
        return launch, 409

    if path == "/api/chat/workspace-models":
        reply, state, _ = exchange(port, "GET", "/api/state", headers=actor_headers)
        settings = state.get("workspaceChatSettings", {})
        if reply["status"] != 200 or not isinstance(settings.get("revision"), str):
            return None

        def update(_):
            result = exchange(port, "POST", path, body={"revision": settings["revision"], "models": [MODEL]},
                              headers=actor_headers)
            if result[0]["status"] == 200 and "revision" in result[1]:
                settings.update(result[1])
            return result
        return update, 200

    # Both operations only drop local state. The fixture never follows a sign-in
    # redirect, supplies a live account, or submits a message to either service.
    return (lambda _: exchange(port, "POST", path, body={"action": "disconnect"}, headers=actor_headers)), 200


def measured_edges(send, allowance, window, expected, elapsed_before=0):
    start = monotonic()
    statuses = []
    result = {}
    for index in range(1, allowance + 2):
        reply, payload, cookie = send(index)
        status = reply["status"]
        statuses.append(status)
        if index == 1 and expected is None:
            expected = status if 200 <= status < 500 and status != 429 else None
        if index == allowance:
            result["boundary"] = reply, payload, cookie
        if index == allowance + 1:
            result["over"] = reply, payload, cookie
    within = monotonic() - start + elapsed_before < window
    prior_allowed = expected is not None and all(status == expected for status in statuses[:-1])
    result["boundary"][0]["rateContract"] = within and prior_allowed
    reply, _, cookie = result["over"]
    reply["rateContract"] = (within and prior_allowed and reply["status"] == 429
                             and reply.get("error") == "Too many attempts. Try again in a minute."
                             and not cookie)
    return result


def mixed_agent_requests(primary, secondary, available):
    def send(index):
        if index < available:
            return secondary[(index - 1) % len(secondary)](index)
        return primary(index)
    return send


def capture(root, directory, engine, executable, route_tool, fixture_type, credentials,
            limits, key, case, requested):
    route, bucket = group(case)
    path = route.removeprefix("POST ")
    allowance, window = rate_budget(limits, key, bucket)
    directory.mkdir()
    with sentinel() as (model, endpoint):
        env = fixture_environment(path, endpoint)
        if path in TEAM:
            data, workspace, code = prepare_team(root, directory, engine, executable, credentials)
            env["VERITAS_DATA"] = str(data)
        else:
            data = None
        command = launcher(directory, engine, executable, env, data)
        with route_tool["local_server"](root, command, engine == "native") as port:
            exchange = route_tool["exchange"]
            fixture = fixture_type(port)
            initial = monotonic()
            if path in TEAM:
                team_headers = {"Host": HOST, "Origin": "https://" + HOST, "X-Forwarded-Proto": "https"}
                claimed, actor, cookie = exchange(port, "POST", "/api/recover",
                                                  body={**credentials, "code": code}, headers=team_headers)
                if claimed["status"] != 200 or not actor.get("actor") or not cookie:
                    return {}
                headers = {**team_headers, "Cookie": cookie.split(";", 1)[0],
                           "X-Veritas-User": actor["actor"], "X-Veritas-Workspace": workspace}
            else:
                fixture.start_owner()
                headers = fixture.session
                if not headers:
                    return {}
                workspace = headers["X-Veritas-Workspace"]

            # The one fixture enrollment consumes an installation authentication
            # attempt, on an account that is distinct from every probed account.
            available = allowance - int(key == "authentication" and bucket == "installation")
            prepared = prepared_request(path, port, fixture, exchange, credentials,
                                        headers, workspace, bucket)
            if prepared is None:
                return {}
            send, expected = prepared
            if path in AGENT:
                others = [
                    prepared_request(other, port, fixture, exchange, credentials, headers, workspace, bucket)
                    for other in sorted(AGENT - {path})
                ]
                if any(value is None for value in others):
                    return {}
                # The last allowed request and the denied request both use
                # this route. The preceding calls exercise the shared budget.
                send = mixed_agent_requests(send, [value[0] for value in others], available)
            measured = measured_edges(send, available, window, expected, monotonic() - initial)
            state, snapshot, _ = exchange(port, "GET", "/api/state", headers=headers)
            control_ok = state["status"] == 200 and snapshot.get("workspace") == workspace and model.calls == 0
            for response, _, _ in measured.values():
                response["rateContract"] = response["rateContract"] and control_ok
            return {label: response for label, response in measured.items() if label in requested}
