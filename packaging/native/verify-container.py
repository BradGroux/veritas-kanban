#!/usr/bin/env python3
"""Rehearse install, restart and restore with disposable local Docker resources."""

import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
from uuid import uuid4

HERE = Path(__file__).resolve().parent
VK = "/usr/local/bin/vk"
OWNER = {
    "username": "packagetest",
    "name": "Package Test",
    "password": "Disposal-only-veritas-fixture-5821",
}


def run(args, env, *, check=True, stdin=None):
    return subprocess.run(
        args, env=env, input=stdin, check=check, capture_output=True, text=True, timeout=60
    )


def request(port, path, *, payload=None, headers=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        method = "POST" if payload is not None else "GET"
        body = json.dumps(payload) if payload is not None else None
        base = {"Origin": f"http://127.0.0.1:{port}", "Content-Type": "application/json"}
        conn.request(method, path, body, {**base, **(headers or {})})
        result = conn.getresponse()
        return (
            result.status,
            {name.lower(): value for name, value in result.getheaders()},
            result.read(4 * 1024 * 1024 + 1),
        )
    finally:
        conn.close()


def health(port):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        try:
            status, _, data = request(port, "/health")
            if status == 200 and json.loads(data) == {"status": "ok", "version": "7.0.0"}:
                return
        except OSError:
            pass
        time.sleep(0.2)
    raise AssertionError("Preview did not become healthy.")


def verify(args):
    if not __debug__:
        raise SystemExit("Container checks require assertions. Disable Python optimization.")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    details = run(["docker", "context", "inspect", args.context], os.environ).stdout
    endpoint = json.loads(details)[0]["Endpoints"]["docker"]["Host"]
    if not endpoint.startswith("unix://"):
        raise SystemExit("Choose a disposable Docker context on the local computer.")
    docker = ["docker", "--context", args.context]
    project = f"veritas-native-check-{secrets.token_hex(5)}"
    compose = [*docker, "compose"] if not args.compose else [
        args.compose, "--context", args.context
    ]
    compose.extend(("-f", str(HERE / "compose.yaml"), "-p", project))
    env = dict(os.environ, VERITAS_NATIVE_IMAGE=args.image, VERITAS_PORT=str(port))
    run([*docker, "image", "inspect", args.image], env)

    def command(*values, check=True, stdin=None):
        return run([*compose, *values], env, check=check, stdin=stdin)

    def state(headers):
        status, _, data = request(port, "/api/state", headers=headers)
        assert status == 200
        return json.loads(data)

    def session_headers(response):
        return {"Cookie": response["set-cookie"].split(";", 1)[0], "X-Veritas-User": actor}

    try:
        command("up", "-d")
        health(port)
        service = command("ps", "-q", "veritas").stdout.strip()
        inspected = json.loads(run([*docker, "inspect", service], env).stdout)[0]
        assert inspected["Config"]["User"] == "10001:10001"
        assert inspected["HostConfig"]["ReadonlyRootfs"]
        with tempfile.TemporaryDirectory(prefix="veritas-fixture-binary-") as scratch:
            installed = Path(scratch) / "vk"
            run([*docker, "cp", f"{service}:{VK}", str(installed)], env)
            with installed.open("rb") as stream:
                binary_hash = hashlib.file_digest(stream, "sha256").hexdigest()
        assert inspected["Config"]["Labels"]["io.veritas.vk.sha256"] == binary_hash
        assert inspected["HostConfig"]["PortBindings"] == {
            f"{port}/tcp": [{"HostIp": "127.0.0.1", "HostPort": str(port)}]
        }
        command("exec", "-T", "veritas", VK, "health")
        worker = command("exec", "-T", "veritas", VK, "worker", "stdio",
                         stdin='{"command":"discover"}')
        assert json.loads(worker.stdout)["actions"] == ["checklist.open"]
        for program in ["/bin/sh", "node", "python3"]:
            result = command("exec", "-T", "veritas", program, "--version", check=False)
            assert result.returncode != 0, f"Runtime unexpectedly contains {program}."
        assert request(port, "/")[0] == 200
        status, _, wasm = request(port, "/personal-core.wasm")
        assert status == 200 and wasm.startswith(b"\x00asm")
        assert hashlib.sha256(wasm).hexdigest() == args.wasm_sha256

        for path in ["/health", "/", "/api/state", "/live/not-a-workspace"]:
            for header in [
                {"Host": "outside.example"},
                {"Origin": "https://outside.example"},
                {"Forwarded": "proto=https"},
                {"X-Forwarded-Host": f"localhost:{port}"},
                {"Tailscale-User-Login": "synthetic@example.org"},
            ]:
                assert request(port, path, headers=header)[0] == 403
        assert request(port, "/health", headers={
            "Host": f"localhost:{port}", "Origin": f"http://localhost:{port}"
        })[0] == 200
        assert state({})["setup"] is True
        status, response, data = request(port, "/api/setup", payload=OWNER)
        assert status == 200
        actor = json.loads(data)["actor"]
        headers = session_headers(response)
        starting = state(headers)
        task = {
            "id": 1, "p": 0, "title": "Keep this fixture through restart and restore",
            "desc": "", "owner": -1, "reviewer": -1, "s": 0, "type": 0,
            "minutes": 0, "date": "", "bin": "", "priority": 2, "checks": [], "events": [],
        }
        save = {
            "workspace": starting["workspace"],
            "revision": starting["revision"], "version": starting["version"],
            "name": OWNER["name"], "mutation": str(uuid4()),
            "data": {
                **starting["prefs"], "projects": ["Release"], "types": ["Work"],
                "tasks": [task], "messages": [], "templates": [],
            },
        }
        assert request(port, "/api/save", payload=save, headers=headers)[0] == 200
        assert state(headers)["shared"]["tasks"][0]["title"] == task["title"]
        command("exec", "-T", "veritas", VK, "operator", "backup", "/data/archive.vk")
        command("exec", "-T", "veritas", VK, "operator", "verify", "/data/archive.vk")
        command("exec", "-T", "veritas", VK, "operator", "restore", "/data/archive.vk", "/data/restored")
        reset = command("exec", "-T", "-e", "VERITAS_DATA=/data/restored", "veritas",
                        VK, "operator", "reset", OWNER["username"])
        path = json.loads(reset.stdout)["keyFile"]
        with tempfile.TemporaryDirectory(prefix="veritas-fixture-key-") as scratch:
            key_file = Path(scratch) / "key"
            run([*docker, "cp", f"{service}:{path}", str(key_file)], env)
            code = key_file.read_text().strip()

        command("stop")
        inspected = json.loads(run([*docker, "inspect", service], env).stdout)[0]
        assert inspected["State"]["ExitCode"] == 0
        if args.update_image:
            run([*docker, "image", "inspect", args.update_image], env)
            env["VERITAS_NATIVE_IMAGE"] = args.update_image
        command("up", "-d", "--force-recreate")
        health(port)
        status, response, data = request(port, "/api/login", payload=OWNER)
        assert status == 200 and json.loads(data)["actor"] == actor
        assert state(session_headers(response))["shared"]["tasks"][0]["title"] == task["title"]
        current = command("ps", "-q", "veritas").stdout.strip()
        if args.update_image:
            inspected_image = json.loads(run([*docker, "image", "inspect", args.update_image], env).stdout)[0]
            actual = json.loads(run([*docker, "inspect", current], env).stdout)[0]
            assert actual["Image"] == inspected_image["Id"]
        command("stop")
        restored = f"{project}-restore"
        try:
            run([*docker, "run", "--pull=never", "-d", "--name", restored, "--init", "--read-only",
                 "--cap-drop=ALL", "--security-opt=no-new-privileges",
                 "--tmpfs=/tmp:rw,noexec,nosuid,nodev,mode=1777",
                 "-v", f"{project}_workspace:/data", "-e", f"PORT={port}",
                 "-p", f"127.0.0.1:{port}:{port}", env["VERITAS_NATIVE_IMAGE"],
                 "serve", "--task-preview", "--container", "--data", "/data/restored"], env)
            health(port)
            assert request(port, "/api/login", payload=OWNER)[0] == 403
            recovered = {**OWNER, "password": "Rehearsed-new-local-password-5729", "code": code}
            status, response, data = request(port, "/api/recover", payload=recovered)
            assert status == 200 and json.loads(data)["actor"] == actor
            assert state(session_headers(response))["shared"]["tasks"][0]["title"] == task["title"]
            run([*docker, "stop", "--time", "6", restored], env)
            state = json.loads(run([*docker, "inspect", restored], env).stdout)[0]["State"]
            assert state["ExitCode"] == 0
        finally:
            if run([*docker, "container", "inspect", restored], env, check=False).returncode == 0:
                run([*docker, "stop", "--time", "6", restored], env)
                run([*docker, "container", "rm", restored], env)
    finally:
        command("down", "--timeout", "6", "--volumes", "--remove-orphans")

    print("PASS Node-free preview, authority, nonroot runtime, persistence, shutdown and restore")
    if args.update_image:
        print("PASS replacement image mounted the same workspace")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("context", help="Explicit disposable local Docker context")
    parser.add_argument("image", help="Locally built candidate image")
    parser.add_argument("wasm_sha256", help="Personal module hash from manifest.json")
    parser.add_argument("--update-image", help="A second local image for the update rehearsal")
    parser.add_argument("--compose", help="Optional standalone Docker Compose command")
    args = parser.parse_args()
    if args.context in ("default", "colima", "desktop-linux"):
        parser.error("Choose a separate disposable Docker context.")
    verify(args)


if __name__ == "__main__":
    main()
