"""Check reply-only clients and disabled provider behavior on local owners."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from threading import Thread
from uuid import uuid4

BASE = "/api/agent"
MESSAGE = "Reply to this fictional one-shot message."
REPLY = "Local fixture completed."


def supported(case):
    path = case["route"].removeprefix("POST ")
    return case["actor"] == "owner" and (
        path == BASE and case["scenario"] == "valid"
        or path in {BASE, BASE + "/controls", BASE + "/launch"} and case["scenario"] == "unavailable-dependency"
    )


def verify(reply, status, expected):
    summary, data, cookie = reply
    summary["localAgent"] = not cookie and summary["status"] == status and data == expected
    return reply


def message():
    return {"engine": "Veritas", "messages": [{"role": "user", "content": MESSAGE}]}


def unavailable(fixture, case):
    fixture.start_owner()
    if not fixture.session:
        return None
    path = case["route"].removeprefix("POST ")
    if path == BASE + "/controls":
        return verify(fixture.call(path, {"engine": "Veritas", "action": "preview"}),
                      403, {"error": "Local owner required."})
    payload = message()
    if path == BASE + "/launch":
        payload.update(requestId=str(uuid4()), threadId=str(uuid4()))
    return verify(fixture.call(path, payload), 503, {"error": "No local agent configured."})


def one_shot(root, directory, engine, executable, route_tool, fixture_type, rate):
    arrivals = []

    class Model(BaseHTTPRequestHandler):
        def log_message(self, *_):
            return

        def do_POST(self):
            self.connection.settimeout(3)
            length = int(self.headers.get("Content-Length", 0))
            if not 0 < length <= 262144:
                self.send_error(400)
                return
            request = json.loads(self.rfile.read(length))
            arrivals.append((self.path, request["messages"][-1]))
            body = json.dumps({"choices": [{"message": {"content": REPLY}}]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    directory.mkdir()
    with ThreadingHTTPServer(("127.0.0.1", 0), Model) as model:
        thread = Thread(target=model.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        try:
            endpoint = f"http://127.0.0.1:{model.server_port}/model"
            env = rate["fixture_environment"](BASE, endpoint)
            command = rate["launcher"](directory, engine, executable, env)
            with route_tool["local_server"](root, command, engine == "native") as port:
                fixture = fixture_type(port)
                fixture.start_owner()
                if not fixture.session:
                    return None
                reply = verify(fixture.call(BASE, message()), 200, {"reply": REPLY})
                reply[0]["localAgent"] &= arrivals == [("/model", message()["messages"][0])]
                return reply
        finally:
            model.shutdown()
            thread.join()
