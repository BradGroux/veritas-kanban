"""Check that a Linux observation binds a local OCI image to the installed runtime."""

import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import tarfile

from inventory import require
from native_artifact import LINUX, check_environment

SHA = re.compile(r"[0-9a-f]{64}")
DIGEST = re.compile(r"sha256:([0-9a-f]{64})")
MANIFEST = {
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
}
INDEX = {
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
}
CONFIG = {
    "application/vnd.oci.image.config.v1+json",
    "application/vnd.docker.container.image.v1+json",
}
LAYERS = {
    "application/vnd.oci.image.layer.v1.tar",
    "application/vnd.oci.image.layer.v1.tar+gzip",
    "application/vnd.docker.image.rootfs.diff.tar.gzip",
}
MACHINE = {"arm64": "arm64", "aarch64": "arm64", "amd64": "amd64", "x86_64": "amd64"}
MAX_DOCUMENT = 256 * 1024
MAX_IMAGE = 512 * 1024 * 1024
VK = "/usr/local/bin/vk"
ABSENT = ["/bin/sh", "node", "python3"]


def fingerprint(value):
    return hashlib.sha256(json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    ).encode()).hexdigest()


def unique_fields(fields):
    result = dict(fields)
    require(len(result) == len(fields), "Duplicate OCI evidence field")
    return result


def private_path(root, value):
    require(isinstance(value, str) and value and not any(ord(c) < 32 for c in value),
            "Missing OCI evidence path")
    relative = Path(value)
    require(not relative.is_absolute() and relative.parts and ".." not in relative.parts,
            "OCI evidence path escapes the evidence directory")
    path = root
    for part in relative.parts:
        path = path / part
        require(not path.is_symlink(), "OCI evidence path uses a symlink")
    return path


def checked_document(path, expected=None):
    require(path.is_file() and path.stat().st_size <= MAX_DOCUMENT, "Missing or oversized OCI metadata")
    data = path.read_bytes()
    require(len(data) <= MAX_DOCUMENT, "Oversized OCI metadata")
    if expected is not None:
        require(hashlib.sha256(data).hexdigest() == expected, "OCI metadata digest changed")
    document = json.loads(data, object_pairs_hook=unique_fields)
    require(isinstance(document, dict), "Invalid OCI metadata object")
    return document


def descriptor(value, media_types):
    require(isinstance(value, dict) and value.get("mediaType") in media_types,
            "Unexpected OCI descriptor type")
    content, size = value.get("digest"), value.get("size")
    match = DIGEST.fullmatch(content) if isinstance(content, str) else None
    require(match and type(size) is int and 0 < size <= MAX_IMAGE and not value.get("urls"),
            "Invalid or remote OCI descriptor")
    return match[1], size


def blob(layout, value, media_types):
    content, size = descriptor(value, media_types)
    path = private_path(layout, f"blobs/sha256/{content}")
    require(path.is_file() and path.stat().st_size == size, "OCI image blob is missing or has changed size")
    return path, content, size


def statements(index):
    require(index.get("schemaVersion") == 2 and isinstance(index.get("manifests"), list)
            and 0 < len(index["manifests"]) <= 32, "Invalid OCI image index")
    return index["manifests"]


def matching_manifest(layout, image_digest):
    require(checked_document(private_path(layout, "oci-layout")).get("imageLayoutVersion") == "1.0.0",
            "Expected an OCI image layout")
    index = checked_document(private_path(layout, "index.json"))
    found = []
    visited = set()

    def traverse(items, ancestors):
        require(len(ancestors) <= 4 and len(visited) <= 64, "OCI image index is too complex")
        for item in items:
            require(isinstance(item, dict), "Invalid OCI index entry")
            if item.get("mediaType") in INDEX:
                path, checksum, _ = blob(layout, item, INDEX)
                require(checksum not in visited and len(visited) < 64, "Repeated OCI image index")
                visited.add(checksum)
                traverse(statements(checked_document(path, checksum)), (*ancestors, item["digest"]))
            elif item.get("digest") == image_digest:
                found.append((item, ancestors))

    traverse(statements(index), ())
    require(len(found) == 1, "OCI index does not identify exactly one selected image")
    path, checksum, _ = blob(layout, found[0][0], MANIFEST)
    return checked_document(path, checksum), found[0][1]


class LayerBytes:
    def __init__(self, stream, limit):
        self.stream = stream
        self.limit = limit
        self.size = 0
        self.hash = hashlib.sha256()

    def read(self, size):
        data = self.stream.read(size)
        self.size += len(data)
        require(self.size <= self.limit, "Uncompressed OCI layer exceeds the local verification limit")
        self.hash.update(data)
        return data


def image_layers(layout, layers, diffs, archive):
    stored_total = uncompressed_total = members = 0
    files = set()
    executable_found = False
    for layer, diff in zip(layers, diffs, strict=True):
        path, layer_hash, size = blob(layout, layer, LAYERS)
        stored_total += size
        require(stored_total <= MAX_IMAGE, "OCI image exceeds the local verification limit")
        with path.open("rb") as payload:
            require(hashlib.file_digest(payload, "sha256").hexdigest() == layer_hash,
                    "OCI image layer digest changed")
        opener = gzip.open if layer["mediaType"].endswith("gzip") else Path.open
        with opener(path, "rb") as payload:
            measured = LayerBytes(payload, MAX_IMAGE - uncompressed_total)
            try:
                with tarfile.open(fileobj=measured, mode="r|") as entries:
                    for entry in entries:
                        members += 1
                        require(members <= 32_768, "OCI filesystem has too many members")
                        member = PurePosixPath(entry.name)
                        name = member.as_posix()
                        require(not member.is_absolute() and ".." not in member.parts
                                and not any(part.startswith(".wh.") for part in member.parts),
                                "OCI filesystem member is not a safe scratch-image path")
                        if entry.isdir():
                            require(name not in files and
                                    (name in {".", "data", "usr", "usr/local", "usr/local/bin", "usr/share", "usr/share/veritas"}
                                     or name.startswith("usr/share/veritas/notices")),
                                    "Unexpected OCI filesystem directory")
                            continue
                        require(entry.isfile() and not entry.issparse() and name not in files,
                                "Unexpected or duplicate OCI filesystem member")
                        files.add(name)
                        if name == VK.lstrip("/"):
                            require(entry.mode == 0o755, "OCI runtime executable has the wrong mode")
                            with entries.extractfile(entry) as installed:
                                # tarfile's streaming file does not implement readinto.
                                actual = hashlib.sha256()
                                for chunk in iter(lambda: installed.read(1 << 20), b""):
                                    actual.update(chunk)
                            require(actual.hexdigest() == archive["binarySha256"],
                                    "OCI filesystem executable differs from the native archive")
                            executable_found = True
                        elif name == "data/.volume":
                            require(entry.size == 0 and entry.uid == entry.gid == 10001
                                    and entry.mode == 0o750, "Invalid OCI volume marker")
                        else:
                            require(name in {"usr/share/veritas/LICENSE", "usr/share/veritas/RUNTIME.md",
                                             "usr/share/veritas/manifest.json"}
                                    or name.startswith("usr/share/veritas/notices/"),
                                    "Unexpected executable or data in the scratch OCI image")
                while measured.read(1 << 20):
                    pass
            except (tarfile.TarError, OSError, EOFError) as error:
                raise ValueError("Unreadable OCI filesystem layer") from error
            require("sha256:" + measured.hash.hexdigest() == diff, "Uncompressed OCI filesystem digest changed")
            uncompressed_total += measured.size
    require(executable_found, "OCI filesystem does not contain the native runtime")


def image_config(layout, image_digest, archive):
    image, ancestors = matching_manifest(layout, image_digest)
    require(image.get("schemaVersion") == 2, "Invalid OCI image manifest")
    path, checksum, _ = blob(layout, image.get("config"), CONFIG)
    config = checked_document(path, checksum)
    architecture = MACHINE[archive["target"].split("-")[0]]
    require(config.get("os") == "linux" and config.get("architecture") == architecture,
            "OCI image architecture does not match the Linux archive")
    application = config.get("config")
    require(isinstance(application, dict)
            and application.get("User") == "10001:10001"
            and application.get("Entrypoint") == [VK]
            and application.get("Cmd") == ["serve", "--task-preview", "--container", "--data", "/data/workspace"],
            "OCI image must launch the non-root native runtime")
    labels = application.get("Labels")
    require(isinstance(labels, dict)
            and labels.get("io.veritas.vk.dirty-rehearsal") == "false"
            and labels.get("org.opencontainers.image.revision") == archive["sourceRevision"]
            and labels.get("io.veritas.vk.sha256") == archive["binarySha256"],
            "OCI labels do not identify the reviewed native archive")
    rootfs, layers = config.get("rootfs"), image.get("layers")
    require(isinstance(rootfs, dict) and rootfs.get("type") == "layers"
            and isinstance(rootfs.get("diff_ids"), list) and isinstance(layers, list)
            and 0 < len(layers) == len(rootfs["diff_ids"]) <= 32
            and all(isinstance(digest, str) and DIGEST.fullmatch(digest) for digest in rootfs["diff_ids"]),
            "Missing OCI filesystem layers")
    image_layers(layout, layers, rootfs["diff_ids"], archive)
    return "sha256:" + checksum, architecture, (*ancestors, image_digest)


def check_runtime(runtime, config_id, architecture, archive, image_chain):
    require(isinstance(runtime, dict), "Missing installed OCI runtime evidence")
    # Older daemons report the config digest. Newer daemons may return
    # the manifest or an enclosing index, which alone cannot identify a platform.
    identity = runtime.get("imageId")
    require(identity == config_id or identity in image_chain, "Unrelated OCI image identity")
    if identity != config_id or "platformManifests" in runtime:
        require(runtime.get("platformManifests") == [image_chain[-1]] * 3,
                "Each container must run the selected platform manifest")
    require(runtime.get("restartedImageId") == identity and runtime.get("restoredImageId") == identity,
            "Running, reopened or restored container came from a different OCI configuration")
    daemon = runtime.get("daemonPlatform")
    require(isinstance(daemon, str) and daemon.startswith("linux/")
            and MACHINE.get(daemon.removeprefix("linux/")) == architecture,
            "Container proof needs a matching Linux daemon architecture")
    require(runtime.get("binarySha256") == archive["binarySha256"]
            and runtime.get("wasmSha256") == archive["personalWasmSha256"],
            "Installed executable or HTTP-served WebAssembly differs from the archive")
    require(runtime.get("user") == "10001:10001" and runtime.get("readOnlyRootfs") is True
            and runtime.get("publishedHost") == "127.0.0.1"
            and runtime.get("health") == {"status": "ok", "version": archive["version"]}
            and type(runtime.get("healthCommandExit")) is int and runtime["healthCommandExit"] == 0 and runtime.get("workerActions") == ["checklist.open"]
            and runtime.get("missingPrograms") == ABSENT and runtime.get("authorityDenials") == 20,
            "Missing non-root, Node-free, health, worker or local authority checks")
    for before, after in (("backupSha256", ("backupVerifySha256", "restoreArchiveSha256")),
                          ("savedTaskSha256", ("reopenedTaskSha256", "restoredTaskSha256"))):
        value = runtime.get(before)
        require(isinstance(value, str) and SHA.fullmatch(value)
                and all(runtime.get(field) == value for field in after),
                "Container backup, verification, restart or restore effects disagree")
    require(runtime.get("restoredOldLoginStatus") == 403 and runtime.get("shutdownExitCodes") == [0, 0, 0]
            and all(type(code) is int for code in runtime["shutdownExitCodes"])
            and runtime.get("disposableVolumeRemoved") is True,
            "Missing locked restore, clean shutdown or fixture cleanup")


def check_container_observation(observation, environment, native_archive_manifest, root):
    """Return the OCI manifest digest after validating the bound local receipt."""
    archive = native_archive_manifest
    target = archive["target"]
    require(target in LINUX and archive.get("dirtyRehearsal") is False, "Expected a clean Linux archive")
    check_environment(target, environment)
    binding = observation.get("container")
    require(isinstance(binding, dict), "Missing installed OCI evidence binding")
    checksum = binding.get("sha256")
    require(isinstance(checksum, str) and SHA.fullmatch(checksum), "Missing OCI receipt digest")
    receipt = checked_document(private_path(root, binding.get("file")), checksum)
    require(receipt.get("schema") == "veritas-native-oci/v1"
            and receipt.get("revision") == archive["sourceRevision"] and receipt.get("target") == target,
            "OCI receipt belongs to a different revision or target")
    for field in ("artifactSha256", "environmentSha256"):
        value = receipt.get(field)
        require(isinstance(value, str) and SHA.fullmatch(value) and value == observation.get(field),
                f"OCI receipt is disconnected from {field}")
    require(receipt["environmentSha256"] == fingerprint(environment)
            and isinstance(receipt.get("checkedAt"), str)
            and receipt["checkedAt"] and receipt["checkedAt"] == observation.get("checkedAt"),
            "OCI receipt is disconnected from the checked environment or timestamp")
    image_digest = receipt.get("imageDigest")
    require(isinstance(image_digest, str) and DIGEST.fullmatch(image_digest), "Missing OCI image digest")
    layout = private_path(root, receipt.get("ociLayout"))
    require(layout.is_dir(), "Missing local OCI layout")
    config_id, architecture, image_chain = image_config(layout, image_digest, archive)
    check_runtime(receipt.get("runtime"), config_id, architecture, archive, image_chain)
    return image_digest
