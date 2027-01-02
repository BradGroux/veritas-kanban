"""Compare paired local connection fixtures without running either service."""
import argparse
import hashlib
import json
import math
from pathlib import Path

COLUMNS = ["receipt", "queue", "delivery"]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    return type(value) in (float, int) and math.isfinite(value) and value >= 0


def validate(report, columns, rate, preflight, engine="Connection"):
    count = 12 if preflight else 600 * rate
    require(report["case"] == "connections" and report["preflight"] is preflight and
            type(report["rate"]) is int and report["rate"] == rate and
            report["seconds"] == (0 if preflight else 600), "Wrong tier or duration")
    require(report["verified"] == count and report["deliveries"] == 3 * count and
            report["billedUnits"] == report["cents"] == 0, "Effect totals differ")
    require(number(report["elapsed"]) and (preflight or
            report["elapsed"] >= (count - 1) * 1000 / rate), "Load ended early")
    for key in ("peakLoadKiB", "peakTotalKiB", "bytes", "recoveryMs"):
        require(number(report[key]) and report[key] > 0, f"Missing {key}")
    require(all(number(report["usage"][key]) for key in ("user", "system")), "Missing CPU usage")
    require(set(columns) == set(COLUMNS), "Unexpected timing columns")
    result = {}
    for key in COLUMNS:
        samples = columns[key]
        require(isinstance(samples, list) and len(samples) == count and all(map(number, samples)),
                f"Invalid {key} samples")
        ordered = sorted(samples)
        expected = {"count": count, "p95ms": ordered[(count * 95 + 99) // 100 - 1],
                    "maxMs": ordered[-1]}
        require(report[key] == expected, f"Incorrect {key} summary")
        result[key] = expected
    require(all(a <= b for a, b in zip(columns["queue"], columns["delivery"], strict=True)),
            "Delivery precedes admission")
    budget = 2000 if rate <= 10 else None
    require(report["receiptBudgetMs"] == budget, "Changed receipt budget")
    if not preflight and budget is not None:
        p95 = result["receipt"]["p95ms"]
        require(p95 < budget, f"Receipt budget exceeded: {engine} at {rate}/s, p95 {p95} ms, limit < {budget} ms")
    result.update(
        elapsedMs=report["elapsed"],
        loadOverrunMs=None if preflight else max(0, report["elapsed"] - report["seconds"] * 1000),
        recoveryMs=report["recoveryMs"],
        bytes=report["bytes"],
        peakLoadKiB=report["peakLoadKiB"],
        peakTotalKiB=report["peakTotalKiB"],
        usage={key: report["usage"][key] for key in ("user", "system")},
    )
    return result


def compare(reference, native, rate, preflight=False):
    require(rate in (1, 10, 100), "Unknown tier")
    latency = native.with_suffix(".latency.json")
    raw = {key: path.read_bytes() for key, path in
           (("reference", reference), ("native", native), ("latency", latency))}
    node, rust, samples = (json.loads(data) for data in raw.values())
    require(node["node"] and rust["exitCode"] == 0, "Unsuccessful fixture")
    require(rust["latencyFile"] == latency.name and rust["latencyColumns"] == COLUMNS,
            "Timing file does not match the native report")
    host = {key: node[key] for key in ("cpu", "os", "arch")}
    require(all(value and rust[key] == value for key, value in host.items()), "Different hosts")
    reference_result = validate(node, node["samples"], rate, preflight, "Node")
    native_result = validate(rust, dict(zip(COLUMNS, samples, strict=True)), rate, preflight, "Rust")
    budget = None if preflight else node["receiptBudgetMs"]
    budget_status = "untimed" if preflight else "unbudgeted"
    if budget is not None:
        budget_status = "passed"
    return {
        "rate": rate, "preflight": preflight, "host": host,
        "receiptBudgetMs": budget,
        "receiptBudgetStatus": budget_status,
        "sha256": {key: hashlib.sha256(data).hexdigest() for key, data in raw.items()},
        "reference": reference_result,
        "native": native_result,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("native", type=Path)
    parser.add_argument("rate", type=int, choices=(1, 10, 100))
    parser.add_argument("--preflight", action="store_true", help="Only accept the untimed 12-row fixtures")
    args = parser.parse_args()
    try:
        print(json.dumps(compare(args.reference, args.native, args.rate, args.preflight), indent=2))
    except (KeyError, TypeError, ValueError, OSError) as exc:
        parser.error(str(exc))
