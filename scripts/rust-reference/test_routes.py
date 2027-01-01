import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import routes


class RouteInventoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inventory = routes.compile_inventory()
        cls.rows = {(row["method"], row["path"]): row for row in cls.inventory["routes"]}

    def test_every_route_is_unique_and_has_a_disposition(self):
        self.assertEqual(len(self.rows), len(self.inventory["routes"]))
        for key, entry in self.rows.items():
            with self.subTest(route=key):
                self.assertIn(entry["native"]["state"], ("mapped", "missing", "additional"))
                self.assertTrue(set(entry["gaps"]).issubset(self.inventory["gaps"]))
                if entry["native"]["state"] == "missing":
                    self.assertIn("missing-native", entry["gaps"])
                if entry["native"]["state"] == "additional":
                    self.assertIsNone(entry["reference"])
                else:
                    source, line = entry["reference"]["source"].rsplit(":", 1)
                    source_length = len((routes.ROOT / source).read_text(encoding="utf-8").splitlines())
                    self.assertIn(int(line), range(1, source_length + 1))

    def test_caller_static_and_live_boundaries(self):
        reference = self.rows[("POST", "/api/connections/caller/v1/attachment.download/{linkId}")]["reference"]
        self.assertEqual(reference["auth"], "local-caller")
        self.assertEqual(reference["body"], "caller")
        self.assertEqual(reference["version"]["value"], 1)
        self.assertEqual(self.inventory["policies"]["json"]["maxBytesCaller"], 131072)
        self.assertEqual(self.rows[("POST", "/api/automation/{task}/complete")]["reference"]["status"], 410)
        self.assertEqual(self.rows[("GET", "/chat/oauth/google")]["reference"]["status"], 303)
        self.assertEqual(self.rows[("WS", "/live/{workspace}")]["reference"]["maxMessageBytes"], 128)
        self.assertEqual(self.rows[("GET", "/live/{workspace}")]["reference"]["status"], 404)
        self.assertEqual(
            self.rows[("GET", "/")]["reference"]["sha256"],
            self.rows[("GET", "/index.html")]["reference"]["sha256"],
        )

    def test_new_dispatch_without_operation_directory_fails(self):
        read = routes.read

        def changed_source(root, name):
            source = read(root, name)
            if name == routes.SERVER:
                return source.replace('if (action === "history")', 'if (action === "undocumented") return json({});\n  if (action === "history")')
            return source

        with patch.object(routes, "read", side_effect=changed_source):
            with self.assertRaisesRegex(ValueError, "POST.*undocumented"):
                routes.reference_api(routes.ROOT)

    def test_native_personal_assets_have_a_dedicated_scope(self):
        for path, mime in (("/personal/", "text/html"), ("/personal/worker.js", "text/javascript")):
            with self.subTest(path=path):
                row = self.rows[("GET", path)]
                self.assertEqual(row["kind"], "native-personal-asset")
                self.assertIsNone(row["reference"])
                self.assertEqual(row["native"]["state"], "additional")
                self.assertEqual(row["native"]["scope"], "/personal/")
                self.assertEqual(row["native"]["contentType"], mime)

    def test_unhandled_native_route_syntax_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / routes.NATIVE
            path.mkdir(parents=True)
            (path / "lib.rs").write_text('Router::new().nest("/extra", hidden())', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Review native route syntax"):
                routes.native_routes(root)

    def test_probe_schema_accounts_for_every_route_without_credentials(self):
        saved = json.loads((routes.ROOT / routes.OUTPUT).read_text(encoding="utf-8"))
        probes = saved.get("localProbes")
        if not probes:
            self.skipTest("No local probe snapshot saved.")
        self.assertEqual(set(probes["perRoute"]), {method + " " + path for method, path in self.rows})
        for key, observation in probes["perRoute"].items():
            self.assertIn(set(observation), ({"both"}, {"reference", "native"}))
            method, path = key.split(" ", 1)
            row = self.rows[(method, path)]
            reference = observation.get("both", observation.get("reference"))[method]
            if row["kind"] == "asset":
                self.assertEqual(reference["status"], 200, key)
                self.assertEqual(reference["sha256"], row["reference"]["sha256"], key)
                self.assertEqual(reference["Content-Type"], row["reference"]["contentType"], key)
            elif row["kind"] == "redirect":
                self.assertEqual(reference["status"], row["reference"]["status"], key)
                self.assertEqual(reference["Location"], row["reference"]["locationForExample"], key)
        setup = probes["browserSession"]["setup"]
        for observation in setup.values():
            self.assertIn(observation["cookie"]["nameClass"], ("vk7", "vk7_preview_<workspace>"))
            self.assertNotIn("value", observation["cookie"])
            self.assertNotIn("token", observation["cookie"])

    def test_fixtures_have_exact_requested_bytes(self):
        for size in (131072, 131073, 8388608, 8388609):
            fixture = routes.fixture_body(size)
            self.assertEqual(len(fixture), size)
            self.assertUniformPadding(json.loads(fixture)["note"], size)

    def assertUniformPadding(self, note, size):
        self.assertEqual(note[:3], "xxx")
        self.assertEqual(len(note), size - 11)


if __name__ == "__main__":
    unittest.main()
