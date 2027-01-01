"""Bound local evidence checks with fabricated OCI metadata and no running service."""

import copy
import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

from oci import ABSENT, VK, check_container_observation, fingerprint

CHECKED = "2026-12-31T19:30:00Z"


def write_json(path, data):
    data = json.dumps(data).encode()
    path.write_bytes(data)
    return hashlib.sha256(data).hexdigest()


def make_container_fixture(root, observation, native_archive_manifest, *, layer_binary=None, marker=b""):
    """Create synthetic runtime evidence and return its relative digest binding."""
    archive = native_archive_manifest
    target = archive["target"]
    stage = root / ("oci-" + target.replace("_", "-"))
    stage.mkdir()
    layout = stage / "layout"
    blobs = layout / "blobs" / "sha256"
    blobs.mkdir(parents=True)
    write_json(layout / "oci-layout", {"imageLayoutVersion": "1.0.0"})

    def store(content, media_type):
        checksum = hashlib.sha256(content).hexdigest()
        (blobs / checksum).write_bytes(content)
        return {"mediaType": media_type, "size": len(content), "digest": "sha256:" + checksum}

    arch = "arm64" if target.startswith("aarch64") else "amd64"
    binary = b"\x7fELF\x02\x01" + bytes(12) + (183 if arch == "arm64" else 62).to_bytes(2, "little")
    if layer_binary is not None:
        binary = layer_binary
    with io.BytesIO() as buffer:
        with tarfile.open(fileobj=buffer, mode="w") as output:
            volume = tarfile.TarInfo("data/.volume")
            volume.mode = 0o750
            volume.uid = volume.gid = 10001
            volume.size = len(marker)
            output.addfile(volume, io.BytesIO(marker))
            member = tarfile.TarInfo(VK.lstrip("/"))
            member.size = len(binary)
            member.mode = 0o755
            output.addfile(member, io.BytesIO(binary))
        raw = buffer.getvalue()
    diff = "sha256:" + hashlib.sha256(raw).hexdigest()
    layer = store(gzip.compress(raw, mtime=0), "application/vnd.oci.image.layer.v1.tar+gzip")
    config = store(json.dumps({
        "architecture": arch, "os": "linux",
        "rootfs": {"type": "layers", "diff_ids": [diff]},
        "config": {"User": "10001:10001", "Entrypoint": [VK],
                   "Cmd": ["serve", "--task-preview", "--container", "--data", "/data/workspace"],
                   "Labels": {"org.opencontainers.image.revision": archive["sourceRevision"],
                              "io.veritas.vk.dirty-rehearsal": "false",
                              "io.veritas.vk.sha256": archive["binarySha256"]}},
    }).encode(), "application/vnd.oci.image.config.v1+json")
    image = store(json.dumps({
        "schemaVersion": 2, "config": config, "layers": [layer],
    }).encode(), "application/vnd.oci.image.manifest.v1+json")
    write_json(layout / "index.json", {"schemaVersion": 2, "manifests": [image]})
    receipt = stage / "runtime.json"
    checksum = write_json(receipt, {
        "schema": "veritas-native-oci/v1",
        "revision": archive["sourceRevision"],
        "target": target, "checkedAt": observation["checkedAt"],
        "artifactSha256": observation["artifactSha256"], "environmentSha256": observation["environmentSha256"],
        "ociLayout": layout.relative_to(root).as_posix(), "imageDigest": image["digest"],
        "runtime": {
            "imageId": config["digest"], "restartedImageId": config["digest"],
            "restoredImageId": config["digest"], "daemonPlatform": f"linux/{arch}",
            "binarySha256": archive["binarySha256"], "wasmSha256": archive["personalWasmSha256"],
            "user": "10001:10001", "readOnlyRootfs": True, "publishedHost": "127.0.0.1",
            "health": {"status": "ok", "version": archive["version"]}, "healthCommandExit": 0,
            "workerActions": ["checklist.open"], "missingPrograms": ABSENT, "authorityDenials": 20,
            "backupSha256": "7" * 64, "backupVerifySha256": "7" * 64, "restoreArchiveSha256": "7" * 64,
            "savedTaskSha256": "8" * 64, "reopenedTaskSha256": "8" * 64, "restoredTaskSha256": "8" * 64,
            "restoredOldLoginStatus": 403, "shutdownExitCodes": [0, 0, 0], "disposableVolumeRemoved": True,
        },
    })
    return {"file": receipt.relative_to(root).as_posix(), "sha256": checksum}


def binary_digest(machine):
    fixture = b"\x7fELF\x02\x01" + bytes(12) + machine.to_bytes(2, "little")
    return hashlib.sha256(fixture).hexdigest()


class OCI(unittest.TestCase):
    def setUp(self):
        stage = tempfile.TemporaryDirectory()
        self.addCleanup(stage.cleanup)
        self.root = Path(stage.name)
        self.archive = {
            "target": "aarch64-unknown-linux-musl", "sourceRevision": "1" * 40,
            "binarySha256": binary_digest(183), "personalWasmSha256": "3" * 64,
            "version": "7.0.0", "dirtyRehearsal": False,
        }
        self.env = {
            "id": "arm-fixture", "platform": "linux", "architecture": "aarch64",
            "runtime": "fake environment", "details": "synthetic verifier test",
        }
        self.observation = {
            "artifactSha256": "4" * 64, "environmentSha256": fingerprint(self.env), "checkedAt": CHECKED,
        }
        self.observation["container"] = make_container_fixture(self.root, self.observation, self.archive)
        self.receipt = self.root / self.observation["container"]["file"]
        self.original = json.loads(self.receipt.read_bytes())

    def check(self):
        return check_container_observation(self.observation, self.env, self.archive, self.root)

    def mutate(self, field, value, *, runtime=False):
        receipt = copy.deepcopy(self.original)
        (receipt["runtime"] if runtime else receipt)[field] = value
        self.observation["container"]["sha256"] = write_json(self.receipt, receipt)

    def test_complete_bound_observation(self):
        self.assertEqual(self.check(), self.original["imageDigest"])
        other = {**self.archive, "target": "x86_64-unknown-linux-musl", "binarySha256": binary_digest(62)}
        env = {**self.env, "architecture": "amd64"}
        obs = {**self.observation, "environmentSha256": fingerprint(env)}
        obs["container"] = make_container_fixture(self.root, obs, other)
        self.assertNotEqual(self.check(), check_container_observation(obs, env, other, self.root))

    def test_fail_closed_for_receipt_artifact_environment_and_timestamp(self):
        for field, bad in (("artifactSha256", "5" * 64), ("environmentSha256", "6" * 64),
                           ("checkedAt", "2026-12-31T19:31:00Z"), ("revision", "8" * 40),
                           ("imageDigest", "sha256:" + "9" * 64), ("ociLayout", "../outside")):
            with self.subTest(field=field):
                self.mutate(field, bad)
                with self.assertRaises(ValueError):
                    self.check()
        self.observation.pop("container")
        with self.assertRaisesRegex(ValueError, "binding"):
            self.check()

    def test_index_id_requires_the_selected_platform_on_every_start(self):
        layout = self.root / self.original["ociLayout"]
        index = layout / "index.json"
        nested = index.read_bytes()
        checksum = hashlib.sha256(nested).hexdigest()
        (layout / "blobs" / "sha256" / checksum).write_bytes(nested)
        identity = "sha256:" + checksum
        write_json(index, {"schemaVersion": 2, "manifests": [{
            "mediaType": "application/vnd.oci.image.index.v1+json",
            "size": len(nested), "digest": identity,
        }]})
        runtime = self.original["runtime"]
        runtime.update(imageId=identity, restartedImageId=identity, restoredImageId=identity)
        manifest = self.original["imageDigest"]
        self.mutate("platformManifests", [manifest] * 3, runtime=True)
        self.assertEqual(self.check(), manifest)
        for values in (None, [manifest] * 2, [manifest, identity, manifest]):
            self.mutate("platformManifests", values, runtime=True)
            with self.assertRaisesRegex(ValueError, "selected platform"):
                self.check()
        other = "sha256:" + "f" * 64
        runtime.update(imageId=other, restartedImageId=other, restoredImageId=other)
        self.mutate("platformManifests", [manifest] * 3, runtime=True)
        with self.assertRaisesRegex(ValueError, "Unrelated OCI"):
            self.check()

    def test_runtime_negatives(self):
        for field, bad in (
            ("imageId", "sha256:" + "a" * 64), ("restartedImageId", None), ("restoredImageId", None),
            ("binarySha256", "a" * 64), ("wasmSha256", "a" * 64), ("daemonPlatform", "linux/amd64"),
            ("user", "root"), ("readOnlyRootfs", False), ("publishedHost", "0.0.0.0"),
            ("workerActions", []), ("missingPrograms", []), ("healthCommandExit", True),
            ("backupVerifySha256", "a" * 64), ("restoreArchiveSha256", "a" * 64),
            ("restoredTaskSha256", "a" * 64), ("restoredOldLoginStatus", 200),
            ("shutdownExitCodes", [0, 137, 0]), ("disposableVolumeRemoved", False),
        ):
            with self.subTest(field=field):
                self.mutate(field, bad, runtime=True)
                with self.assertRaises(ValueError):
                    self.check()

    def test_matching_labels_cannot_hide_different_packaged_binary(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.observation["container"] = make_container_fixture(
                root, self.observation, self.archive, layer_binary=b"different executable",
            )
            with self.assertRaisesRegex(ValueError, "filesystem executable"):
                check_container_observation(self.observation, self.env, self.archive, root)

    def test_volume_marker_must_be_empty(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.observation["container"] = make_container_fixture(
                root, self.observation, self.archive, marker=b"unexpected",
            )
            with self.assertRaisesRegex(ValueError, "volume marker"):
                check_container_observation(self.observation, self.env, self.archive, root)

    def test_missing_modified_blob_and_symlink(self):
        layout = self.root / self.original["ociLayout"]
        blobs = layout / "blobs" / "sha256"
        config = self.original["runtime"]["imageId"].split(":")[1]
        manifest = self.original["imageDigest"].split(":")[1]
        layer, = set(blobs.iterdir()) - {blobs / config, blobs / manifest}
        raw = layer.read_bytes()
        layer.write_bytes(b"z" * len(raw))
        with self.assertRaisesRegex(ValueError, "digest changed"):
            self.check()
        layer.unlink()
        with self.assertRaisesRegex(ValueError, "blob is missing"):
            self.check()
        outside = self.root / "copy"
        outside.write_bytes(raw)
        layer.symlink_to(outside)
        with self.assertRaisesRegex(ValueError, "symlink"):
            self.check()


if __name__ == "__main__":
    unittest.main()
