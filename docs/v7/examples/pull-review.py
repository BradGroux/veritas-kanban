"""Read one local review or submit the exact reply in a file. Keep keys off the command line."""
import argparse
import getpass
import http.client
import json
import sys

parser = argparse.ArgumentParser()
parser.add_argument("port", type=int)
parser.add_argument("workspace")
parser.add_argument("task", type=int)
parser.add_argument("round")
parser.add_argument("--reply", type=argparse.FileType("r"))
args = parser.parse_args()
key = getpass.getpass("Reviewer key: ") if sys.stdin.isatty() else sys.stdin.readline().strip()
request = dict(workspace=args.workspace, version=1, task=args.task, round=args.round, command="read")
if args.reply:
    request.update(command="submit", reply=json.load(args.reply))
conn = http.client.HTTPConnection("127.0.0.1", args.port, timeout=10)
try:
    conn.request("POST", "/api/connections/reviewer", json.dumps(request), {
        "Content-Type": "application/json", "X-Veritas-Reviewer": key,
        "Origin": "http://127.0.0.1:" + str(args.port)})
    response = conn.getresponse()
    if response.status != 200:
        sys.exit(f"Review stopped ({response.status}). Check the invitation before retrying.")
    print(json.dumps(json.load(response), indent=2))
finally:
    conn.close()
