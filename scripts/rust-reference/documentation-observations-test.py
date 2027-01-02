"""Check which browser observations can be carried forward."""
from copy import deepcopy
from pathlib import Path
import runpy
import unittest

rendered = runpy.run_path(str(Path(__file__).with_name("documentation-observations.py")))["rendered"]


assign_checks = runpy.run_path(str(Path(__file__).with_name("documentation-ledger.py")))["assign_checks"]


class ExampleScopeTests(unittest.TestCase):
    def test_inline_fenced_and_html_examples(self):
        for path, data in (("a.md", b"Try `vk list`."), ("a.md", b"  ~~~sh\nvk list\n~~~"),
                           ("a.html", b"<CODE class='cli'>vk list</CODE>"),
                           ("a.htm", b"<pre>vk list</pre>")):
            with self.subTest(path=path, data=data):
                args = (path, {"mode": "100644"})
                self.assertIn("examples", assign_checks(*args, "Current", data))
                self.assertNotIn("examples", assign_checks(*args, "Preserve historical record", data))
                self.assertNotIn("examples", assign_checks(*args, "Current", b"Plain text"))


class RenderedTests(unittest.TestCase):
    def setUp(self):
        self.ledger = {"rows": [
            {"candidatePath": path, "checks": {"rendered-site": {}}, "candidateFile": {"sha256": "a"}}
            for path in ("site/start.html", "site/layout.css")
        ]}
        self.preview = {"files": {"site/start.html": "a", "site/layout.css": "a"}, "errors": [], "pages": [
            {"path": "site/start.html", "width": width, "colorScheme": theme, "title": "Start",
             "h1": 1, "overflow": False, "links": [{"text": "Next"}], "keyboardLinks": 1,
             "images": [{"ok": True, "alt": "Task"}], "videos": []}
            for width, theme in [(1440, "light"), (320, "dark")]
        ]}

    def test_both_views_and_rendered_content(self):
        self.assertEqual(rendered(self.ledger, self.preview), {"site/start.html"})
        for change in ({"keyboardLinks": 0}, {"overflow": True}, {"title": " "}, {"h1": 2},
                       {"width": 390}, {"images": [{"ok": True, "alt": ""}]},
                       {"videos": [{"controls": False}]}):
            changed = deepcopy(self.preview)
            changed["pages"][1].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                rendered(self.ledger, changed)

    def test_stale_input_and_missing_or_duplicate_page(self):
        for key in self.preview["files"]:
            changed = deepcopy(self.preview)
            changed["files"][key] = "b"
            with self.assertRaises(ValueError):
                rendered(self.ledger, changed)
        incomplete = deepcopy(self.preview)
        del incomplete["files"]["site/layout.css"]
        with self.assertRaises(ValueError):
            rendered(self.ledger, incomplete)
        for count in (1, 3):
            changed = deepcopy(self.preview)
            changed["pages"] = (changed["pages"] * 2)[:count]
            with self.assertRaises(ValueError):
                rendered(self.ledger, changed)


if __name__ == "__main__":
    unittest.main()
