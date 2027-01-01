"""Rehearse a trusted local vk tarball with a fresh home, workspace and empty PATH."""
import argparse
import hashlib
import http.client
import importlib.util
import json
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
import uuid
from contextlib import closing, contextmanager

from inventory import require
from native_artifact import PACKAGE_SOURCES, ROOT, TARGETS, check_environment, inspect_archive
from verify import checked_members, content_digest

spec = importlib.util.spec_from_file_location("smoke", ROOT / "scripts/rust-reference/native-smoke.py")
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)
ACCOUNT = {"name": "Check Operator", "username": "checkoperator",
           "password": "Local rehearsal fixture only 1207"}


def install(package, target, stage):
    location, revision, expected = package
    require(re.fullmatch(r"[a-f0-9]{40}", revision), "Specify a full source revision")
    stage.mkdir()
    archive = stage / "distribution.tar.gz"
    with Path(location).open("rb") as source, archive.open("xb") as copy:
        while chunk := source.read(1048576):
            copy.write(chunk)
    require(content_digest(archive) == expected, "Archive differs from the reviewed digest")
    for filename in ("Cargo.lock", "rust-toolchain.toml", *PACKAGE_SOURCES.values()):
        data = subprocess.check_output(["git", "show", f"{revision}:{filename}"], cwd=ROOT)
        (stage / filename).parent.mkdir(parents=True, exist_ok=True)
        (stage / filename).write_bytes(data)
    manifest = inspect_archive(archive, target, revision, checked_members, stage)
    binary = stage / "vk"
    with tarfile.open(archive, "r:gz") as items, binary.open("xb") as output:
        source = items.extractfile("vk")
        while chunk := source.read(1048576):
            output.write(chunk)
    require(content_digest(binary) == manifest["binarySha256"], "Installed executable changed")
    binary.chmod(0o700)
    return binary, {**manifest, "archiveSha256": expected}


@contextmanager
def server(package, root, data):
    binary, metadata = package
    link = root / f"session-{uuid.uuid4()}"
    env = {"HOME": str(root), "PATH": "", "TMPDIR": str(root), "VERITAS_LINK_SESSION": str(link),
           "VERITAS_DATA": str(data), "PORT": "invalid"}
    service = subprocess.Popen(
        [binary, "serve", "--data", data, "--port", "0"],
        cwd=root, env={**env, "VERITAS_DATA": "/dev/null"}, start_new_session=True,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        port = smoke.startup_port(service.stdout)
        env["PORT"] = str(port)
        smoke.check_health(port)
        with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=5)) as connection:
            connection.request("GET", "/personal-core.wasm")
            response = connection.getresponse()
            require(response.status == 200 and
                    hashlib.sha256(response.read(16 * 1024 * 1024)).hexdigest() == metadata["personalWasmSha256"],
                    "The running server delivered a different Personal module")

        def vk(*args, payload=None, raw=False, failure=False):
            stdin = payload if isinstance(payload, str) else json.dumps(payload) if payload is not None else ""
            result = subprocess.run([binary, *args], input=stdin, cwd=root, env=env,
                                    capture_output=True, timeout=30, text=True)
            require(result.returncode == (1 if failure else 0), f"Unexpected exit from vk {args[0]}")
            require(ACCOUNT["password"] not in result.stdout + result.stderr, "Unexpected password output")
            if failure:
                require(not result.stdout, "Unexpected standard output on failure")
                return None
            return result.stdout.strip() if raw else json.loads(result.stdout)

        require(vk("--version", raw=True) == "vk " + metadata["version"], "Wrong installed version")
        require(vk("health", raw=True) is not None and vk("status")["status"] == "ok", "Unhealthy vk")
        require(vk("worker", "stdio", payload={"command": "discover"})["actions"] == ["checklist.open"],
                "Worker discovery changed")
        yield vk
        service.terminate()
        require(service.wait(timeout=smoke.SHUTDOWN_TIMEOUT) == 0, "Unclean shutdown")
        smoke.check_listener_closed(port)
    finally:
        smoke.cleanup_process(service)
        service.stdout.close()
        service.stderr.close()


def clean_install(root, candidate):
    with server(candidate, root, root / "clean") as vk:
        vk("api", "setup", "--stdin", payload=ACCOUNT)
        fresh = vk("api", "state")
        require(fresh["accounts"][fresh["slot"]]["role"] == "owner", "Clean setup lost ownership")
        attempt = str(uuid.uuid4())
        reply = vk("worker", "stdio", payload={
            "command": "execute", "attempt": attempt,
            "input": {"action": "checklist.open", "text": "- [x] Done\n- [ ] Check the installation"},
        })
        require(reply == {"attempt": attempt, "output": "- [ ] Check the installation"},
                "Clean installation returned a different checklist")
        vk("logout", raw=True)
        return fresh["workspace"]


def rollback_plan(root, candidate, baseline, after, frozen, copy):
    # Offline review must work even with no running service or Node runtime.
    output = root / "rollback-plan.json"
    result = subprocess.run(
        [candidate[0], "migration", "rollback", baseline, after, output, "--tree", frozen, copy],
        cwd=root, env={"HOME": str(root), "TMPDIR": str(root), "PATH": ""},
        stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    require(result.returncode == 2, "Expected rollback to block on unreviewed changes")
    plan = json.loads(output.read_bytes())
    require(output.stat().st_mode & 0o777 == 0o600 and plan["status"] == "blocked"
            and plan["unreviewed"] == len(plan["changes"]) > 0
            and json.loads(result.stdout) == {"status": "blocked", "unreviewed": plan["unreviewed"]}
            and plan["anchors"]["baseline"]["archiveSha256"] == content_digest(baseline)
            and plan["anchors"]["postCutover"]["archiveSha256"] == content_digest(after)
            and plan["outstanding"] == ["priorRestore", "revocations", "externalEffects"]
            and any(change["table"] == "mutations" and change["operation"] == "added"
                    for change in plan["changes"]), "Rollback missed an acknowledged update")
    return {"planSha256": plan["plan"], "unreviewed": plan["unreviewed"],
            "before": plan["anchors"]["baseline"]["revision"],
            "after": plan["anchors"]["postCutover"]["revision"]}


def check_backup_report(previous, verified):
    # Earlier native previews did not enumerate the omitted access fields.
    # Only this exact disclosure may be added to a report during an update.
    exclusions = ["sessions", "invites", "users.password", "users.recovery",
                  "server environment and provider tokens", "agent_tokens"]
    require(verified.get("excluded") == exclusions and
            verified == {"excluded": exclusions, **previous},
            "Earlier backup metadata changed")


def exercise(root, previous, candidate):
    clean_id = clean_install(root, candidate)
    workspace, backup = root / "workspace", root / "before.vk"
    workflow = str(uuid.uuid4())
    with server(previous, root, workspace) as vk:
        vk("api", "setup", "--stdin", payload=ACCOUNT)
        state = vk("api", "state")
        require(state["workspace"] != clean_id, "Clean installation reused the update workspace")
        edition = {"name": "Upgrade check", "edition": 1, "trigger": "manual", "steps": [
            {"kind": "approval", "label": "Owner", "next": 1},
            {"kind": "result", "label": "Confirmed", "field": "title"},
        ]}
        vk("api", "save", "--stdin", payload={
            "name": ACCOUNT["name"], "mutation": str(uuid.uuid4()),
            "revision": state["revision"], "version": state["version"],
            "data": {**state["prefs"], "projects": ["Upgrade"], "types": ["Work"],
                     "templates": [], "messages": [], "tasks": [],
                     "workflows": [{"id": workflow, "archived": False, "editions": [edition]}]},
        })
        original = vk("api", "state")
        vk("run", payload={"action": "schedule", "workspace": str(uuid.uuid4())}, failure=True)
        packet = {"action": "schedule", "id": str(uuid.uuid4()), "workflow": workflow,
                  "edition": 1, "due": int(time.time() * 1000) + 600000, "project": 0,
                  "approver": state["accounts"][state["slot"]]["id"],
                  "event": {"title": "Review", "units": 0, "ready": True}}
        scheduled = vk("run", payload=packet)
        require(scheduled["status"] == "scheduled", "Workflow was not scheduled")
        info = vk("backup", backup)
        vk("logout", raw=True)
    frozen, copy = root / "frozen", root / "independent"
    shutil.copytree(workspace, frozen)
    shutil.copytree(frozen, copy)
    after = root / "after.vk"
    with server(candidate, root, workspace) as vk:
        vk("login", ACCOUNT["username"], payload=ACCOUNT["password"], raw=True)
        require(vk("diagnostics")["session"] == "valid-file", "Private session unavailable")
        current = vk("api", "state")
        for field in ("shared", "workspace", "prefs"):
            require(original[field] == current[field], f"Update changed {field}")
        require(vk("run", payload=packet) == scheduled, "Update lost the original scheduling receipt")
        check_backup_report(info, vk("verify", backup))
        report = root / "migration.json"
        vk("migrate", "server", backup, report, raw=True)
        require(report.stat().st_mode & 0o777 == 0o600 and json.loads(report.read_bytes()),
                "Missing or non-private migration report")
        vk("migrate", "server", backup, report, failure=True)
        data = {**current["shared"], **current["prefs"], "projects": ["After upgrade"]}
        changed = vk("api", "save", "--stdin", payload={
            "name": ACCOUNT["name"], "mutation": str(uuid.uuid4()), "revision": current["revision"],
            "version": current["version"], "data": data,
        })
        require(changed["revision"] == original["revision"] + 1
                and vk("backup", after)["revision"] == changed["revision"],
                "Missing post-update write or backup")
        require(vk("restore", backup, root / "forward")["locked"] == 1, "Restored account unlocked")
        vk("logout", raw=True)
    recovery = rollback_plan(root, candidate, backup, after, frozen, copy)
    require((recovery["before"], recovery["after"]) == (original["revision"], changed["revision"]),
            "Rollback missed a revision")
    # An upgraded workspace never goes back to the earlier version. Roll back
    # with that version and the archive it saved.
    restored = root / "restored"
    result = subprocess.run([previous[0], "restore", backup, restored], cwd=root,
                            env={"HOME": str(root), "TMPDIR": str(root), "PATH": ""},
                            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    require(result.returncode == 0 and json.loads(result.stdout)["locked"] == 1,
            "The earlier version could not restore its own backup")
    with server(previous, root, restored) as vk:
        vk("login", ACCOUNT["username"], payload=ACCOUNT["password"], failure=True)
        require(vk("diagnostics")["session"] == "invalid-file", "Rollback restored an active session")
    return recovery


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=TARGETS)
    for name in ("--candidate", "--previous"):
        parser.add_argument(name, nargs=3, metavar=("ARCHIVE", "REVISION", "SHA256"), required=name == "--candidate")
    args = parser.parse_args()
    system = "macos" if platform.system() == "Darwin" else platform.system().lower()
    check_environment(args.target, {"platform": system, "architecture": platform.machine()})
    with tempfile.TemporaryDirectory(prefix="vk-host-") as directory:
        root = Path(directory)
        candidate = install(args.candidate, args.target, root / "candidate")
        previous = install(args.previous, args.target, root / "previous") if args.previous else candidate
        if args.previous:
            require(candidate[1]["binarySha256"] != previous[1]["binarySha256"] and
                    candidate[1]["sourceRevision"] != previous[1]["sourceRevision"],
                    "Update requires distinct revisions and binaries")
        recovery = exercise(root, previous, candidate)
        print(json.dumps({"target": args.target, "platform": system, "host": platform.platform(), "machine": platform.machine(),
                          "previous": previous[1] if args.previous else None, "candidate": candidate[1],
                          "mode": "update" if args.previous else "restart", "emptyPath": True,
                          "cleanInstall": True, "workerExecuted": True, "rollback": recovery,
                          "scheduledOnce": True, "rollbackLocked": True}, indent=2))


if __name__ == "__main__":
    main()
