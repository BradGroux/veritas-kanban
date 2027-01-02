"""Rehearse a shared team in the container behind a private HTTPS proxy.

Everything is disposable and stays on this computer. A local TLS proxy stands in
for Tailscale Serve. Each client keeps its own cookies, as separate devices do.
"""
import http.client
import http.server
import json
from pathlib import Path
import ssl
import subprocess
import tempfile
import threading
from uuid import uuid4

HOST = "veritas.fixture.ts.net"
OWNER = {"username": "teamowner", "name": "Team Owner", "password": "Disposal-only-team-owner-6402"}
MEMBER = {"username": "teammember", "name": "Team Member", "password": "Disposal-only-team-member-7713"}
HOP = {"connection", "transfer-encoding", "content-length"}


def proxy(port, folder):
    """Serve HTTPS for HOST and forward to the published port like Tailscale Serve."""
    key, cert = folder / "proxy.key", folder / "proxy.pem"
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
         "-days", "1", "-subj", f"/CN={HOST}", "-addext", f"subjectAltName=DNS:{HOST}"],
        check=True, capture_output=True, timeout=30,
    )

    class Forward(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def relay(self):
            size = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(size) if size else None
            upstream = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
            headers = {name: value for name, value in self.headers.items() if name.lower() not in HOP}
            # Tailscale Serve sets these itself and keeps the original Host.
            headers.update({"X-Forwarded-Proto": "https", "X-Forwarded-For": "100.64.0.9",
                            "X-Forwarded-Host": HOST})
            try:
                upstream.request(self.command, self.path, body, headers)
                reply = upstream.getresponse()
                data = reply.read()
                self.send_response(reply.status)
                for name, value in reply.getheaders():
                    if name.lower() not in HOP | {"date"}:
                        self.send_header(name, value)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            finally:
                upstream.close()

        do_GET = do_POST = relay

        def log_message(self, *_):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Forward)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, cert


class Device:
    """One browser. It trusts only the fixture certificate and keeps its own session."""

    def __init__(self, address, cert=None):
        self.address, self.session = address, {}
        self.tls = ssl.create_default_context(cafile=cert) if cert else None
        self.origin = f"https://{HOST}" if cert else f"http://127.0.0.1:{address}"

    def send(self, path, payload=None, expected=200):
        conn = http.client.HTTPConnection("127.0.0.1", self.address, timeout=10)
        conn.connect()
        if self.tls:
            conn.sock = self.tls.wrap_socket(conn.sock, server_hostname=HOST)
        try:
            headers = {"Host": self.origin.split("//")[1], **self.session}
            body = None
            if payload is not None:
                headers.update({"Origin": self.origin, "Content-Type": "application/json"})
                body = json.dumps(payload)
            conn.request("POST" if body else "GET", path, body, headers)
            reply = conn.getresponse()
            data = reply.read()
        finally:
            conn.close()
        assert reply.status == expected, f"{path}: {reply.status} {data[:200]}"
        value = json.loads(data) if data[:1] == b"{" else None
        cookie = reply.getheader("Set-Cookie")
        if cookie and value and value.get("actor"):
            if self.tls:
                assert "secure" in cookie.lower() and "httponly" in cookie.lower()
            self.session = {"Cookie": cookie.split(";", 1)[0], "X-Veritas-User": value["actor"]}
        return value


def live(port, device, workspace, scheme="https"):
    """Open the live feed the way the proxy forwards it. Return the status."""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request("GET", f"/live/{workspace}", headers={
            **device.session, "Host": HOST, "Origin": f"https://{HOST}", "X-Forwarded-Proto": scheme,
            "Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": "c3ludGhldGljLWZpeHR1cg==",
        })
        return conn.getresponse().status
    finally:
        conn.close()


def refused(port, headers):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request("GET", "/api/state", headers=headers)
        return conn.getresponse().status == 403
    finally:
        conn.close()


def verify_team(docker, compose, image, project, port, run, env, health, update=None):
    project += "-team"
    compose = [*compose, "-p", project]
    env = dict(env, VERITAS_NATIVE_IMAGE=image, VERITAS_PORT=str(port), VERITAS_TEAM_HOST="")

    def command(*values, check=True):
        return run([*compose, *values], env, check=check)

    def read_key(path, target):
        """Copy one private key file out. The image has no shell or cat."""
        container = command("ps", "--all", "--quiet", "veritas").stdout.strip()
        run([*docker, "cp", f"{container}:{path}", str(target)], env)
        return target.read_text().strip()

    def operate(*values):
        """Run one operator command while the service is stopped."""
        return json.loads(command("run", "--rm", "-T", "veritas", *values).stdout)

    def refuses(host, reason):
        env["VERITAS_TEAM_HOST"] = host
        result = command("run", "--rm", "-T", "veritas", check=False)
        assert result.returncode != 0 and reason in result.stdout + result.stderr, result.stderr

    server = None
    try:
        # Unsafe or unfinished settings stop before the server listens.
        refuses(f"http://{HOST}", "Team access needs HTTPS")
        refuses(f"{HOST}:443", "without https:// or a port")
        refuses(HOST, "isn't enrolled for that team host")
        env["VERITAS_TEAM_HOST"] = ""
        details = ("/data/workspace", HOST, "Studio", OWNER["username"])
        # The refused start created an ordinary empty workspace, which a team can use.
        plan = operate("plan-team", *details)
        assert plan["status"] == "awaiting confirmation"
        enrolled = operate("enroll-team", *details, plan["workspace"])
        assert enrolled["status"] == "enrolled"
        refuses("other.fixture.ts.net", "isn't enrolled for that team host")

        with tempfile.TemporaryDirectory(prefix="veritas-team-") as scratch:
            folder = Path(scratch)
            # Finish owner recovery on this computer before opening the team address.
            env["VERITAS_TEAM_HOST"] = ""
            command("up", "-d")
            health(port)
            code = read_key(enrolled["keyFile"], folder / "owner.key")
            Device(port).send("/api/recover", {**OWNER, "code": code})
            assert refused(port, {"Host": HOST, "X-Forwarded-Proto": "https"})

            env["VERITAS_TEAM_HOST"] = HOST
            command("up", "-d")
            health(port)
            server, cert = proxy(port, folder)
            address = server.server_address[1]
            owner, member = Device(address, cert), Device(address, cert)
            for headers in [
                {"Host": HOST},
                {"Host": "other.fixture.ts.net", "X-Forwarded-Proto": "https"},
                {"Host": HOST, "X-Forwarded-Proto": "http"},
                {"Host": f"127.0.0.1:{port}", "X-Forwarded-Proto": "https"},
            ]:
                assert refused(port, headers), headers

            owner.send("/api/login", OWNER)
            invitation = owner.send("/api/invite", {
                "label": MEMBER["name"], "username": MEMBER["username"], "role": "member", "verified": True,
            })
            joined = member.send("/api/join", {**MEMBER, "code": invitation["code"]})
            assert joined["actor"]
            member.send("/api/login", MEMBER)
            start = member.send("/api/state")
            title = "Saved from a second device"
            member.send("/api/save", {
                "workspace": start["workspace"], "revision": start["revision"],
                "version": start["version"], "name": MEMBER["name"], "mutation": str(uuid4()),
                "data": {**start["prefs"], "projects": ["Team"], "types": ["Work"], "messages": [],
                         "templates": [], "tasks": [{
                             "id": 1, "p": 0, "title": title, "desc": "", "owner": -1, "reviewer": -1,
                             "s": 0, "type": 0, "minutes": 0, "date": "", "bin": "", "priority": 2,
                             "checks": [], "events": []}]},
            })
            assert owner.send("/api/state")["shared"]["tasks"][0]["title"] == title

            assert live(port, member, start["workspace"]) == 101
            assert live(port, member, start["workspace"], "http") == 403

            # An update and a restart keep the team, its sessions and its work.
            if update:
                env["VERITAS_NATIVE_IMAGE"] = update
            command("up", "-d", "--force-recreate")
            health(port)
            assert member.send("/api/state")["shared"]["tasks"][0]["title"] == title
            command("exec", "-T", "veritas", "/usr/local/bin/vk", "operator", "backup", "/data/team.vk")
            owner.send("/api/remove", {"id": joined["actor"]})
            member.session = {}
            member.send("/api/login", MEMBER, expected=403)

            # The archive predates the removal. Carry it from the stopped workspace.
            command("stop")
            restored = operate("operator", "restore", "/data/team.vk", "/data/restored",
                               "--authority-from", "/data/workspace")
            assert restored["authority"]
            reset = json.loads(command("run", "--rm", "-T", "-e", "VERITAS_DATA=/data/restored", "veritas",
                                       "operator", "reset", OWNER["username"]).stdout)
            code = read_key(reset["keyFile"], folder / "reset.key")
            denied = command("run", "--rm", "-T", "-e", "VERITAS_DATA=/data/restored", "veritas",
                             "operator", "reset", MEMBER["username"], check=False)
            assert denied.returncode != 0 and "Account unavailable" in denied.stderr + denied.stdout
            command("run", "-d", "--service-ports", "--name", project + "-restored", "veritas",
                    "serve", "--container", "--data", "/data/restored")
            health(port)
            owner.session = {}
            owner.send("/api/login", OWNER, expected=403)
            owner.send("/api/recover", {**OWNER, "code": code})
            assert owner.send("/api/state")["shared"]["tasks"][0]["title"] == title
            member.send("/api/login", MEMBER, expected=403)
    finally:
        if server:
            server.shutdown()
            server.server_close()
        run([*docker, "container", "rm", "--force", project + "-restored"], env, check=False)
        command("down", "--timeout", "6", "--volumes", "--remove-orphans")
    print("PASS team enrollment, HTTPS sign-in from a second device, update, restore and removed access")
