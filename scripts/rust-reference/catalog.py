"""Build a source-addressed register without copying free text or credentials."""
import argparse
import csv
import hashlib
import json
import re
import subprocess
from graphlib import TopologicalSorter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BASE = "12a54909d7841ff91eff2b616afe9abde95e8446"
# Each entry maps a workstream to the interface it owns and real fixture files.
ROUTES = [
    ("Platform", "reference", "standalone/test/inventory.test.js"),
    ("Platform", "native-service", "standalone/test/web.test.js"),
    ("Platform", "task-edit", "standalone/test/drawer.test.js"),
    ("Storage", "sqlite", "standalone/test/history.test.js standalone/test/storage-audit.test.js"),
    ("Identity", "access", "standalone/test/access.test.js standalone/test/enrollment.test.js"),
    ("Product", "workspace", "standalone/test/board.test.js standalone/test/projects.test.js"),
    ("Product", "planning", "standalone/test/planning.test.js standalone/test/library.test.js"),
    ("Product", "review", "standalone/test/review-rounds.test.js standalone/test/connection-quorum.test.js"),
    ("API", "http-live", "standalone/test/presence.test.js standalone/test/drafts.test.js"),
    ("Storage", "migration", "standalone/test/migrate.test.js standalone/test/integrated-backup.test.js"),
    ("Execution", "worker", "standalone/test/worker-owner.test.js standalone/test/admission.test.js"),
    ("Execution", "coding", "mac/runner/assignment.test.mjs mac/runner/worktree.test.mjs"),
    ("Execution", "providers", "mac/runner/runner.test.mjs standalone/test/pi-turn.test.js standalone/test/rex.test.js"),
    ("Integrations", "connection", "standalone/test/connection.test.js standalone/test/connection-host.test.js"),
    ("Integrations", "automation", "standalone/test/workflow-schedule.test.js standalone/test/recipe.test.js"),
    ("Integrations", "work-products", "standalone/test/guide.test.js standalone/test/demo-runner.test.js"),
    ("Distribution", "cli", "standalone/test/vk.test.js"),
    ("Client", "browser", "standalone/test/personal.test.js standalone/test/offline-audit.test.js"),
    ("Client", "mac", "mac/script/verify-personal.mjs mac/script/verify-team.mjs"),
    ("Distribution", "container", "docs/v7/CONTAINERS.md"),
    ("Performance", "capacity", "standalone/test/capacity.js standalone/test/connection-capacity.js"),
    ("Documentation", "guides", "scripts/check-operator-doc-contracts.test.mjs"),
    ("Release", "validator", "scripts/validate-release-criteria.test.mjs"),
    ("Release", "qualification", "scripts/validate-release.mjs"),
]


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def require(condition, key):
    if not condition:
        raise ValueError(key)


def rows(name):
    with (ROOT / "docs/v7" / name).open(newline="") as stream:
        return list(csv.DictReader(stream))


def frozen_rules(issues):
    cases = {x["Case"]: x for x in rows("release-cases.csv")}
    for row in rows("release-criteria.csv"):
        n, line = int(row["Issue"]), row["Body line"]
        key = f"issue:{n}/original:{line}"
        require(n in issues, key)
        ids = row["Related case IDs"].split()
        require(ids == ["-"] or set(ids) <= cases.keys(), key)
        yield [key, digest(row["Criterion"]), row["Review"], ids]
    for file in ("build-12-criteria", "workstream-criteria"):
        for group in json.loads((ROOT / f"docs/v7/{file}.json").read_text()):
            if "children" in group:
                require(sorted(c["issue"] for c in group["children"]) ==
                        sorted(issues[group["issue"]]["subIssues"]), f"issue:{group['issue']}/children")
            for source in [group, *group.get("children", [])]:
                n = source["issue"]
                actual = re.findall(r"^[ \t]*[-*] \[[ xX]\] (.+)$", issues[n]["body"], re.M)
                expected = source.get("criteria", source.get("checklist"))
                require([s.rstrip() for s in actual] == expected, f"issue:{n}/checklist")
                if "blockers" in source:
                    require(sorted(source["blockers"]) == sorted(issues[n]["blockedBy"]), f"issue:{n}/blockers")
                for index, text in enumerate(expected, 1):
                    yield [f"issue:{n}/{file}:{index}", digest(text), "Retain", []]


def compile_register(items):
    original = {int(v["Number"]): v for v in rows("rust/baseline.csv")}
    issues = {x["number"]: x for x in items}
    require(len(issues) == len(items), "duplicate membership")
    require(set(original) <= issues.keys(), f"missing original IDs {original.keys() - issues.keys()}")
    require(issues[2605]["subIssues"] == list(range(2607, 2631)), "issue:2605/children")
    require(issues[2211]["state"] == "open", "issue:2211/hold")
    require(issues[2605]["state"] == "open", "issue:2605/requirement")
    list(TopologicalSorter({n: v["blockedBy"] for n, v in issues.items()}).static_order())
    routes = {f"RS{i:02}": [role, surface, files.split()]
              for i, (role, surface, files) in enumerate(ROUTES)}
    tracked = set(subprocess.check_output(["git", "ls-tree", "-r", "--name-only", BASE],
                                          cwd=ROOT, text=True).splitlines())
    for key, (_, _, files) in routes.items():
        require(set(files) <= tracked, f"{key} missing fixture {set(files) - tracked}")
    entries = []
    for n, item in sorted(issues.items()):
        key = f"issue:{n}"
        old = original.get(n)
        body = item["body"] or ""
        if old:
            require(item["kind"] == old["Kind"] and item["title"] == old["Title"], key + "/identity")
            before = body.split("\n\n### Rust requirement for 7.0 · #2605\n\n")[0]
            require(digest(before) == old["Body SHA256"], key + "/intake")
            owners = old["Rust coverage"].split()
            change = "extended" if body != before else "retained"
        else:
            require(n in range(2605, 2631), key + "/unmapped addition")
            owners = {2605: ["RS23"], 2606: ["RS21"]}.get(n, [f"RS{n-2607:02}"])
            change = "added"
        require(owners and set(owners) <= routes.keys(), key + "/owner")
        edges = {}
        for field, prior in [("blockedBy", "Blocked by"), ("subIssues", "Children")]:
            targets = set(item[field])
            existing = set(map(int, old[prior].split())) if old else set()
            require(existing <= targets <= issues.keys(), key + "/" + field)
            require(len(targets) == len(item[field]), key + "/duplicate edge")
            edges[field] = sorted(targets)
        # Preserve all comment positions, including decisions in prose, without
        # publishing their text. Line IDs are 1-based and include blank lines.
        comments = [[i, len(text.splitlines()), digest(text)] for i, text in item["comments"]]
        if old:
            require(set(map(int, old["Scope notes"].split())) <= {v[0] for v in comments},
                    key + "/scope notes")
        entries.append(dict(source=key, kind=item["kind"], state=item["state"], change=change,
                            tracks=owners, title=digest(item["title"]), body=digest(body),
                            lines=len(body.splitlines()), comments=comments, **edges))
    rules = list(frozen_rules(issues))
    require(len({x[0] for x in rules}) == len(rules) == 823, "frozen register count")
    return {"revision": BASE, "routes": routes, "entries": entries, "rules": rules}


def slots(register):
    """Expand the compact source ranges to separate, initially unverified results."""
    for entry in register["entries"]:
        source = entry["source"]
        tracks = entry["tracks"]
        yield source + "/title", tracks
        for i in range(1, entry["lines"] + 1):
            yield f"{source}/body:{i}", tracks
        for cid, length, _ in entry["comments"]:
            for i in range(1, length + 1):
                yield f"{source}/comment:{cid}:{i}", tracks
        for kind in ("blockedBy", "subIssues"):
            for number in entry[kind]:
                yield f"{source}/{kind}:{number}", tracks
    owners = {v["source"]: v["tracks"] for v in register["entries"]}
    for key, *_ in register["rules"]:
        yield key, owners[key.split("/")[0]]


def result_sheet(register, path):
    links = {key: cases for key, _, _, cases in register["rules"]}
    cases = {r["Case"]: r["Source under standalone/test"] for r in rows("release-cases.csv")}
    with path.open("x", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(["source", "track", "owner", "interface", "reference fixtures", "result", "evidence"])
        for key, tracks in slots(register):
            for track in tracks:
                owner, interface, files = register["routes"][track]
                fixtures = [f"standalone/test/{cases[c]}#case-{c}" for c in links.get(key, []) if c != "-"]
                writer.writerow([key, track, owner, interface, " ".join(fixtures or files), "unverified", ""])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("private_snapshot", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--sheet", type=Path)
    args = parser.parse_args()
    register = compile_register(json.loads(args.private_snapshot.read_text()))
    if args.sheet:
        result_sheet(register, args.sheet)
    with args.output.open("x") as out:
        # Keep each source and criterion on its own line for review.
        out.write('{"revision":' + json.dumps(BASE) + ',\n"routes":')
        json.dump(register["routes"], out, indent=2)
        for name in ("entries", "rules"):
            out.write(',\n"' + name + '":[\n')
            out.write(",\n".join(json.dumps(row, separators=(",", ":")) for row in register[name]))
            out.write("\n]")
        out.write("}\n")
    print(len(register["entries"]), "entries,", sum(1 for _ in slots(register)), "source slots")
