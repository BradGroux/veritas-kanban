"""Local example. Supply the owner's one-time connection code at the prompt."""
import argparse
import getpass
import http.client
import json
import sys
import re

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

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", type=int)
    parser.add_argument("workspace")
    parser.add_argument("command", choices=["testReceipt", "discover", "submit", "history", "status", "decision", "attachment", "download", "cancel"])
    parser.add_argument("--job")
    parser.add_argument("--request", type=json.loads)
    args = parser.parse_args()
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
    print(json.dumps(call(args.port, args.workspace, code, args.command, **options), indent=2))
