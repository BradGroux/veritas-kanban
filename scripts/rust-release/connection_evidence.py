"""Reconcile saved Darwin connection tiers and restore-only reports."""
import argparse
import hashlib
import json
import re
import runpy
from pathlib import Path

comparison = runpy.run_path(str(Path(__file__).resolve().parents[1] / "rust-reference/connection_comparison.py"))
require = comparison["require"]
number = comparison["number"]


def reconcile(directory):
    host = None
    driver = None
    storage = None
    tiers = []
    recovery = {}
    revision = None
    for case in (1, 10, 100, "recovery"):
        node = directory / f"node-{case}.json"
        native = directory / f"native-{case}.json"
        paths = [node, native]
        if case != "recovery":
            paths.append(native.with_suffix(".latency.json"))
        require(all(path.is_file() and not path.is_symlink() for path in paths),
                f"Missing or linked connection input for {case}")
        reference, rust = (json.loads(path.read_bytes()) for path in (node, native))
        require(reference["engine"] == "node" and reference["fixture"] is False
                and reference["nodeSha256"] == reference["executableSha256"]
                and rust["exitCode"] == 0, "Wrong connection driver or unsuccessful run")
        if host is None:
            host = {key: reference[key] for key in ("cpu", "os", "arch")}
            revision = reference["revision"]
            driver = reference["nodeSha256"]
            storage = rust["testBinarySha256"]
            version = reference["node"]
            require(re.fullmatch("[0-9a-f]{40}", revision) and driver != storage
                    and all(re.fullmatch("[0-9a-f]{64}", h) for h in (driver, storage)),
                    "Invalid connection build metadata")
        require(reference["nodeSha256"] == driver and reference["node"] == version
                and rust["testBinarySha256"] == storage, "Different connection executables")
        for row in (reference, rust):
            require(row["platform"] == "darwin" and row["clean"] is True
                    and row["revision"] == revision and row["preflight"] is False
                    and all(row[key] == value for key, value in host.items()),
                    "Connection host, revision or full run mismatch")
        if case != "recovery":
            tiers.append(comparison["compare"](node, native, case))
            continue
        require(rust["billedUnits"] == rust["cents"] == 0
                and type(rust["bytes"]) is int and rust["bytes"] > 0,
                "Invalid native recovery effects")
        for name, row, path in (("reference", reference, node), ("native", rust, native)):
            require(row["case"] == "recovery" and row["count"] == row["verified"] == 60000
                    and type(row["uncertain"]) is int and row["uncertain"] == 1
                    and all(number(row[key]) and row[key] > 0 for key in ("restoreMs", "peakKiB")),
                    "Incomplete interrupted recovery")
            recovery[name] = {"sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                              "restoreMs": row["restoreMs"], "peakKiB": row["peakKiB"],
                              "verified": row["verified"], "uncertain": row["uncertain"]}
        recovery["native"]["bytes"] = rust["bytes"]
    return {"revision": revision, "nodeSha256": driver, "testBinarySha256": storage,
            "node": version, "host": host, "tiers": tiers, "restoreBudgetMs": None, "recovery": recovery}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    print(json.dumps(reconcile(parser.parse_args().directory), indent=2))
