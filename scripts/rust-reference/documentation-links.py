"""Inventory rendered links from a pinned documentation tree, without network access."""
import argparse
from collections import Counter
from functools import lru_cache
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import posixpath
import re
import subprocess
from urllib.parse import unquote, urlsplit


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()
        self.links = []
        self.manual = []

    def handle_starttag(self, tag, attrs):
        if tag == "meta":
            fields = dict(attrs)
            name = (fields.get("property") or fields.get("name") or "").lower()
            if name in {"og:image", "og:image:url", "og:image:secure_url", "og:url",
                        "og:video", "og:audio", "twitter:image", "twitter:player"}:
                self.links.append(fields.get("content") or "")
            if (fields.get("http-equiv") or "").lower() == "refresh":
                self.manual.append("refresh")
        for key, value in attrs:
            if key == "id" or (key == "name" and tag == "a"):
                self.ids.add(value)
            if key in {"src", "href", "poster", "action", "cite", "xlink:href"}:
                self.links.append(value or "")
            if key in {"srcset", "srcdoc"} or tag == "base":
                self.manual.append(key)


@lru_cache(maxsize=16)
def line_count(commit, target):
    data = subprocess.check_output(["git", "show", commit + ":" + target])
    if b"\0" in data:
        return 0
    return data.count(b"\n") + int(bool(data) and not data.endswith(b"\n"))


def resolve(path, link, tree, pages, commit):
    try:
        url = urlsplit(link)
        if url.scheme or url.netloc:
            return "external"
        if not link or re.search(r"%(?![a-fA-F0-9]{2})", link):
            return "review"
        name = unquote(url.path, errors="strict")
        anchor = unquote(url.fragment, errors="strict")
    except ValueError:
        return "review"
    if name.startswith("/") or "\\" in name:
        return "review"
    target = posixpath.normpath(posixpath.join(posixpath.dirname(path), name)) if name else path
    if target not in tree:
        return "missing"
    if not anchor:
        return "local"
    line = re.fullmatch(r"L([1-9][0-9]*)(?:-L([1-9][0-9]*))?", anchor)
    if line and not target.endswith(".md") and target not in pages:
        start, end = int(line[1]), int(line[2] or line[1])
        if target == "." or any(entry.startswith(target + "/") for entry in tree):
            return "review"
        return "local" if start <= end <= line_count(commit, target) else "line-review"
    if target not in pages:
        return "review"
    return "local" if anchor in pages[target].ids else "anchor-review"


def inventory(ledger):
    commit = ledger["candidateCommit"]
    if not re.fullmatch("[0-9a-f]{40}", commit or ""):
        raise ValueError("Pin the candidate first")
    if ledger["inventoryId"] != hashlib.sha256(json.dumps({
        k: v for k, v in ledger.items() if k not in {"inventoryId", "checksByResult", "auditStatus"}
    }, sort_keys=True, ensure_ascii=True).encode()).hexdigest():
        raise ValueError("Use the original candidate inventory")
    tree = set(subprocess.check_output(
        ["git", "ls-tree", "-r", "-t", "--name-only", "-z", commit]
    ).decode().split("\0"))
    tree.add(".")
    pages = {}
    version = subprocess.check_output(["pandoc", "--version"], text=True).splitlines()[0]
    for row in ledger["rows"]:
        if "links-and-anchors" not in row["checks"]:
            continue
        path = row["candidatePath"]
        data = subprocess.check_output(["git", "show", commit + ":" + path])
        if hashlib.sha256(data).hexdigest() != row["candidateFile"]["sha256"]:
            raise ValueError(f"{path}: file changed")
        page = Page()
        if path.lower().endswith(".md"):
            output = subprocess.run(["pandoc", "--sandbox", "--fail-if-warnings", "-f", "gfm", "-t", "html5"],
                                    input=data, capture_output=True)
            if output.returncode:
                raise ValueError(f"{path}: {output.stderr.decode()}")
            data = output.stdout
        elif not path.lower().endswith((".html", ".htm")):
            raise ValueError(f"{path}: unsupported link source")
        page.feed(data.decode())
        page.close()
        pages[path] = page
    rows = []
    counts = Counter()
    for path, page in pages.items():
        links = [{"url": link, "status": resolve(path, link, tree, pages, commit)} for link in page.links]
        counts.update(item["status"] for item in links)
        rows.append({"path": path, "manualAttributes": page.manual, "links": links})
    return {"inventoryId": ledger["inventoryId"], "revision": commit, "renderer": version,
            "counts": counts, "pages": rows}


def findings(report, receipts):
    """Join one independent decision per destination to every use of it."""
    if receipts["inventoryId"] != report["inventoryId"]:
        raise ValueError("Link evidence belongs to a different inventory")
    targets = {entry["url"] for page in report["pages"] for entry in page["links"]
               if entry["status"] == "external"}
    decisions = receipts["destinations"]
    if set(decisions) - targets:
        raise ValueError("Unknown destination in external evidence")
    for decision in decisions.values():
        if (decision["result"] not in {"pass", "fail", "blocked"}
                or not isinstance(decision["evidence"], str) or not decision["evidence"].strip()):
            raise ValueError("Expected a result and evidence for each destination")
    receipt_id = hashlib.sha256(json.dumps(receipts, sort_keys=True).encode()).hexdigest()
    records = []
    for page in report["pages"]:
        counts = Counter()
        for link in page["links"]:
            status = link["status"]
            if status == "external":
                outcome = decisions.get(link["url"], {}).get("result", "blocked")
            elif status == "local":
                outcome = "pass"
            else:
                outcome = "fail" if status == "missing" else "blocked"
            counts[outcome] += 1
        manual = len(page["manualAttributes"])
        verdict = "fail" if counts["fail"] else "blocked" if counts["blocked"] or manual else "pass"
        records.append({"path": page["path"], "check": "links-and-anchors", "result": verdict,
                        "evidence": f'{report["revision"]} {report["renderer"]} {dict(counts)} '
                                    f'manual={manual} destinations sha256={receipt_id}'})
    return {"inventoryId": report["inventoryId"], "findings": records,
            "counts": dict(Counter(row["result"] for row in records))}


def unique(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError("Duplicate key in link evidence")
    return value


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path)
    parser.add_argument("--receipts", type=Path, help="join private evidence to freshly rendered pages")
    args = parser.parse_args()
    report = inventory(json.loads(args.inventory.read_bytes(), object_pairs_hook=unique))
    if args.receipts:
        report = findings(report, json.loads(args.receipts.read_bytes(), object_pairs_hook=unique))
    print(json.dumps(report, indent=2))
    if args.receipts and set(report["counts"]) - {"pass"}:
        raise SystemExit(1)
