"""Check one approved brief on this computer. Print only the completion receipt."""
import argparse
import getpass
import http.client
import json
import sys
import time


def post(port, code, payload):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        connection.request("POST", "/api/connections/worker", json.dumps(payload), {
            "Origin": f"http://127.0.0.1:{port}",
            "Content-Type": "application/json",
            "X-Veritas-Worker": code,
        })
        reply = connection.getresponse()
        if reply.status != 200:
            sys.exit(f"Worker stopped ({reply.status}). Check the request in VERITAS.")
        return json.loads(reply.read())
    finally:
        connection.close()


def missing_fields(brief):
    def missing(record, name):
        value = record.get(name, "")
        if not isinstance(value, str):
            raise ValueError
        return value.strip().casefold() in ("", "tbd")

    fields = ("audience", "problem", "promise", "exclusions")
    details = ("label", "proof", "verifier")
    outcomes = brief.get("outcomes", [])
    if (type(brief.get("edition")) is not int or brief["edition"] < 1
            or set(brief) - {"edition", "outcomes", *fields}
            or not isinstance(outcomes, list)
            or any(not isinstance(row, dict) or set(row) - set(details) for row in outcomes)):
        raise ValueError
    result = [key for key in fields if missing(brief, key)]
    if not outcomes:
        return result + ["outcomes"]
    return result + [key for key in details if any(missing(row, key) for row in outcomes)]


def run(port, workspace, code):
    base = dict(version=1, workspace=workspace)
    packet = post(port, code, dict(base, command="pull"))
    if (set(packet) != {"version", "job", "attempt", "worker", "deadline", "brief"}
            or packet["version"] != 1 or not isinstance(packet["brief"], dict)
            or any(not isinstance(packet[key], str) or not packet[key].strip()
                   for key in ("job", "attempt", "worker"))):
        raise ValueError
    missing = missing_fields(packet["brief"])
    if packet["deadline"] <= time.time() * 1000:
        sys.exit("The request expired. Check its status in VERITAS.")
    receipt = post(port, code, dict(base, command="complete", job=packet["job"],
                                    attempt=packet["attempt"], missing=missing))
    if receipt != dict(version=1, job=packet["job"], status="succeeded"):
        raise ValueError
    print(json.dumps(receipt))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", type=int)
    parser.add_argument("workspace")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("Choose a local port from 1 to 65535.")
    code = getpass.getpass("Worker code: ") if sys.stdin.isatty() else sys.stdin.readline().strip()
    if not code:
        sys.exit("Enter the code for this worker request.")
    try:
        run(args.port, args.workspace, code)
    except (OSError, http.client.HTTPException, ValueError, TypeError, KeyError):
        sys.exit("Worker stopped. Check the receipt in VERITAS before trying again.")
