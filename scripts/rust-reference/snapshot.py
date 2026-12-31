"""Capture all milestone pages to a private file. Never publish raw GitHub text."""
import argparse
import json
import os
import subprocess
from pathlib import Path

REPO = "BradGroux/veritas-kanban"


def github(*args):
    return json.loads(subprocess.check_output(["gh", "api", *args]))


def pages(route):
    return [row for page in github("--paginate", "--slurp", f"repos/{REPO}/{route}")
            for row in page]


def membership():
    rows = pages("issues?milestone=24&state=all&per_page=100")
    info = github(f"repos/{REPO}/milestones/24")
    if len(set(r["number"] for r in rows)) != len(rows) or len(rows) != info["open_issues"] + info["closed_issues"]:
        raise ValueError("Incomplete milestone 24")
    return sorted(rows, key=lambda row: row["number"])


def connections(rows):
    numbers = [r["number"] for r in rows if "pull_request" not in r]
    for i in range(0, len(numbers), 20):
        part = numbers[i:i+20]
        fields = "".join(
            f"i{n}:issue(number:{n})" +
            "{number blockedBy(first:100){totalCount nodes{number repository{nameWithOwner}}}"
            " subIssues(first:100){totalCount nodes{number repository{nameWithOwner}}}}"
            for n in part)
        data = github("graphql", "-f", 'query=query {repository(owner:"BradGroux",name:"veritas-kanban"){' +
                      fields + "}}")["data"]["repository"]
        for n in part:
            node = data[f"i{n}"]
            edges = {}
            for key in ("blockedBy", "subIssues"):
                group = node[key]
                if len(group["nodes"]) != group["totalCount"]:
                    raise ValueError(f"#{n} incomplete {key}")
                if any(v["repository"]["nameWithOwner"] != REPO for v in group["nodes"]):
                    raise ValueError(f"#{n} cross-repository {key}")
                edges[key] = sorted(v["number"] for v in group["nodes"])
            yield n, edges


def snapshot():
    rows = membership()
    graph = dict(connections(rows))
    result = []
    for row in rows:
        n = row["number"]
        notes = pages(f"issues/{n}/comments?per_page=100") if row["comments"] else []
        if len({c["id"] for c in notes}) != row["comments"] or len(notes) != row["comments"]:
            raise ValueError(f"#{n} incomplete comments")
        item = {key: row[key] for key in ("number", "state", "title", "body", "updated_at")}
        item["kind"] = "PR" if "pull_request" in row else "Issue"
        item["comments"] = [[c["id"], c["body"]] for c in notes]
        item.update(graph.get(n, {"blockedBy": [], "subIssues": []}))
        result.append(item)
    for_keys = lambda items: [(r["number"], r["updated_at"], r["comments"]) for r in items]
    if for_keys(rows) != for_keys(membership()):
        raise ValueError("Milestone changed during capture. Reconcile before freezing.")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    if root in args.output.resolve().parents:
        parser.error("Keep raw evidence outside the repository")
    os.umask(0o077)
    data = snapshot()
    with args.output.open("x") as out:
        json.dump(data, out)
    print(f"Captured {len(data)} entries and {sum(len(x['comments']) for x in data)} comments")
