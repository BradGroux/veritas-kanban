#!/usr/bin/env python3
"""Emit the RS21 file ledger. Inventory is read-only and never certifies a release.

Use --candidate REF for a fixed Git tree, or --worktree for an implementation
draft. Write output and manually checked evidence outside the checkout.
A finding names the inventory ID, path, check, result and evidence reference.
"""
import argparse
import csv
import hashlib
import io
import json
import os
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[2]
BASE = "2ed45a12f9e5ffbf199211273a301a0ef9a815a5"
REGISTER = "docs/v7/rust/documents.csv"
REGISTER_REVISION = "3207e2c68a803c3a173fe318cec4f26507035234"
REGISTER_SHA256 = "fb24c4a788054ca821530589d749650a5c73b817b9e59cd95ba0e2bb0e0e366d"
THEMES = ("runtime", "storage", "execution", "release", "interface")
MEDIA = {".gif", ".jpeg", ".jpg", ".mp4", ".png", ".svg", ".webm", ".webp"}
TOPICS = {
    "setup": r"\b(?:install|npm |cargo |node\.js|rustup|quick start)\b",
    "cli": r"\b(?:vk|command.line|cli)\b",
    "containers": r"\b(?:container|compose|docker|oci)\b",
    "providers": r"\b(?:provider|connector|codex|openai|claude|tailscale)\b",
    "api": r"\b(?:api|openapi|mcp|websocket)\b",
    "recovery": r"\b(?:migration|rollback|backup|restore|recovery)\b",
    "troubleshooting": r"\b(?:troubleshoot(?:ing)?|diagnostics?|health)\b",
}
CHANNELS = (
    "source-install", "operator-cli", "container", "mac-direct", "mac-store",
    "homebrew", "provider-exceptions", "api-and-generated-reference", "site",
    "release-notes", "accessible-media", "backup-rollback-troubleshooting",
    "documentation-issue-evidence",
)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def text(data):
    return data.decode("utf-8", errors="surrogateescape")


def in_scope(path, expanded=False):
    roots = ("docs/", "site/", "standalone/examples/")
    if expanded:
        roots += ("assets/", "packaging/")
    return path.startswith(roots) or PurePosixPath(path).suffix.lower() in {".md", ".html"}


def tree(revision):
    files = {}
    for entry in git("ls-tree", "-rz", "--full-tree", revision).split(b"\0"):
        if entry:
            metadata, name = entry.split(b"\t", 1)
            mode, kind, blob = text(metadata).split()
            files[text(name)] = {"mode": mode, "kind": kind, "blob": blob}
    return files


def load_register():
    pinned = git("show", f"{REGISTER_REVISION}:{REGISTER}")
    if sha256(pinned) != REGISTER_SHA256:
        raise ValueError("Baseline documentation register fingerprint differs")
    by_path = {}
    for row in csv.DictReader(io.StringIO(text(pinned))):
        path = row["Baseline path"]
        if path in by_path:
            raise ValueError(f"Duplicate path in baseline register: {path}")
        by_path[path] = {
            "classification": row["Disposition"],
            "dataEntries": int(row["Data entries"]) if row["Data entries"] else None,
            "linesByTheme": {theme: int(row[theme]) for theme in THEMES},
        }
    return by_path, pinned


def from_worktree(committed):
    paths = git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
    entries = {}
    for name in sorted(set(text(paths).split("\0")) - {""}):
        file = ROOT / name
        if file.is_symlink():
            entries[name] = {"mode": "120000", "kind": "blob", "contents": os.fsencode(file.readlink())}
        elif file.is_file():
            mode = "100755" if file.stat().st_mode & 0o111 else "100644"
            entries[name] = {"mode": mode, "kind": "blob"}
        elif committed.get(name, {}).get("kind") == "commit":
            entries[name] = committed[name]
        elif file.exists():
            raise ValueError(f"Unsupported file type: {name}")
    return entries


def load_blobs(entries):
    """Read each committed file once. Keep checkout reads independent for draft race checks."""
    objects = {}
    for entry in entries:
        if entry.get("kind") == "blob" and "blob" in entry:
            objects.setdefault(entry["blob"], []).append(entry)
    ids = list(objects)
    for offset in range(0, len(ids), 32):
        group = ids[offset:offset + 32]
        output = subprocess.check_output(
            ["git", "cat-file", "--batch"], cwd=ROOT,
            input="".join(blob + "\n" for blob in group).encode())
        stream = io.BytesIO(output)
        for blob in group:
            name, kind, size = stream.readline().split()
            data = stream.read(int(size))
            if name.decode() != blob or kind != b"blob" or len(data) != int(size) or stream.read(1) != b"\n":
                raise ValueError("Unexpected Git object in documentation inventory")
            for entry in objects[blob]:
                entry["contents"] = data
        if stream.read(1):
            raise ValueError("Extra Git object in documentation inventory")


def contents(path, entry):
    if "contents" in entry:
        return entry["contents"]
    if "blob" in entry:
        return git("cat-file", "blob", entry["blob"])
    source = ROOT / path
    if not source.resolve().is_relative_to(ROOT):
        raise ValueError(f"Documentation file resolves outside the checkout: {path}")
    return source.read_bytes()


def fingerprint(path, entry):
    if entry["kind"] != "blob":
        raise ValueError(f"Documentation entry must be a regular file or symlink: {path}")
    data = contents(path, entry)
    file = {"sha256": sha256(data), "bytes": len(data), "mode": entry["mode"]}
    return file, data


def tree_renames(revision):
    change = iter(git("diff", "--name-status", "-z", "-M", BASE, *([revision] if revision else [])).split(b"\0"))
    for state in change:
        if not state:
            continue
        old = text(next(change))
        if state.startswith((b"R", b"C")):
            new = text(next(change))
            if state.startswith(b"R"):
                yield old, new


def pairs_for(base_files, candidate_files, all_candidate, old_tree, revision):
    shared = base_files.keys() & candidate_files.keys()
    pairs = {name: name for name in shared}
    destinations = set(shared)
    for old, new in tree_renames(revision):
        if old in base_files and old not in pairs and new in all_candidate and new not in destinations:
            if new not in candidate_files:
                candidate_files[new], _ = fingerprint(new, all_candidate[new])
            pairs[old] = new
            destinations.add(new)

    # Git cannot detect renames to untracked paths in a worktree draft.
    sources_by_digest = {}
    targets_by_digest = {}
    for path in sorted(base_files.keys() - pairs.keys()):
        sources_by_digest.setdefault(base_files[path]["sha256"], []).append(path)
    for path in sorted(candidate_files.keys() - destinations):
        targets_by_digest.setdefault(candidate_files[path]["sha256"], []).append(path)
    for digest, sources in sources_by_digest.items():
        targets = targets_by_digest.get(digest, [])
        if len(sources) == len(targets) == 1:
            pairs[sources[0]] = targets[0]
            destinations.add(targets[0])

    return [
        *((name, pairs.get(name)) for name in old_tree if name in base_files),
        *((None, name) for name in sorted(candidate_files.keys() - destinations)),
    ]


def classification(path, baseline):
    if baseline is not None:
        return baseline["classification"]
    if PurePosixPath(path).suffix.lower() in MEDIA:
        return "Candidate media"
    if path.startswith("packaging/"):
        return "Candidate package instructions or source"
    return "New candidate page, example or reference"


def assign_checks(path, entry, disposition, file_data):
    checks = ["file-review"]
    if path is None:
        return checks + ["removal-or-relocation"]
    if entry["mode"] == "120000":
        return checks + ["link-target"]
    suffix = PurePosixPath(path).suffix.lower()
    if suffix in MEDIA:
        return checks + ["media-integrity", "media-accessibility", "candidate-media-claims"]
    if disposition == "Preserve historical record":
        checks += ["history-preservation"]
    if suffix in {".md", ".html", ".htm", ".ipynb"}:
        checks += ["links-and-anchors", "edition-and-claims"]
    if suffix in {".csv", ".json", ".srt", ".vtt", ".yaml", ".yml"}:
        checks += ["data-and-references"]
    if suffix in {".csv", ".json", ".yaml", ".yml"}:
        checks += ["data-structure"]
    if path.startswith("site/") or (path.startswith("docs/") and suffix in {".html", ".htm", ".css"}):
        checks += ["rendered-site"]
    if path.startswith("packaging/"):
        checks += ["package-reference"]
    if disposition != "Preserve historical record" and suffix in {".md", ".html", ".htm"}:
        # Inline commands are just as actionable as fenced scripts. Include
        # identifiers too so reviewers can record why execution is inapplicable.
        if re.search(r"(?im)^\s*(?:`{3,}|~{3,})|`[^`]+`|<(?:pre|code)\b", text(file_data)):
            checks += ["examples"]
    return checks


def build_ledger(candidate, include):
    register, pinned = load_register()
    old_tree = tree(BASE)
    baseline_scope = {path for path in old_tree if in_scope(path)}
    if baseline_scope != register.keys():
        raise ValueError(f"Baseline paths differ from register: {sorted(baseline_scope ^ register.keys())}")
    committed = tree(candidate or "HEAD")
    current = committed if candidate else from_worktree(committed)
    for path in include:
        if path not in current:
            raise ValueError(f"Additional scoped path was not found: {path}")
    if REGISTER not in current or contents(REGISTER, current[REGISTER]) != pinned:
        raise ValueError("Candidate must preserve the baseline register bytes")

    load_blobs([old_tree[path] for path in register] + [
        entry for path, entry in current.items()
        if in_scope(path, expanded=True) or path in register or path in include
    ])
    baseline_files = {path: fingerprint(path, old_tree[path])[0] for path in register}
    candidates = {
        path: fingerprint(path, entry)[0]
        for path, entry in current.items()
        if in_scope(path, expanded=True) or path in register or path in include
    }

    rows = []
    for old, new in pairs_for(baseline_files, candidates, current, old_tree, candidate):
        baseline = register.get(old)
        before = baseline_files.get(old)
        after = candidates.get(new)
        path = new or old
        disposition = classification(path, baseline)
        data = contents(new, current[new]) if new else b""
        if after and sha256(data) != after["sha256"]:
            raise ValueError(f"Candidate file changed during inventory: {new}")
        topics = {
            subject: [i for i, line in enumerate(text(data).splitlines(), start=1)
                      if re.search(pattern, line, re.I)]
            for subject, pattern in TOPICS.items()
        } if after and PurePosixPath(new).suffix.lower() in {".md", ".html"} else {}
        if old is None:
            change = "added"
        elif new is None:
            change = "removed"
        elif old != new:
            change = "moved"
        else:
            change = "unchanged" if before == after else "modified"
        rows.append({
            "path": path, "baselinePath": old, "candidatePath": new,
            "change": change, "classification": disposition, "baselineRegister": baseline,
            "baselineFile": before, "candidateFile": after,
            "topicLines": {key: lines for key, lines in topics.items() if lines},
            "checks": {check: {"result": "pending"} for check in assign_checks(new, after, disposition, data)},
        })

    if len(rows) != len({row["path"] for row in rows}):
        raise ValueError("Document reconciliation has duplicate row keys")
    if {row["baselinePath"] for row in rows if row["baselinePath"]} != register.keys():
        raise ValueError("Baseline reconciliation is incomplete")
    if {row["candidatePath"] for row in rows if row["candidatePath"]} != candidates.keys():
        raise ValueError("Candidate reconciliation is incomplete")

    return {
        "schemaVersion": 1,
        "baselineCommit": BASE,
        "baselineRegisterCommit": REGISTER_REVISION,
        "baselineRegisterSha256": REGISTER_SHA256,
        "candidateCommit": candidate,
        "worktreeBaseCommit": text(git("rev-parse", "HEAD")).strip() if not candidate else None,
        "scopeAdditions": sorted(set(include)),
        "counts": {
            "baselinePaths": len(register), "candidatePaths": len(candidates), "rows": len(rows),
            "changes": dict(Counter(row["change"] for row in rows)),
        },
        "rows": rows,
        "channels": {check: {"result": "pending"} for check in CHANNELS},
    }


def inventory(candidate, include):
    ledger = build_ledger(candidate, include)
    ledger["inventoryId"] = sha256(json.dumps(ledger, sort_keys=True, ensure_ascii=True).encode())
    return ledger


def apply_findings(ledger, findings):
    targets = {row["path"]: row["checks"] for row in ledger["rows"]}
    targets[None] = ledger["channels"]
    if findings["inventoryId"] != ledger["inventoryId"]:
        raise ValueError("Findings do not match the current candidate inventory")
    seen = set()
    for finding in findings["findings"]:
        path, check = finding.get("path"), finding["check"]
        key = (path, check)
        if path not in targets or check not in targets[path] or key in seen:
            raise ValueError(f"Unknown or duplicate finding: {key}")
        seen.add(key)
        result = finding["result"]
        evidence = finding["evidence"]
        if result not in {"pass", "fail", "blocked", "not-applicable"}:
            raise ValueError(f"Invalid finding result: {result}")
        if not isinstance(evidence, str) or not evidence.strip():
            raise ValueError(f"Missing evidence or applicability reason: {key}")
        targets[path][check] = {"result": result, "evidence": evidence}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("--candidate", metavar="REF", help="audit the exact Git tree")
    choice.add_argument("--worktree", action="store_true", help="inventory ongoing edits and eligible new files")
    parser.add_argument("--include", action="append", default=[], metavar="PATH",
                        help="include a newly linked file outside the base scope")
    parser.add_argument("--findings", type=Path, help="candidate-bound file and channel checks in JSON")
    args = parser.parse_args()
    try:
        candidate = None
        if args.candidate:
            candidate = text(git("rev-parse", "--verify", "--end-of-options",
                                 f"{args.candidate}^{{commit}}")).strip()
        ledger = inventory(candidate, args.include)
        if args.findings:
            apply_findings(ledger, json.loads(args.findings.read_text()))
        results = Counter(check["result"] for check in ledger["channels"].values())
        for row in ledger["rows"]:
            results.update(check["result"] for check in row["checks"].values())
        ledger["checksByResult"] = dict(results)
        ledger["auditStatus"] = (
            "incomplete" if ledger["candidateCommit"] is None or any(results[state] for state in ("pending", "fail", "blocked"))
            else "checks-recorded"
        )
        json.dump(ledger, sys.stdout, indent=2, ensure_ascii=True)
        print()
        return 0
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        print(f"Documentation ledger: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
