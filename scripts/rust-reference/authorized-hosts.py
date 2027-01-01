"""Authorization evidence for host actions in disposable loopback services."""

from contextlib import contextmanager
from datetime import date
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import selectors
import subprocess
import sys
from time import monotonic

ROUTES = {"/api/backups", "/api/git", "/api/pi/check", "/api/tailscale"}
RATES = {"/api/git": ("git", "actor"), "/api/pi/check": ("pi/check", "installation"),
         "/api/tailscale": ("tailscale", "installation")}
PARSER = {"body-exact", "body-over", "chunked-body-over", "malformed-json"}
DENIALS = {"role-denied": 403, "wrong-actor": 409, "foreign-workspace": 404,
           "revoked-or-expired": 401, "foreign-origin": 403, "untrusted-forwarding": 403,
           "wrong-mime": 400, "no-origin": 403}
METHODS = {"method-get", "method-head", "method-options"}
ROLES = {"owner", "admin", "member", "reviewer", "viewer"}
TAILSCALE = ("/Applications/Tailscale.app/Contents/MacOS/Tailscale",
             "/opt/homebrew/bin/tailscale", "/usr/bin/tailscale", "/usr/local/bin/tailscale")
TAILSCALE_OFFLINE = {"Tailscale CLI not found on this host.",
                     "Unable to read Tailscale status. Check host permissions."}
FOREIGN = "00000000-0000-4000-8000-000000000001"
REPO_NAME = "fixture/host-actions"
COMMIT_DATE = "2025-01-06T01:02:03-06:00"
TASK = "Host action fixture task"


def supported(case):
    route, actor, scene = (case[key] for key in ("route", "actor", "scenario"))
    path = route.removeprefix("POST ")
    if path not in ROUTES or actor not in ROLES:
        return False
    if scene in {"rate-boundary", "rate-over"}:
        return actor == "owner" and path in RATES
    return scene in DENIALS or actor == "owner" and scene in PARSER | METHODS | {
        "valid", "unavailable-dependency",
    }


def isolated_command(directory, env):
    # Node checks the absolute names with existsSync, which can still return true
    # under macOS metadata denial. The kernel must also deny every execution.
    if sys.platform != "darwin":
        if any(Path(path).exists() for path in TAILSCALE):
            raise RuntimeError("Cannot isolate the installed Tailscale CLI on this host.")
        return []
    canary = directory / "execution-canary"
    canary.write_text("#!/bin/sh\nexit 0\n")
    canary.chmod(0o700)
    paths = {path for name in (*TAILSCALE, str(canary))
             for path in (name, str(Path(name).resolve()))}
    arguments = " ".join(f"(literal {json.dumps(path)})" for path in sorted(paths))
    profile = f"(version 1)(allow default)(deny file-read* process-exec {arguments})"
    sandbox = ["/usr/bin/sandbox-exec", "-p", profile]
    control = subprocess.run([str(canary)], cwd=directory, env=env, timeout=5,
                             capture_output=True, check=False)
    blocked = subprocess.run([*sandbox, str(canary)], cwd=directory, env=env, timeout=5,
                             capture_output=True, check=False)
    if control.returncode != 0 or blocked.returncode == 0 or b"Operation not permitted" not in blocked.stderr:
        raise RuntimeError("Cannot verify the host program isolation.")
    return sandbox


def git_repo(directory, env):
    repository = directory / "repository"
    repository.mkdir()
    source = repository / "fixture.txt"
    source.write_text("Synthetic Git evidence.\n")

    def git(*args):
        return subprocess.run(["/usr/bin/git", "-c", "core.hooksPath=/dev/null", *args],
                              cwd=repository, env=env, check=True, capture_output=True,
                              text=True, timeout=8).stdout.strip()

    git("init", "-q", "--template=")
    git("add", "--", source.name)
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
        "commit", "-qm", "Synthetic host evidence")
    return repository, git("rev-parse", "HEAD"), git("rev-parse", "HEAD:fixture.txt"), git


PI_BUNDLE = """import { readFileSync } from 'node:fs';
if (process.argv[2] === '--version') { console.log('1.12.0'); process.exit(0); }
if (!process.argv.includes('--offline') || !process.argv.includes('--no-tools')) process.exit(1);
const model = {provider: 'fixture', id: 'fixture-pi'};
const data = { get_state: {isStreaming:false, messageCount:0, pendingMessageCount:0, model},
  get_session_stats: {totalMessages:0, toolCalls:0}, get_available_models: {models:[model]}, abort: {} };
for (const line of readFileSync(0, 'utf8').trim().split('\\n')) {
  const {type, id} = JSON.parse(line);
  if (!Object.hasOwn(data, type)) process.exit(1);
  console.log(JSON.stringify({type:'response', success:true, command:type, id, data:data[type]}));
}
"""


@contextmanager
def service(root, directory, engine, executable, path, variant):
    directory.mkdir(mode=0o700)
    directory = directory.resolve()
    home = directory / "home"
    home.mkdir(mode=0o700)
    data = directory / "data"
    env = {"HOME": str(home), "PATH": "/usr/bin:/bin", "LANG": "C", "TMPDIR": str(directory),
           "PORT": "0", "VERITAS_DATA": str(data), "VERITAS_SAVE_MIB": "8",
           "VERITAS_PI_CLI": str(directory / "missing" / "cli.mjs"),
           "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
           "GIT_TERMINAL_PROMPT": "0", "GIT_ALLOW_PROTOCOL": "", "GIT_NO_LAZY_FETCH": "1",
           "GIT_AUTHOR_DATE": COMMIT_DATE, "GIT_COMMITTER_DATE": COMMIT_DATE}
    repository = None
    if path == "/api/git" and variant == "regular":
        repository = git_repo(directory, env)
        env["VERITAS_GIT_REPOSITORIES"] = json.dumps({0: {"path": str(repository[0]),
                                                        "github": REPO_NAME}})
    if path == "/api/pi/check" and variant != "offline":
        bundle = directory / "pi"
        bundle.mkdir(mode=0o700)
        (bundle / "cli.mjs").write_text(PI_BUNDLE)
        env.update(VERITAS_PI_CLI=str(bundle / "cli.mjs"), VERITAS_SYNTHETIC_CHAT="1",
                   VERITAS_SYNTHETIC_PI="1")
    # Only the Tailscale route can discover absolute external executables.
    # Pi already isolates its own inert probe and cannot nest that sandbox.
    sandbox = isolated_command(directory, env) if path == "/api/tailscale" else []
    command = ([str(executable), "serve", "--task-preview", "--data", str(data), "--port", "0"]
               if engine == "native" else [str(executable), str(root / "standalone/server.js")])
    child = subprocess.Popen([*sandbox, *command], cwd=directory, env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(child.stdout, selectors.EVENT_READ)
            end = monotonic() + 15
            output = b""
            while monotonic() < end and selector.select(max(0, end - monotonic())):
                part = os.read(child.stdout.fileno(), 4096)
                if not part or len(output) >= 65536:
                    break
                output += part
                match = re.search(rb"VERITAS listening at http://127\.0\.0\.1:([0-9]+)\r?\n", output)
                if match:
                    yield int(match[1]), data, repository
                    return
        raise RuntimeError("Host fixture did not announce an isolated loopback port.")
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=4)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=4)
        child.stdout.close()


def observation(result, valid):
    summary, _, cookie = result
    summary["hostContract"] = not cookie and valid
    return result


def backup_fingerprint(data):
    folder = data / "automatic-backups"
    if not folder.is_dir():
        return ()
    return tuple((entry.name, entry.stat().st_mode & 0o777, sha256(entry.read_bytes()).hexdigest())
                 for entry in sorted(folder.iterdir()) if entry.is_file())


def backup_contract(data, engine, payload, offline=False):
    if not isinstance(payload, dict) or set(payload) != {"last", "error", "restoredAt"}:
        return False
    if payload["restoredAt"] is not None or payload["error"] is not offline:
        return False
    if offline:
        return payload["last"] is None and not backup_fingerprint(data)
    suffix = ".vknative" if engine == "native" else ".json"
    copies = backup_fingerprint(data)
    last = payload["last"]
    try:
        canonical = date.fromisoformat(last).isoformat()
    except (TypeError, ValueError):
        return False
    return (canonical == last and len(copies) == 1 and copies[0][0] == last + suffix
            and copies[0][1] & 0o077 == 0 and copies[0][2] != sha256(b"").hexdigest())


def pi_contract(payload, engine, offline=False):
    if offline:
        return payload == {"enabled": False, "executable": "missing", "version": None,
                           "protocol": "unchecked", "model": "unchecked", "policy": "disabled"}
    expected = {"enabled": engine == "native", "executable": "found", "version": "1.12.0",
                "protocol": "compatible", "model": "available", "policy": "probe-only",
                "selection": ["fixture", "fixture-pi"]}
    if engine == "native":
        expected["synthetic"] = True
    return payload == expected


def dependency_contract(path, result, engine, data, offline=False):
    proof, payload, _ = result
    if proof["status"] != 200:
        return False
    if path == "/api/backups":
        return backup_contract(data, engine, payload, offline)
    if path == "/api/pi/check":
        return pi_contract(payload, engine, offline)
    return isinstance(payload, dict) and set(payload) == {"message"} and payload["message"] in TAILSCALE_OFFLINE


def board_state(fixture):
    response, state, _ = fixture.call("/api/state")
    if response["status"] != 200 or not isinstance(state.get("shared"), dict):
        raise RuntimeError("Host fixture could not read its board.")
    return state["revision"], state["version"], state["shared"]


def git_request(fixture, task, ref):
    revision, version, _ = board_state(fixture)
    return {"task": task, "action": "link", "ref": ref, "revision": revision, "version": version}


def git_effect(fixture, request, repository):
    _, commit, blob, git = repository
    revision, _, before = board_state(fixture)
    invalid = fixture.call("/api/git", {**request, "ref": blob})
    refused_blob = (invalid[0]["status"] == 400 and invalid[1] == {"error": "Choose a commit object."}
                    and board_state(fixture)[2] == before)
    result = fixture.call("/api/git", request)
    if result[0]["status"] != 200:
        return observation(result, False)
    linked_revision, linked_version, linked_board = board_state(fixture)
    linked = next(item for item in linked_board["tasks"] if item["id"] == request["task"])
    undo = {**request, "action": "unlink", "ref": commit}
    stale = fixture.call("/api/git", undo)
    stable = board_state(fixture) == (linked_revision, linked_version, linked_board)
    removed = fixture.call("/api/git", {**undo, "revision": linked_revision, "version": linked_version})
    final_revision, _, final_board = board_state(fixture)
    current = next(item for item in final_board["tasks"] if item["id"] == request["task"])
    return observation(result, refused_blob and linked_revision == revision + 1
                       and final_revision == linked_revision + 1
                       and result[1] == {"revision": linked_revision, "version": linked_version}
                       and linked.get("commits") == [{"hash": commit, "date": COMMIT_DATE,
                                                     "project": 0, "repo": REPO_NAME}]
                       and stale[0]["status"] == 409 and stable and removed[0]["status"] == 200
                       and not current.get("commits") and linked["events"][-1][1] == "Linked commit " + commit
                       and current["events"][-1][1] == "Unlinked commit " + commit
                       and git("rev-parse", "HEAD") == commit and not git("status", "--porcelain"))


def run_case(path, case, row, fixture, data, engine, repo, task, bodies):
    actor, scene, method = (case[key] for key in ("actor", "scenario", "actual_method"))
    if scene in PARSER:
        result = bodies["exercise"](fixture, case, row)
        return observation(result, result[0].get("parser") is True) if result is not None else None
    if scene in METHODS:
        result = fixture.request(fixture.port, method, path, headers=fixture.session)
        expected = {} if method == "HEAD" else {"error": "Local request required."}
        return observation(result, result[0]["status"] == 403 and result[1] == expected)

    offline = scene == "unavailable-dependency"
    body = ({"verify": True} if path == "/api/backups" else
            git_request(fixture, task, repo[1] if repo else "1234") if path == "/api/git" else {})
    if scene in {"valid", "unavailable-dependency"}:
        if path == "/api/git":
            if repo:
                return git_effect(fixture, body, repo)
            prior = board_state(fixture)
            result = fixture.call(path, body)
            return observation(result, result[0]["status"] == 400 and board_state(fixture) == prior
                               and result[1] == {"error": "No repository configured for this project."})
        result = fixture.call(path, body)
        verified = dependency_contract(path, result, engine, data, offline)
        if path == "/api/backups" and verified and not offline:
            copies = backup_fingerprint(data)
            again = fixture.call(path, body)
            verified = (dependency_contract(path, again, engine, data) and again[1] == result[1]
                        and backup_fingerprint(data) == copies)
        return observation(result, verified)

    browser = fixture.join_role(actor)
    if not browser:
        return None
    headers = dict(browser)
    if scene == "wrong-actor":
        other = fixture.join_role("member" if actor == "owner" else "owner")
        if not other:
            return None
        headers["X-Veritas-User"] = other["X-Veritas-User"]
    elif scene == "foreign-workspace":
        headers["X-Veritas-Workspace"] = FOREIGN
        body["workspace"] = FOREIGN
    elif scene == "revoked-or-expired":
        if fixture.revoke_browser(actor, browser)[0]["status"] != 200:
            return None
    elif scene == "foreign-origin":
        headers["Origin"] = "https://fixture.invalid"
    elif scene == "untrusted-forwarding":
        headers["Forwarded"] = "proto=https"
    elif scene == "wrong-mime":
        headers["Content-Type"] = "text/plain"
    state = board_state(fixture) if path == "/api/git" and scene != "revoked-or-expired" else None
    copies = backup_fingerprint(data) if path == "/api/backups" else None
    result = fixture.request(fixture.port, "POST", path, body=body, headers=headers,
                             origin=scene != "no-origin")
    return observation(result, result[0]["status"] == DENIALS[scene]
                       and (state is None or board_state(fixture) == state)
                       and (copies is None or backup_fingerprint(data) == copies))


def capture(root, directory, engine, executable, fixture_type, cases, rows, limits, bodies, rate):
    """Return case-slug to HTTP observation tuples. Only supported host cases belong here."""
    if engine not in {"node", "native"} or any(not supported(case) for case in cases.values()):
        raise ValueError("Expected isolated host-action cases.")
    directory.mkdir(mode=0o700)
    groups = {}
    for slug, case in cases.items():
        path = case["route"].removeprefix("POST ")
        scene = case["scenario"]
        variant = ("rate" if scene.startswith("rate-") else "offline" if scene == "unavailable-dependency"
                   else "revoked" if scene == "revoked-or-expired" else "regular")
        groups.setdefault((path, variant), []).append((slug, case))

    results = {}
    for index, ((path, variant), selected) in enumerate(groups.items()):
        with service(root, directory / str(index), engine, executable, path, variant) as (port, data, repo):
            fixture = fixture_type(port)
            fixture.start_owner()
            if not fixture.session:
                continue
            if path == "/api/backups" and variant == "offline":
                with (data / "automatic-backups").open("x") as blocker:
                    blocker.write("Synthetic unavailable backup directory.\n")
            task = fixture.create_task(TASK) if path == "/api/git" else None
            if path == "/api/git" and task is None:
                continue
            if variant == "rate":
                key, bucket = RATES[path]
                allowance = limits[key][bucket]
                request = git_request(fixture, task, "not-an-object") if path == "/api/git" else {}
                valid = []

                def send(index):
                    reply = fixture.call(path, request)
                    if index <= allowance:
                        valid.append(reply[1] == {"error": "Enter at least four hexadecimal characters."}
                                     if path == "/api/git" else dependency_contract(path, reply, engine, data))
                    return reply

                edges = rate["measured_edges"](send, allowance, limits[key]["windowSeconds"],
                                               400 if path == "/api/git" else 200)
                for slug, case in selected:
                    result = edges[case["scenario"].removeprefix("rate-")]
                    results[slug] = observation(result, all(valid) and result[0]["rateContract"])
                continue
            for slug, case in sorted(selected, key=lambda pair: variant == "revoked" and pair[1]["actor"] == "owner"):
                result = run_case(path, case, rows[case["route"]], fixture, data, engine, repo, task, bodies)
                if result is not None:
                    results[slug] = result
    return results
