"""Exercise the offline release mapping without copying private data."""
import json
import unittest
from collections import Counter
from pathlib import Path

import catalog

SOURCE = Path(__file__).resolve().parents[2] / "docs/v7/rust/reference/catalog.json"


class RegisterTest(unittest.TestCase):
    def setUp(self):
        self.register = json.loads(SOURCE.read_text())

    def test_coverage(self):
        entries = self.register["entries"]
        self.assertEqual(Counter(e["change"] for e in entries),
                         {"extended": 11, "added": 26, "retained": 352})
        self.assertEqual(sum(len(e["blockedBy"]) for e in entries), 438)
        self.assertEqual(sum(len(e["subIssues"]) for e in entries), 130)
        self.assertEqual(sum(len(e["comments"]) for e in entries), 1384)
        self.assertEqual(sum(e["lines"] for e in entries), 8149)
        self.assertEqual(len(self.register["rules"]), 823)
        results = list(catalog.slots(self.register))
        self.assertEqual(len(results), 13009)
        self.assertEqual(len(set(key for key, _ in results)), len(results))
        self.assertEqual(sum(len(routes) for _, routes in results), 22501)
        for key, tracks in results:
            self.assertTrue(tracks, key)
            for track in tracks:
                role, interface, fixtures = self.register["routes"][track]
                self.assertTrue(role and interface and fixtures, key)
                for fixture in fixtures:
                    self.assertTrue((catalog.ROOT / fixture).is_file(), fixture)

    def test_prior_register_and_source_coverage(self):
        indexed = {v["source"]: v for v in self.register["entries"]}
        for row in catalog.rows("rust/baseline.csv"):
            source = "issue:" + row["Number"]
            current = indexed[source]
            if current["change"] == "retained":
                self.assertEqual(current["body"], row["Body SHA256"], source)
            self.assertEqual(current["tracks"], row["Rust coverage"].split(), source)
            for kind, field in [("blockedBy", "Blocked by"), ("subIssues", "Children")]:
                self.assertLessEqual(set(map(int, row[field].split())), set(current[kind]), source)
        original = [row for row in self.register["rules"] if "/original:" in row[0]]
        expected = [[f"issue:{r['Issue']}/original:{r['Body line']}", catalog.digest(r["Criterion"]),
                     r["Review"], r["Related case IDs"].split()]
                    for r in catalog.rows("release-criteria.csv")]
        self.assertEqual(original, expected)


if __name__ == "__main__":
    unittest.main()
