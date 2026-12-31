"""Targeted link classification checks for the RS21 evidence collector."""
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

module = runpy.run_path(str(Path(__file__).with_name("documentation-links.py")))
resolve = module["resolve"]


class LinkTests(unittest.TestCase):
    def setUp(self):
        self.page = module["Page"]()
        self.page.feed('<a name="top"></a><h1 id="hello">Hi</h1><img src="a.png" srcset="a2.png 2x">')
        self.page.close()

    def classify(self, link):
        return resolve("docs/notes.md", link, {"docs/notes.md", "docs/a.png", "data.csv", "."},
                       {"docs/notes.md": self.page}, "0" * 40)

    def test_anchors(self):
        self.assertEqual(self.page.links, ["a.png"])
        self.assertEqual(self.page.manual, ["srcset"])
        for href in ["#top", "notes.md?plain=1#%68ello", "a.png", "../"]:
            self.assertEqual(self.classify(href), "local")
        self.assertEqual(self.classify("#missing"), "anchor-review")

    def test_nonlocal(self):
        for href in ["https://example.org", "//example.org", "mailto:test@example.org"]:
            self.assertEqual(self.classify(href), "external")
        for href in ["/", "%ff", "%ZZ", "a.png#fragment", "", "a\\b"]:
            self.assertEqual(self.classify(href), "review")
        self.assertEqual(self.classify("../../outside"), "missing")

    def test_preview_metadata_and_refresh(self):
        self.page.feed('<meta content="share.png" property="og:image"><meta name="description" content="text">'
                       '<meta http-equiv="Refresh" content="0; url=target">')
        self.assertEqual(self.page.links[-1], "share.png")
        self.assertEqual(self.page.manual[-1], "refresh")

    def test_receipts_cover_every_use_without_promoting_unresolved_links(self):
        external = {"status": "external", "url": "https://example.org"}
        def page(path, links, manual=None):
            return {"path": path, "links": links, "manualAttributes": manual or []}
        report = {"inventoryId": "a", "renderer": "test", "revision": "abc", "pages": [
            page("a", [external, external]), page("b", [external]), page("c", []),
            page("d", [{"status": "missing"}]), page("e", [], ["refresh"]),
        ]}
        decisions = {}
        receipt = {"inventoryId": "a", "destinations": decisions}
        def results():
            return [item["result"] for item in module["findings"](report, receipt)["findings"]]
        self.assertEqual(results(), ["blocked", "blocked", "pass", "fail", "blocked"])
        decisions[external["url"]] = {"result": "pass", "evidence": "observed fixture"}
        self.assertEqual(results(), ["pass", "pass", "pass", "fail", "blocked"])
        for invalid in [{"result": "pass", "evidence": ""}, {"result": "unknown", "evidence": "x"}]:
            decisions[external["url"]] = invalid
            with self.assertRaises(ValueError):
                results()
        decisions.clear()
        decisions["unexpected"] = {"result": "pass", "evidence": "x"}
        with self.assertRaises(ValueError):
            results()
        decisions.clear()
        receipt["inventoryId"] = "other"
        with self.assertRaises(ValueError):
            results()
        with self.assertRaises(ValueError):
            module["unique"]([("a", 1), ("a", 2)])

    def test_ranges(self):
        with patch.dict(resolve.__globals__, line_count=lambda *_: 3):
            self.assertEqual(self.classify("../data.csv?plain=1#L3"), "local")
            self.assertEqual(self.classify("../data.csv#L1-L3"), "local")
            self.assertEqual(self.classify("../data.csv#L1-L4"), "line-review")
            self.assertEqual(self.classify("../data.csv#L3-L2"), "line-review")

    def test_reject_unpinned_or_edited_inventory(self):
        for revision in [None, "a" * 40]:
            with self.assertRaises(ValueError):
                module["inventory"]({"candidateCommit": revision, "inventoryId": "x"})


if __name__ == "__main__":
    unittest.main()
