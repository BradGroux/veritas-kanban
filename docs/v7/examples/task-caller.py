"""Local example. Supply the owner's temporary connection code at the prompt."""
import argparse
import getpass
import http.client
import json
import sys
import re
import time
import uuid

def post(port, code, path, data):
    origin = f"http://127.0.0.1:{port}"
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request("POST", path, json.dumps(data),
                     {"Origin": origin, "Content-Type": "application/json", "X-Veritas-Caller": code})
        response = conn.getresponse()
        body = json.loads(response.read())
        if response.status != 200:
            raise SystemExit(f"{response.status} {body.get('error', 'Check the connection.')}")
        return body
    finally:
        conn.close()

def call(port, workspace, code, command, **options):
    if command == "download":
        body = dict(workspace=workspace, job=options["job"])
        root = "/api/connections/caller/v1/"
        link = post(port, code, root + "attachment.link", body)
        if not re.fullmatch(root + r"attachment\.download/[0-9a-f-]{36}", link["url"]):
            raise SystemExit("Unexpected download path.")
        return post(port, code, link["url"], body)
    return post(port, code, "/api/connections/caller",
                dict(version=1, workspace=workspace, command=command, **options))

def count_twice(port, workspace, code, interval):
    root = "/api/connections/caller/v1/"
    for index in range(2):
        if index:
            time.sleep(interval)
        access = post(port, code, root + "discover", {"workspace": workspace})
        if access["caller"] != ["project.summary"] or access["approval"] is not False:
            raise SystemExit("Use a separate Read task counts connection.")
        if not index and time.time() + interval >= access["expires"] / 1000:
            raise SystemExit("Choose an interval that ends before access expires.")
        body = {"workspace": workspace, "project": access["project"],
                "key": str(uuid.uuid4()), "fields": {"revision": str(access["revision"])}}
        receipt = post(port, code, root + "project.summary", body)
        print(json.dumps(receipt), flush=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", type=int)
    parser.add_argument("workspace")
    parser.add_argument("command", choices=["testReceipt", "discover", "countTwice", "submit", "history", "status", "decision", "attachment", "download", "cancel"])
    parser.add_argument("--job")
    parser.add_argument("--request", type=json.loads)
    parser.add_argument("--interval", type=int, help="Seconds between two task counts (1 to 600)")
    args = parser.parse_args()
    if args.command == "countTwice":
        if args.interval is None or not 1 <= args.interval <= 600:
            parser.error("Set --interval to 1 through 600 seconds.")
    elif args.interval is not None:
        parser.error("--interval only applies to countTwice.")
    options = {}
    if args.command in ("status", "decision", "attachment", "download", "cancel"):
        if not args.job:
            parser.error("Provide --job with the receipt ID.")
        options["job"] = args.job
    if args.command == "submit":
        if not args.request:
            parser.error("Provide --request with the exact request JSON.")
        options["request"] = args.request
    code = getpass.getpass("Connection code: ") if sys.stdin.isatty() else sys.stdin.readline().strip()
    if args.command == "countTwice":
        count_twice(args.port, args.workspace, code, args.interval)
        sys.exit(0)
    print(json.dumps(call(args.port, args.workspace, code, args.command, **options), indent=2))
