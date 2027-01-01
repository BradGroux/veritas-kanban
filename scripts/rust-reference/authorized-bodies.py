"""Probe parser boundaries on disposable servers without dispatching an operation.

An exact-size array is valid JSON but not a valid command envelope. The parser
must reject its shape, not its size. Successful operations with full-size valid
objects have separate fixtures in body-limits.mjs.
"""
from http.client import HTTPConnection
import json

import refusals

MIB = 1024 * 1024
BUDGET = {"caller": 128 * 1024, "save": 8 * MIB, "default": 8 * MIB, None: 8 * MIB}
CONFIGURED_MIB = 9
CONFIGURED = {"configured-body-exact", "configured-body-over", "configured-body-without-session"}
SCENARIOS = {"body-exact", "body-over", "chunked-body-over", "malformed-json"} | CONFIGURED
MACHINE = {"caller-grant", "reviewer-grant", "worker-grant"}


def supported(case, row):
    if case["scenario"] == "published-413":
        return case["route"] == "POST /api/connections/caller" and case["actor"] == "caller-grant"
    if case["scenario"] not in SCENARIOS or case["actual_method"] != "POST":
        return False
    if case["scenario"] in CONFIGURED:
        return row["body"] == "save"
    if case["actor"] == "anonymous":
        return False  # anonymous caller diagnostic already has a dedicated input
    if case["actor"] in MACHINE:
        return True
    return case["actor"] in {"owner", "bootstrap", "invite-holder", "login-user", "recovery-holder"}


def packet(scene, budget):
    if scene == "malformed-json":
        return b'{"invalid":', 400
    over = scene.endswith("-over") or scene == "configured-body-without-session"
    return b"[]" + b" " * (budget - 2 + int(over)), 413 if over else 400


def chunks(data):
    view = memoryview(data)
    for offset in range(0, len(data), 32768):
        yield view[offset:offset + 32768]


def probe(port, path, headers, scene, budget):
    if not path.startswith("/api/") or not 0 < port < 65536:
        raise ValueError("Expected a fixture endpoint")
    body, expected = packet(scene, budget)
    chunked = scene == "chunked-body-over"
    request = {**headers, "Content-Type": "application/json", "Origin": f"http://127.0.0.1:{port}"}
    client = HTTPConnection("127.0.0.1", port, timeout=15)
    try:
        client.request("POST", path, body=chunks(body) if chunked else body,
                       headers=request, encode_chunked=chunked)
        response = client.getresponse()
        text = response.read(4097)
        mime = response.getheader("Content-Type", "")
        payload = json.loads(text) if len(text) <= 4096 and mime.startswith("application/json") else None
        payload = refusals.sentence(response.status, payload)
        error = "Invalid request." if expected == 400 else f"Workspace exceeds {budget / MIB:g} MiB."
        valid = response.status == expected and payload == {"error": error} and not response.getheader("Set-Cookie")
        return {"status": response.status, "Content-Type": mime,
                "Cache-Control": response.getheader("Cache-Control"), "parser": valid}, {}, None
    finally:
        client.close()


def exercise(fixture, case, row):
    scene, actor = case["scenario"], case["actor"]
    if scene == "published-413":
        scene = "body-over"
    path = row.get("example", row["path"])
    budget = BUDGET[(row.get("reference") or {}).get("body")]
    if scene in CONFIGURED and actor != "anonymous":
        budget = CONFIGURED_MIB * MIB
    headers = {}
    if actor != "bootstrap":
        fixture.start_owner()
        if not fixture.session:
            return None
    if actor == "owner":
        headers = fixture.session
    elif actor in MACHINE:
        material = fixture.machine.material(case, row)
        if material is None:
            return None
        path, headers, _ = material
    elif actor not in {"bootstrap", "anonymous"} and fixture.credential(actor) is None:
        return None
    return probe(fixture.port, path, headers, scene, budget)
