import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import run


class Qualification(unittest.TestCase):
    @patch.object(run, "idle")
    @patch.object(run, "run")
    def test_timing_order(self, command, idle):
        folder = Path("/reports")
        binary = Path("/packaged/vk")
        with patch.dict(run.os.environ, VERITAS_TEST_NATIVE="stale"):
            run.load(folder, binary)
        calls = command.call_args_list
        self.assertEqual([c.kwargs["output"].name for c in calls],
                         [f"{kind}-{engine}.jsonl" for engine in ("node", "rust")
                          for kind in ("team", "planning", "scale")] + ["capacity.json"])
        self.assertEqual(calls[2].args[-1], "--reference")
        self.assertEqual(calls[5].args[-1], binary)
        self.assertEqual([c.kwargs["env"].get("VERITAS_TEST_NATIVE") for c in calls[:-1]],
                         [None] * 3 + [str(binary)] * 3)
        command.reset_mock()
        run.connections(folder, folder / "storage-test")
        calls = command.call_args_list
        self.assertEqual([c.args[0] for c in calls], ["node", "python3"] * 4 + ["python3"])
        self.assertEqual([c.args[-2] for c in calls[1:8:2]], ["1", "10", "100", "recovery"])
        self.assertEqual(idle.call_count, 14)

    @patch.object(run, "idle")
    @patch.object(run, "run", side_effect=subprocess.CalledProcessError(1, "node"))
    def test_incomplete_collection_stops(self, command, idle):
        with self.assertRaises(subprocess.CalledProcessError):
            run.load(Path("/reports"), Path("/vk"))
        command.assert_called_once()

    def test_revision_and_clean_tree(self):
        for values in [["different"], ["expected", " M changed"]]:
            with patch.object(run, "read", side_effect=values), self.assertRaises(ValueError):
                run.clean("expected")

    def test_select_linux_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest = dict(mediaType="manifest", digest="sha256:one", platform=dict(architecture="amd64"))
            (root / "index.json").write_text(json.dumps(dict(manifests=[manifest])))
            self.assertEqual(run.image_digest(root, "amd64"), "sha256:one")
            with self.assertRaises(ValueError):
                run.image_digest(root, "arm64")


if __name__ == "__main__":
    unittest.main()
