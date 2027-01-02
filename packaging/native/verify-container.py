#!/usr/bin/env python3
"""Rehearse install, restart and restore with disposable local Docker resources."""

import argparse
from datetime import datetime, timezone
import hashlib
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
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
                return json.loads(data)
        except OSError:
            pass
        time.sleep(0.2)
    raise AssertionError("The container did not become healthy.")


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def evidence_recorder(args):
    """Bind an explicitly staged, independently obtained image and native archive."""
    sys.path.insert(0, str(HERE.parents[1] / "scripts/rust-release"))
    from native_artifact import check_environment, inspect_archive
    from oci import checked_document, check_container_observation, fingerprint, image_config, unique_fields

    root = args.evidence_root.resolve(strict=True)
    layout = args.oci_layout.resolve(strict=True).relative_to(root).as_posix()
    output = args.receipt.resolve()
    output.relative_to(root)
    if output.exists() or not output.parent.is_dir():
        raise ValueError("Choose a new receipt path in the evidence directory.")
    environment = checked_document(args.environment)
    archive = inspect_archive(args.native_archive, args.target, args.revision, unique_fields)
    check_environment(args.target, environment)
    config_id, _, chain = image_config(root / layout, args.image_digest, archive)
    if args.wasm_sha256 != archive["personalWasmSha256"]:
        raise ValueError("The requested WebAssembly hash differs from the native archive.")
    observation = {
        "artifactSha256": sha256(args.native_archive),
        "environmentSha256": fingerprint(environment),
    }

    def save(runtime):
        observation["checkedAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        record = {
            "schema": "veritas-native-oci/v1", "revision": args.revision, "target": args.target,
            "checkedAt": observation["checkedAt"], "artifactSha256": observation["artifactSha256"],
            "environmentSha256": observation["environmentSha256"], "ociLayout": layout,
            "imageDigest": args.image_digest, "runtime": runtime,
        }
        stage = tempfile.NamedTemporaryFile(dir=output.parent, prefix=".oci-check-", delete=False)
        temporary = Path(stage.name)
        try:
            with stage:
                stage.write(json.dumps(record, indent=2).encode() + b"\n")
            observation["container"] = {"file": temporary.relative_to(root).as_posix(),
                                        "sha256": sha256(temporary)}
            check_container_observation(observation, environment, archive, root)
            os.link(temporary, output)
            observation["container"]["file"] = output.relative_to(root).as_posix()
        finally:
            temporary.unlink()
        print(json.dumps(observation))

    return (config_id, *chain), save


def compose_command(args, docker):
    command = [args.compose, "--context", args.context] if args.compose else [*docker, "compose"]
    return [*command, "-f", str(HERE / "compose.yaml")]


def verify(args):
    if not __debug__:
        raise SystemExit("Container checks require assertions. Disable Python optimization.")
    record = evidence_recorder(args) if args.receipt else None
    runtime = {"missingPrograms": [], "authorityDenials": 0, "shutdownExitCodes": []}

    def task_digest(task):
        return hashlib.sha256(json.dumps(task, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    details = run(["docker", "context", "inspect", args.context], os.environ).stdout
    endpoint = json.loads(details)[0]["Endpoints"]["docker"]["Host"]
    if not endpoint.startswith("unix://"):
        raise SystemExit("Choose a disposable Docker context on the local computer.")
    docker = ["docker", "--context", args.context]
    project = f"veritas-native-check-{secrets.token_hex(5)}"
    compose = [*compose_command(args, docker), "-p", project]
    env = dict(os.environ, VERITAS_NATIVE_IMAGE=args.image, VERITAS_PORT=str(port))
    images = json.loads(run([*docker, "image", "inspect", args.image], env).stdout)
    if record:
        assert images[0]["Id"] in record[0], "Choose the local tag for the staged OCI image."
        runtime["daemonPlatform"] = run(
            [*docker, "version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"], env,
        ).stdout.strip()

    def observe_image(key, container):
        runtime[key] = container["Image"]
        if record:
            assert container["Image"] == images[0]["Id"], "Container image changed."
            descriptor = container.get("ImageManifestDescriptor")
            if descriptor or container["Image"] != record[0][0]:
                assert descriptor and descriptor["digest"] == args.image_digest, "Unexpected platform."
                runtime.setdefault("platformManifests", []).append(descriptor["digest"])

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
        runtime["health"] = health(port)
        service = command("ps", "-q", "veritas").stdout.strip()
        inspected = json.loads(run([*docker, "inspect", service], env).stdout)[0]
        observe_image("imageId", inspected)
        runtime["user"] = inspected["Config"]["User"]
        runtime["readOnlyRootfs"] = inspected["HostConfig"]["ReadonlyRootfs"]
        volume, = [mount["Name"] for mount in inspected["Mounts"]
                   if mount["Type"] == "volume" and mount["Destination"] == "/data"]
        assert volume == f"{project}_workspace"
        assert inspected["Config"]["User"] == "10001:10001"
        assert inspected["HostConfig"]["ReadonlyRootfs"]
        with tempfile.TemporaryDirectory(prefix="veritas-fixture-binary-") as scratch:
            installed = Path(scratch) / "vk"
            run([*docker, "cp", f"{service}:{VK}", str(installed)], env)
            binary_hash = sha256(installed)
        runtime["binarySha256"] = binary_hash
        assert inspected["Config"]["Labels"]["io.veritas.vk.sha256"] == binary_hash
        assert inspected["HostConfig"]["PortBindings"] == {
            f"{port}/tcp": [{"HostIp": "127.0.0.1", "HostPort": str(port)}]
        }
        runtime["publishedHost"] = inspected["HostConfig"]["PortBindings"][f"{port}/tcp"][0]["HostIp"]
        runtime["healthCommandExit"] = command("exec", "-T", "veritas", VK, "health").returncode
        worker = command("exec", "-T", "veritas", VK, "worker", "stdio",
                         stdin='{"command":"discover"}')
        runtime["workerActions"] = json.loads(worker.stdout)["actions"]
        assert runtime["workerActions"] == ["checklist.open"]
        for program in ["/bin/sh", "node", "python3"]:
            result = command("exec", "-T", "veritas", program, "--version", check=False)
            assert result.returncode != 0, f"Runtime unexpectedly contains {program}."
            if record:
                # Compose may relay the runtime's exec error on either stream.
                diagnostic = (result.stdout + "\n" + result.stderr).lower()
                assert result.returncode == 127 and f'exec: "{program}"' in diagnostic and any(
                    text in diagnostic for text in ("executable file not found", "no such file or directory")
                ), (
                    f"Could not prove {program} was absent."
                )
            runtime["missingPrograms"].append(program)
        assert request(port, "/")[0] == 200
        status, _, wasm = request(port, "/personal-core.wasm")
        assert status == 200 and wasm.startswith(b"\x00asm")
        runtime["wasmSha256"] = hashlib.sha256(wasm).hexdigest()
        assert runtime["wasmSha256"] == args.wasm_sha256

        for path in ["/health", "/", "/api/state", "/live/not-a-workspace"]:
            for header in [
                {"Host": "outside.example"},
                {"Origin": "https://outside.example"},
                {"Forwarded": "proto=https"},
                {"X-Forwarded-Host": f"localhost:{port}"},
                {"Tailscale-User-Login": "synthetic@example.org"},
            ]:
                assert request(port, path, headers=header)[0] == 403
                runtime["authorityDenials"] += 1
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
        saved = state(headers)["shared"]["tasks"][0]
        assert saved["title"] == task["title"]
        runtime["savedTaskSha256"] = task_digest(saved)
        for action, field, extra in [
            ("backup", "backupSha256", ()),
            ("verify", "backupVerifySha256", ()),
            ("restore", "restoreArchiveSha256", ("/data/restored",)),
        ]:
            result = command("exec", "-T", "veritas", VK, "operator", action, "/data/archive.vk", *extra)
            runtime[field] = json.loads(result.stdout)["sha256"]
        assert runtime["restoreArchiveSha256"] == runtime["backupVerifySha256"] == runtime["backupSha256"]
        reset = command("exec", "-T", "-e", "VERITAS_DATA=/data/restored", "veritas",
                        VK, "operator", "reset", OWNER["username"])
        path = json.loads(reset.stdout)["keyFile"]
        with tempfile.TemporaryDirectory(prefix="veritas-fixture-key-") as scratch:
            key_file = Path(scratch) / "key"
            run([*docker, "cp", f"{service}:{path}", str(key_file)], env)
            code = key_file.read_text().strip()

        command("stop")
        inspected = json.loads(run([*docker, "inspect", service], env).stdout)[0]
        runtime["shutdownExitCodes"].append(inspected["State"]["ExitCode"])
        assert inspected["State"]["ExitCode"] == 0
        if args.update_image:
            run([*docker, "image", "inspect", args.update_image], env)
            env["VERITAS_NATIVE_IMAGE"] = args.update_image
        command("up", "-d", "--force-recreate")
        health(port)
        status, response, data = request(port, "/api/login", payload=OWNER)
        assert status == 200 and json.loads(data)["actor"] == actor
        reopened = state(session_headers(response))["shared"]["tasks"][0]
        assert reopened["title"] == task["title"]
        runtime["reopenedTaskSha256"] = task_digest(reopened)
        current = command("ps", "-q", "veritas").stdout.strip()
        actual = json.loads(run([*docker, "inspect", current], env).stdout)[0]
        observe_image("restartedImageId", actual)
        if args.update_image:
            inspected_image = json.loads(run([*docker, "image", "inspect", args.update_image], env).stdout)[0]
            assert actual["Image"] == inspected_image["Id"]
        command("stop")
        after_restart = json.loads(run([*docker, "inspect", current], env).stdout)[0]
        runtime["shutdownExitCodes"].append(after_restart["State"]["ExitCode"])
        restored = f"{project}-restore"
        try:
            run([*docker, "run", "--pull=never", "-d", "--name", restored, "--init", "--read-only",
                 "--cap-drop=ALL", "--security-opt=no-new-privileges",
                 "--tmpfs=/tmp:rw,noexec,nosuid,nodev,mode=1777",
                 "-v", f"{project}_workspace:/data", "-e", f"PORT={port}",
                 "-p", f"127.0.0.1:{port}:{port}", env["VERITAS_NATIVE_IMAGE"],
                 "serve", "--container", "--data", "/data/restored"], env)
            health(port)
            runtime["restoredOldLoginStatus"] = request(port, "/api/login", payload=OWNER)[0]
            assert runtime["restoredOldLoginStatus"] == 403
            recovered = {**OWNER, "password": "Rehearsed-new-local-password-5729", "code": code}
            status, response, data = request(port, "/api/recover", payload=recovered)
            assert status == 200 and json.loads(data)["actor"] == actor
            recovered_task = state(session_headers(response))["shared"]["tasks"][0]
            assert recovered_task["title"] == task["title"]
            runtime["restoredTaskSha256"] = task_digest(recovered_task)
            run([*docker, "stop", "--time", "6", restored], env)
            result = json.loads(run([*docker, "inspect", restored], env).stdout)[0]
            observe_image("restoredImageId", result)
            runtime["shutdownExitCodes"].append(result["State"]["ExitCode"])
            assert result["State"]["ExitCode"] == 0
        finally:
            if run([*docker, "container", "inspect", restored], env, check=False).returncode == 0:
                run([*docker, "stop", "--time", "6", restored], env)
                run([*docker, "container", "rm", restored], env)
    finally:
        command("down", "--timeout", "6", "--volumes", "--remove-orphans")

    if record:
        volumes = run([*docker, "volume", "ls", "--filter", f"label=com.docker.compose.project={project}", "--quiet"], env)
        runtime["disposableVolumeRemoved"] = not volumes.stdout.strip()
        record[1](runtime)

    print("PASS Node-free server, authority, nonroot runtime, persistence, shutdown and restore")
    team(args, docker, project, port, env)
    if args.update_image:
        print("PASS replacement image mounted the same workspace")


def team(args, docker, project, port, env):
    # A separate project and volume. The single-owner evidence above is already saved.
    sys.path.insert(0, str(HERE))
    from verify_team import verify_team
    verify_team(docker, compose_command(args, docker), args.image, project, port, run, env, health, args.update_image)


def team_only(args):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    team(args, ["docker", "--context", args.context], f"veritas-native-check-{secrets.token_hex(5)}",
         port, dict(os.environ))


REFERENCE = "12a54909d7841ff91eff2b616afe9abde95e8446"


def reference_fallback(args):
    """Keep the pre-cutover volume offline for the whole native trial."""
    docker = ["docker", "--context", args.context]

    def local(*parts, stdin=None):
        return run([*docker, *parts], os.environ, stdin=stdin).stdout.strip()

    endpoint = json.loads(local("context", "inspect", args.context))[0]["Endpoints"]["docker"]["Host"]
    if not endpoint.startswith("unix://"):
        raise SystemExit("Use a disposable local Docker context.")
    reference, = json.loads(local("image", "inspect", args.reference_image))
    if (reference["Config"].get("Labels") or {}).get("org.opencontainers.image.revision") != REFERENCE:
        raise SystemExit("Use the frozen reference image with its full revision label.")
    image = reference["Id"]
    assert reference["Config"]["User"] == "node" and reference["Config"]["Cmd"] == ["node", "server.js", "--container"]
    container = local("create", "--pull=never", "--network=none", "--read-only", "--init",
                      "--cap-drop=ALL", "--security-opt=no-new-privileges:true", "--tmpfs=/tmp",
                      "--mount=type=volume,destination=/data", "-e", "VERITAS_LINK_SESSION=/data/session",
                      image)

    def start():
        local("start", container)
        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            info, = json.loads(local("inspect", container))
            assert info["Image"] == image and info["State"]["Running"]
            if info["State"]["Health"]["Status"] == "healthy":
                mount, = [m for m in info["Mounts"] if m["Destination"] == "/data"]
                assert mount["Type"] == "volume"
                return mount["Name"]
            time.sleep(0.5)
        raise AssertionError("Reference service did not become healthy")

    def cli(*parts, payload=None):
        return json.loads(local("exec", "-i", container, "node", "vk.js", *parts,
                                stdin=json.dumps(payload) if payload is not None else ""))

    def write(command, **values):
        version = cli("list")
        payload = {field: version[field] for field in ("workspace", "revision", "version")}
        cli(command, payload={**payload, "mutation": str(uuid4()), **values})

    try:
        volume = start()
        cli("api", "setup", "--stdin", payload=OWNER)
        write("initialize", project="Previous installation")
        title = f"Keep the original task {uuid4()}"
        write("create", project=0, title=title)
        before, task = cli("list"), cli("show", "1")
        assert task["title"] == title
        local("stop", "--time=6", container)
        assert local("inspect", "--format", "{{.State.Status}}", container) == "exited"
        # Recovery matters most when the trial fails. Preserve that failure too.
        try:
            verify(args)
        finally:
            assert start() == volume
            assert cli("list") == before and cli("show", "1") == task, "Reference data changed"
            local("stop", "--time=6", container)
    finally:
        local("rm", "-f", "--volumes", container)
    assert volume not in local("volume", "ls", "--quiet").splitlines()
    print(f"PASS reference rollback {REFERENCE} {image} with original session, workspace, revision and task")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("context", help="Explicit disposable local Docker context")
    parser.add_argument("image", help="Locally built candidate image")
    parser.add_argument("wasm_sha256", help="Personal module hash from manifest.json")
    parser.add_argument("--update-image", help="A second local image for the update rehearsal")
    parser.add_argument("--reference-image", help="Reopen the frozen Node image on its own volume after the trial")
    parser.add_argument("--team-only", action="store_true", help="Run only the shared team rehearsal")
    parser.add_argument("--compose", help="Optional standalone Docker Compose command")
    parser.add_argument("--receipt", type=Path, help="Write a new digest-bound OCI runtime receipt")
    parser.add_argument("--evidence-root", type=Path, help="Local candidate evidence directory")
    parser.add_argument("--oci-layout", type=Path, help="Staged OCI image layout in the evidence directory")
    parser.add_argument("--image-digest", help="Independently recorded OCI image manifest digest")
    parser.add_argument("--native-archive", type=Path, help="Matching native Linux tarball")
    parser.add_argument("--environment", type=Path, help="JSON environment object for the same Linux runner")
    parser.add_argument("--target", choices=("aarch64-unknown-linux-musl", "x86_64-unknown-linux-musl"))
    parser.add_argument("--revision", help="Exact reviewed source revision")
    args = parser.parse_args()
    evidence = (args.evidence_root, args.oci_layout, args.image_digest, args.native_archive,
                args.environment, args.target, args.revision)
    if (args.receipt and not all(evidence)) or (not args.receipt and any(evidence)):
        parser.error("Provide all OCI receipt options together.")
    if args.receipt and args.update_image:
        parser.error("Capture same-image RS19.2 lifecycle independently from the update rehearsal.")
    if args.context in ("default", "colima", "desktop-linux"):
        parser.error("Choose a separate disposable Docker context.")
    if args.reference_image:
        if not __debug__ or args.receipt:
            parser.error("Run fallback separately with assertions enabled and without a candidate receipt.")
        reference_fallback(args)
    elif args.team_only:
        team_only(args)
    else:
        verify(args)


if __name__ == "__main__":
    main()
