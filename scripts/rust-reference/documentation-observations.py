"""Record reusable local evidence without inferring manual or external outcomes."""
import argparse
from collections import Counter
import csv
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess


def unique(pairs):
    data = dict(pairs)
    if len(data) != len(pairs):
        raise ValueError("Duplicate data key")
    return data


def structure(path, data):
    if path.endswith(".json"):
        doc = json.loads(data, object_pairs_hook=unique)
        if not isinstance(doc, (dict, list)) or not doc:
            raise ValueError("Expected a populated document or list")
        return f"{len(doc)} top-level items"
    if path.endswith(".csv"):
        rows = list(csv.reader(io.StringIO(data.decode("utf-8-sig")), strict=True))
        if (not rows or not rows[0] or not all(rows[0]) or len(set(rows[0])) != len(rows[0]) or
                any(len(row) != len(rows[0]) for row in rows)):
            raise ValueError("Missing or duplicate heading, or uneven row widths")
        return f"{len(rows) - 1} records, {len(rows[0])} fields"
    if path.endswith((".yml", ".yaml")):
        code = 'data=YAML.safe_load(STDIN.read); abort unless data.is_a?(Hash) && !data.empty?; puts data.size'
        result = subprocess.run(["ruby", "-ryaml", "-e", code], input=data, capture_output=True, timeout=10)
        if result.returncode:
            raise ValueError("YAML was not a readable mapping")
        return f"{int(result.stdout)} YAML keys"
    raise ValueError("No structural check for this format")


def collect(ledger, preview):
    identity = ledger.pop("inventoryId")
    current = ledger.pop("checksByResult")
    ledger.pop("auditStatus")
    expected = hashlib.sha256(json.dumps(ledger, sort_keys=True, ensure_ascii=True).encode()).hexdigest()
    revision = ledger["candidateCommit"]
    if identity != expected or set(current) != {"pending"} or not re.fullmatch("[0-9a-f]{40}", revision or ""):
        raise ValueError("Use an unmodified, pinned inventory before adding findings")
    footage = {}
    if preview:
        if preview["errors"]:
            raise ValueError("Resolve preview failures first")
        for item in preview["media"]:
            if item["path"] in footage:
                raise ValueError("Repeated media observation")
            footage[item["path"]] = item["streams"]
    findings = []

    def record(check, passed, detail):
        findings.append({"path": path, "check": check, "result": "pass" if passed else "fail",
                         "evidence": f"{revision} {fingerprint} {detail}"})

    for row in ledger["rows"]:
        path = row["candidatePath"]
        if not path:
            continue
        fingerprint = row["candidateFile"]["sha256"]
        checks = row["checks"]
        if "history-preservation" in checks:
            record("history-preservation", row["baselineFile"] == row["candidateFile"],
                   "Compared SHA-256, size and Git mode with the pinned baseline")
        if "data-structure" in checks:
            data = subprocess.check_output(["git", "show", revision + ":" + path])
            if hashlib.sha256(data).hexdigest() != fingerprint:
                raise ValueError(f"{path}: candidate contents changed")
            try:
                detail = structure(path, data)
                record("data-structure", True, detail)
            except ValueError as error:
                record("data-structure", False, str(error))
        if preview and "media-integrity" in checks:
            streams = footage.pop(path, [])
            if preview["files"].get(path) != fingerprint:
                raise ValueError(f"{path}: media bytes changed, refresh the preview")
            video = [s for s in streams if s["codec_type"] == "video"]
            valid = len(video) == 1 and video[0]["width"] > 0 and video[0]["height"] > 0
            if path.endswith(".mp4"):
                valid = valid and float(video[0]["duration"]) > 0 and len(streams) == 1
            record("media-integrity", valid, "FFmpeg decode and ffprobe " + json.dumps(streams, sort_keys=True))
    if footage:
        raise ValueError("Unexpected media outside the ledger")
    return {"inventoryId": identity, "findings": findings, "counts": dict(Counter(f["result"] for f in findings))}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("inventory", type=Path)
    cli.add_argument("--preview", type=Path)
    args = cli.parse_args()
    result = collect(json.loads(args.inventory.read_bytes(), object_pairs_hook=unique),
                     json.loads(args.preview.read_bytes(), object_pairs_hook=unique) if args.preview else None)
    print(json.dumps(result, indent=2))
    if result["counts"].get("fail"):
        raise SystemExit(1)
