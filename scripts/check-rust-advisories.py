#!/usr/bin/env python3
"""Fail if Cargo.lock holds a crate with a known advisory. Sends only public crate names to OSV."""
import json
import pathlib
import sys
import tomllib
import urllib.request

LOCK = pathlib.Path(__file__).resolve().parents[1] / "Cargo.lock"


def crates(lock):
    # Workspace members have no source and aren't published.
    return [(p["name"], p["version"]) for p in tomllib.loads(lock)["package"] if "source" in p]


def query(packages):
    body = {"queries": [{"package": {"ecosystem": "crates.io", "name": name}, "version": version}
                        for name, version in packages]}
    request = urllib.request.Request("https://api.osv.dev/v1/querybatch", json.dumps(body).encode(),
                                     {"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=60) as reply:
        return json.load(reply)["results"]


def findings(packages, results):
    if len(results) != len(packages):
        raise SystemExit("OSV returned an incomplete answer.")
    return [f"{name} {version}: {', '.join(v['id'] for v in result['vulns'])}"
            for (name, version), result in zip(packages, results) if result.get("vulns")]


if __name__ == "__main__":
    packages = crates(LOCK.read_text())
    found = findings(packages, query(packages))
    print("\n".join(found) or f"{len(packages)} crates checked. No known advisories.")
    sys.exit(bool(found))
