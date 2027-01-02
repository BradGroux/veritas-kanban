"""Use synthetic timings to check the comparison rules without measuring load."""
import unittest

from connection_comparison import validate
from connection_fixture import fixture


class Comparison(unittest.TestCase):
    def test_preflight_is_separate(self):
        report, samples = fixture(preflight=True)
        validate(report, samples, 1, True)
        with self.assertRaisesRegex(ValueError, "tier or duration"):
            validate(report, samples, 1, False)

    def test_incomplete_or_wrong_evidence(self):
        report, samples = fixture()
        validate(report, samples, 1, False)
        for key, value in (("deliveries", 1799), ("elapsed", 598999),
                           ("receiptBudgetMs", 3000), ("cents", 1), ("verified", 599)):
            with self.subTest(key=key), self.assertRaises(ValueError):
                validate({**report, key: value}, samples, 1, False)
        for replacement in ([], [float("nan")] * 600, [0] * 600, samples["queue"][:-1]):
            with self.assertRaises(ValueError):
                validate(report, {**samples, "queue": replacement}, 1, False)
        samples["queue"][11] = 4
        report["queue"]["maxMs"] = 4
        with self.assertRaisesRegex(ValueError, "precedes"):
            validate(report, samples, 1, False)

    def test_p95_boundary_and_unbudgeted_tier(self):
        for rate in (1, 10, 100):
            report, samples = fixture(rate)
            times = samples["receipt"]
            tail = len(times) // 20
            times[:tail] = [2000] * tail
            report["receipt"]["maxMs"] = 2000
            validate(report, samples, rate, False)
            times[tail] = 2000
            report["receipt"]["p95ms"] = 2000
            if rate == 100:
                validate(report, samples, rate, False)
            else:
                with self.assertRaisesRegex(ValueError, "budget exceeded"):
                    validate(report, samples, rate, False)
