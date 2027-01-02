"""Synthetic timings for capacity comparison and release tests."""


def fixture(rate=1, preflight=False):
    count = 12 if preflight else rate * 600
    columns = {"receipt": [1] * count, "queue": [2] * count, "delivery": [3] * count}
    report = {
        "case": "connections", "preflight": preflight, "rate": rate,
        "seconds": 0 if preflight else 600, "verified": count, "deliveries": count * 3,
        "billedUnits": 0, "cents": 0, "elapsed": 600000, "bytes": 100,
        "peakLoadKiB": 1, "peakTotalKiB": 2, "usage": {"user": 1, "system": 1},
        "recoveryMs": 10, "receiptBudgetMs": 2000 if rate <= 10 else None,
    }
    for key, values in columns.items():
        report[key] = {"count": count, "p95ms": values[0], "maxMs": values[0]}
    return report, columns
