"""Read and reconcile GitHub's current 7.0 inventory without changing it."""
import json
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256

REPO = "BradGroux/veritas-kanban"
MILESTONE = 24
CHECKBOX = re.compile(r"^([ \t]*[-*] \[)([ xX])(\] )(.+)$", re.M)


def require(condition, explanation):
    if not condition:
        raise ValueError(explanation)


def digest(text):
    return sha256(text.encode()).hexdigest()


def body_digest(body):
    return digest(CHECKBOX.sub(r"\1 \3\4", body or ""))


def boxes(body):
    return [(match[2] != " ", match[4].rstrip()) for match in CHECKBOX.finditer(body or "")]


def unique(items, key, label):
    result = {}
    for item in items:
        identifier = key(item)
        require(identifier not in result, f"{label} {identifier}: duplicate")
        result[identifier] = item
    return result


def gh(*args):
    try:
        return json.loads(subprocess.check_output(["gh", "api", *args], stderr=subprocess.DEVNULL, timeout=45))
    except (OSError, ValueError, subprocess.SubprocessError):
        raise ValueError("GitHub inventory read failed. Check GitHub CLI access and retry.") from None


def endpoint(resource):
    return f"repos/{REPO}/{resource}"


def membership():
    pages = gh("--paginate", "--slurp", endpoint(f"issues?milestone={MILESTONE}&state=all&per_page=100"))
    return unique((row for page in pages for row in page), lambda row: row["number"], "Milestone issue")


def issue_graph(numbers):
    fields = " ".join(
        f"n{n}:issue(number:{n})"
        "{number parent{number repository{nameWithOwner}}"
        "blockedBy(first:100){totalCount nodes{number repository{nameWithOwner}}}"
        "subIssues(first:100){totalCount nodes{number repository{nameWithOwner}}}}"
        for n in numbers
    )
    query = 'query {repository(owner:"BradGroux", name:"veritas-kanban"){' + fields + "}}"
    repo = gh("graphql", "-f", "query=" + query)["data"]["repository"]
    result = {}
    for n in numbers:
        item = repo[f"n{n}"]
        require(item and item["number"] == n, f"#{n}: issue graph entry missing")
        entry = {}
        for kind in ("blockedBy", "subIssues"):
            group = item[kind]
            require(group["totalCount"] == len(group["nodes"]), f"#{n}: incomplete {kind}")
            nodes = unique(group["nodes"], lambda row: row["number"], f"#{n} {kind}")
            require(all(node["repository"]["nameWithOwner"] == REPO for node in nodes.values()),
                    f"#{n}: cross-repository {kind}")
            entry[kind] = sorted(nodes)
        parent = item["parent"]
        if parent:
            require(parent["repository"]["nameWithOwner"] == REPO, f"#{n}: cross-repository parent")
        entry["parent"] = parent["number"] if parent else None
        result[n] = entry
    return result


def read_live(register):
    rows = membership()
    issue_numbers = sorted(n for n, row in rows.items() if "pull_request" not in row)
    with ThreadPoolExecutor(max_workers=4) as pool:
        graph_batches = [pool.submit(issue_graph, issue_numbers[i:i + 20])
                         for i in range(0, len(issue_numbers), 20)]
        decisions = {n: pool.submit(gh, endpoint("issues/comments/" + n))
                     for n in register["scope"]["comments"]}
        followups = {n: pool.submit(gh, endpoint("issues/" + n))
                     for n in register["scope"]["nonblockingFollowups"]}
        milestone = pool.submit(gh, endpoint(f"milestones/{MILESTONE}"))
        graph = {n: entry for pending in graph_batches for n, entry in pending.result().items()}
        state = milestone.result()
        comments = {n: pending.result() for n, pending in decisions.items()}
        outside = {n: pending.result() for n, pending in followups.items()}
    fresh = membership()
    require(rows.keys() == fresh.keys() and all(rows[n]["updated_at"] == fresh[n]["updated_at"] and
            rows[n]["body"] == fresh[n]["body"] and rows[n]["state"] == fresh[n]["state"]
            for n in rows), "Milestone changed during the live read. Reconcile and retry.")
    return state, rows, graph, comments, outside


def ordered_checklists(groups):
    return {
        item["issue"]: item.get("criteria", item.get("checklist"))
        for group in groups for item in [group, *group.get("children", [])]
    }


def pending_checklists(register, frozen_checklists, rows):
    pending = []
    useful = {f"#{n} check {index}" for n, indexes in register["nonblocking"].items() for index in indexes}
    added = {int(n): item["criteria"] for n, item in register["additions"].items()}
    for group in (frozen_checklists, {int(n): checks for n, checks in register["rust"].items()}, added):
        for n, expected in group.items():
            actual = boxes(rows[n]["body"])
            require([text for _, text in actual] == expected, f"#{n}: checklist text or order changed")
            pending.extend(label for index, (checked, _) in enumerate(actual, 1)
                           if not checked and (label := f"#{n} check {index}") not in useful)
    live_release = {}
    for checked, text in boxes(rows[1950]["body"]):
        require(text not in live_release, "#1950: duplicate checklist text")
        live_release[text] = checked
    for line, text in register["releaseReview"].items():
        require(text in live_release, f"#1950: release review line {line} changed")
        if not live_release[text]:
            pending.append(f"#1950 line {line}")
    return pending


def owner_comment(comment, issue, number):
    require(comment.get("id") == number and comment.get("issue_url") == f"https://api.github.com/{endpoint(f'issues/{issue}')}",
            f"#{issue}: wrong owner comment {number}")
    require(comment.get("user", {}).get("login") == "BradGroux" and
            comment.get("author_association") == "OWNER" and comment.get("performed_via_github_app") is None,
            f"#{issue}: owner comment {number} requires human readback")


def compare_live(register, catalog, frozen_checklists, snapshot):
    milestone, rows, graph, comments, outside = snapshot
    expected = register["milestone"]
    require(milestone.get("number") == expected["number"] and milestone.get("title") == expected["title"] and
            digest(milestone.get("description") or "") == expected["description"],
            "Milestone 24 identity or scope changed")
    totals = milestone.get("open_issues", -1) + milestone.get("closed_issues", -1)
    require(totals == len(rows), "Milestone 24 pagination is incomplete")
    sources = {int(row["source"].split(":")[1]): row for row in catalog["entries"]}
    added = {int(n): item for n, item in register["additions"].items()}
    require(not sources.keys() & added.keys(), "Added milestone item is already in the frozen reference")
    known = sources.keys() | added.keys()
    require(known == rows.keys(),
            f"Milestone membership changed. Missing {sorted(known - rows.keys())}; added {sorted(rows.keys() - known)}")
    parents = {}
    for parent, source in sources.items():
        for child in source["subIssues"]:
            require(child not in parents, f"#{child}: more than one registered parent")
            parents[child] = parent
    pending = pending_checklists(register, frozen_checklists, rows)
    for n, source in sources.items():
        row = rows[n]
        kind = "PR" if "pull_request" in row else "Issue"
        require(kind == source["kind"] and digest(row["title"]) == source["title"] and
                (row.get("milestone") or {}).get("number") == expected["number"],
                f"#{n}: milestone item identity changed")
        require(body_digest(row["body"]) == register["normalizedBodies"][str(n)],
                f"#{n}: body or scope changed")
        if source["kind"] == "Issue":
            entry = graph.get(n)
            require(entry and entry["parent"] == parents.get(n), f"#{n}: parent link changed")
            for edge in ("blockedBy", "subIssues"):
                require(entry[edge] == source[edge], f"#{n}: {edge} changed")
    for n, item in added.items():
        row = rows[n]
        require("pull_request" not in row and digest(row["title"]) == item["title"] and
                (row.get("milestone") or {}).get("number") == expected["number"],
                f"#{n}: milestone item identity changed")
        require(body_digest(row["body"]) == item["body"], f"#{n}: body or scope changed")
        require(graph.get(n) == {"parent": None, "blockedBy": [], "subIssues": []}, f"#{n}: issue links changed")
    for n, source in register["scope"]["comments"].items():
        comment = comments[n]
        owner_comment(comment, source["issue"], int(n))
        require(digest(comment["body"]) == source["body"], f"#{source['issue']}: scope comment {n} changed")
    for n, source in register["scope"]["nonblockingFollowups"].items():
        require(n in outside and outside[n]["number"] == int(n) and outside[n]["milestone"] is None and
                digest(outside[n]["title"]) == source["title"] and body_digest(outside[n]["body"]) == source["body"],
                f"#{n}: scope follow-up changed")
    require(rows[2211]["state"] == "open" and rows[1950]["state"] == "open",
            "#1950 / #2211: keep release readiness and the hold open for human review")
    return pending
