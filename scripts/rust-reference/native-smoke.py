#!/usr/bin/env python3
"""Exercise a compiled native vk on macOS or Linux in a disposable environment."""

import argparse
import errno
import http.client
import json
import os
from pathlib import Path
import re
import selectors
import signal
import socket
import subprocess
import tempfile
import time


STARTUP_TIMEOUT = 10
SHUTDOWN_TIMEOUT = 5
LISTENING = re.compile(rb"VERITAS listening at http://127\.0\.0\.1:([1-9][0-9]{0,4})\n")


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def startup_port(stream):
    deadline = time.monotonic() + STARTUP_TIMEOUT
    output = bytearray()
    with selectors.DefaultSelector() as selector:
        selector.register(stream, selectors.EVENT_READ)
        while b"\n" not in output:
            remaining = deadline - time.monotonic()
            require(remaining > 0 and selector.select(remaining),
                    "serve did not report readiness in time")
            chunk = os.read(stream.fileno(), 256)
            require(chunk, "serve exited without a readiness announcement")
            output.extend(chunk)
            require(len(output) <= 1024, "serve readiness announcement is too long")
    announcement = bytes(output).split(b"\n", 1)[0] + b"\n"
    match = LISTENING.fullmatch(announcement)
    require(match, "serve did not announce a loopback address")
    port = int(match[1])
    require(port <= 65535, "serve announced a port outside the valid range")
    return port


def check_health(port):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        connection.request("GET", "/health")
        response = connection.getresponse()
        require(response.status == 200, "GET /health did not return 200")
        body = response.read(4097)
        require(len(body) <= 4096, "GET /health response exceeded the fixture limit")
        require(json.loads(body) == {"status": "ok", "version": "7.0.0"},
                "GET /health returned an unexpected status or version")
    finally:
        connection.close()


def request(port, method, path, body=None):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    headers = {"Origin": f"http://127.0.0.1:{port}", "Content-Type": "application/json"}
    try:
        connection.request(method, path, json.dumps(body) if body else None, headers)
        response = connection.getresponse()
        return response.status, response.read(2 * 1024 * 1024)
    finally:
        connection.close()


def check_product(port):
    """Plain `vk serve` must deliver the app, first-owner setup and API."""
    for path in ("/", "/personal/"):
        status, body = request(port, "GET", path)
        require(status == 200 and b"<html" in body.lower(), f"GET {path} did not return the app")
    status, body = request(port, "GET", "/api/state")
    state = json.loads(body)
    require(status == 200 and state.get("login") is True and state.get("setup") is True,
            "GET /api/state did not offer first-owner setup")
    owner = {"username": "smoke-owner", "name": "Smoke Owner",
             "password": "Fictional native smoke phrase 41"}
    status, _ = request(port, "POST", "/api/setup", owner)
    require(200 <= status < 300, "first-owner setup did not succeed")
    status, _ = request(port, "POST", "/api/setup", owner)
    require(400 <= status < 500, "a second owner setup was accepted")
    status, body = request(port, "GET", "/api/state")
    state = json.loads(body)
    require(status == 200 and state.get("login") is True and not state.get("setup")
            and "accounts" not in state, "signed-out state still offered setup or exposed accounts")


def group_exists(group):
    # Starting a fresh session keeps the service and any inherited children in
    # a process group that cannot include the test runner or the user's shell.
    try:
        os.killpg(group, 0)
    except ProcessLookupError:
        return False
    return True


def cleanup_process(process):
    if group_exists(process.pid):
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    process.wait(timeout=SHUTDOWN_TIMEOUT)


def check_listener_closed(port):
    try:
        connection = socket.create_connection(("127.0.0.1", port), timeout=1)
    except OSError as error:
        require(error.errno == errno.ECONNREFUSED,
                "the previous loopback port did not refuse the connection")
    else:
        connection.close()
        raise AssertionError("serve left a listener on the previous loopback port")


def serve(binary, cwd, env, stop_signal, *, precedence=False):
    data = cwd / "selected-data"
    ignored = cwd / "ignored-env-data"
    if precedence:
        env = {**env, "PORT": "invalid-overridden-port", "VERITAS_DATA": str(ignored)}
    with subprocess.Popen(
        [binary, "serve", "--data", data, "--port", "0"], cwd=cwd, env=env,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        start_new_session=True,
    ) as process:
        try:
            port = startup_port(process.stdout)
            check_health(port)
            check_product(port)
            require(data.is_dir(), "serve did not initialize the --data directory")
            require(not ignored.exists(), "serve used VERITAS_DATA despite the --data flag")
            start = time.monotonic()
            process.send_signal(stop_signal)
            process.communicate(timeout=SHUTDOWN_TIMEOUT)
            require(time.monotonic() - start <= SHUTDOWN_TIMEOUT,
                    f"{stop_signal.name} took longer than five seconds")
            require(process.returncode == 0, f"{stop_signal.name} did not exit cleanly")
            require(not group_exists(process.pid), f"{stop_signal.name} left a process in the vk group")
            check_listener_closed(port)
        finally:
            cleanup_process(process)
    print(f"PASS serve, app, first owner, API and {stop_signal.name} on a disposable loopback port")


def run(binary, args, cwd, env):
    command = [binary, *args]
    with subprocess.Popen(
        command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True,
    ) as process:
        try:
            output, error = process.communicate(timeout=STARTUP_TIMEOUT)
            require(not group_exists(process.pid), "vk left an unexpected child process")
            return subprocess.CompletedProcess(command, process.returncode, output, error)
        finally:
            cleanup_process(process)


def rejected(binary, cwd, env, label, args, extra, sensitive=()):
    data = cwd / "unopened-data"
    existing = cwd / "existing-data"
    existing.mkdir()
    marker = existing / "keep.txt"
    marker.write_bytes(b"disposable workspace marker\n")
    before = existing.stat().st_mtime_ns
    for location in (data, existing):
        result = run(binary, ["serve", "--data", location, *args], cwd, {**env, **extra})
        require(result.returncode > 0, f"{label} did not return a configuration error")
        require(b"VERITAS listening" not in result.stdout, f"{label} started a listener")
        require(result.stderr.strip(), f"{label} did not report an error")
        for value in sensitive:
            require(value not in result.stdout and value not in result.stderr,
                    f"{label} echoed the supplied fixture secret")
    require(not data.exists(), f"{label} created a data directory")
    require(list(existing.iterdir()) == [marker]
            and marker.read_bytes() == b"disposable workspace marker\n"
            and existing.stat().st_mtime_ns == before, f"{label} changed existing data")
    print(f"PASS {label} rejected before data initialization")


def smoke(binary, root):
    home = root / "home"
    home.mkdir()
    env = {"HOME": str(home), "PATH": "", "LC_ALL": "C", "PORT": "0"}
    version = run(binary, ["--version"], root, env)
    require(version.returncode == 0 and version.stdout == b"vk 7.0.0\n" and not version.stderr,
            "vk --version did not print vk 7.0.0")
    print("PASS vk --version with an empty PATH")

    for stop_signal in (signal.SIGTERM, signal.SIGINT):
        cwd = root / stop_signal.name
        cwd.mkdir()
        serve(binary, cwd, env, stop_signal, precedence=(stop_signal == signal.SIGTERM))

    secret = "vk-native-smoke-fictional-key-7041"
    cases = (
        ("invalid --port", ["--port", "65536"], {}, ()),
        ("invalid PORT", [], {"PORT": "-1"}, ()),
        ("unknown argument", ["--unknown-argument"], {}, ()),
        ("invalid VERITAS_SAVE_MIB", [], {"VERITAS_SAVE_MIB": "65"}, ()),
        ("legacy VERITAS_ADMIN_KEY", [], {"VERITAS_ADMIN_KEY": secret}, (secret.encode(),)),
    )
    for index, (label, args, extra, sensitive) in enumerate(cases):
        cwd = root / f"rejected-{index}"
        cwd.mkdir()
        rejected(binary, cwd, env, label, args, extra, sensitive)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path, help="absolute path to the compiled vk binary")
    binary = parser.parse_args().binary
    if not binary.is_absolute() or not binary.is_file() or not os.access(binary, os.X_OK):
        parser.error("supply the absolute path to an executable vk binary")
    with tempfile.TemporaryDirectory(prefix="veritas-native-smoke-") as temporary:
        smoke(binary, Path(temporary))


if __name__ == "__main__":
    main()
