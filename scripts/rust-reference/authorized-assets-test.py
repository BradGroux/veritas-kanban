"""Browser contracts check exact bytes, including intended per-host differences."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import runpy
import unittest

HERE = Path(__file__).resolve().parent
COLLECTOR = runpy.run_path(str(HERE / "authorized-collect.py"))
ASSETS = COLLECTOR["ASSETS"]
ROOT = HERE.parents[1]


class AssetTests(unittest.TestCase):
    def test_only_native_handoff_copy_changes(self):
        hashes = ASSETS["expected"](ROOT)
        reference = (ROOT / "standalone/public/drawer.js").read_bytes()
        self.assertEqual(hashes["node"]["/drawer.js"], sha256(reference).hexdigest())
        self.assertNotEqual(hashes["native"]["/drawer.js"], hashes["node"]["/drawer.js"])
        self.assertEqual(hashes["native"]["/"], hashes["node"]["/"])
        self.assertNotIn("/personal-core.wasm", hashes["native"])

    def test_pi_exports_preserve_chat_and_offline_retry(self):
        files = {p.name: p.read_bytes() for p in (ROOT / "standalone/public").iterdir()
                 if p.suffix in {".js", ".css"}}
        ASSETS["overlay"](ROOT / "crates/veritas-api", files, None)
        self.assertEqual(files["chat.js"].count(b"    rememberPiReplyExport(c, result);"), 1)
        self.assertEqual(files["chat.js"].count(b"  bindPiReplyExports(dock, c);"), 1)
        self.assertTrue(files["chat.js"].endswith((ROOT / "crates/veritas-api/pi/reply-export.js").read_bytes()))
        self.assertIn("pi/reply-export.js", ASSETS["inputs"](ROOT))
        session = files["session.js"]
        self.assertEqual(session.count(b"refreshPiReplyExports(state)"), 1)
        self.assertIn((ROOT / "crates/veritas-api/personal/offline-retry.js").read_bytes(), session)

    def test_worker_follows_module_and_rejects_invalid_bytes(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "module"
            path.write_bytes(b"not a wasm module")
            with self.assertRaises(ValueError):
                ASSETS["expected"](ROOT, path)
            path.write_bytes(b"\0asm\x01\0\0\0")
            before = ASSETS["expected"](ROOT, path)
            path.write_bytes(path.read_bytes() + b"\0\x01\0")
            after = ASSETS["expected"](ROOT, path)
            self.assertEqual(before["node"], after["node"])
            self.assertEqual({p for p in after["native"] if before["native"][p] != after["native"][p]},
                             {"/personal-core.wasm", "/personal-worker.js", "/personal/worker.js"})

    def test_missing_duplicate_or_changed_asset_fails(self):
        for text in [b"absent", b"hook and hook"]:
            with self.assertRaises(ValueError):
                ASSETS["replace_once"](text, b"hook", b"replacement")
        hashes = ASSETS["expected"](ROOT)
        case = {"route": "GET /drawer.js"}
        def check(replace):
            outcomes = {e: ({"status": 200, "Cache-Control": "no-store", "Content-Type": "text/javascript",
                             "sha256": values["/drawer.js"]}, {}, None) for e, values in hashes.items()}
            replace(outcomes)
            return ASSETS["matches"](case, outcomes, hashes, COLLECTOR["wire_shape"])
        self.assertTrue(check(lambda _: None))
        self.assertFalse(check(lambda items: items.pop("node")))
        self.assertFalse(check(lambda items: items.update(native=items["node"])))
        self.assertFalse(check(lambda items: items["node"][0].update(sha256="0" * 64)))
        self.assertFalse(check(lambda items: items["native"][0].update(Location="unexpected")))
        self.assertFalse(check(lambda items: items["node"][0].update({"Cache-Control": "public"})))


if __name__ == "__main__":
    unittest.main()
