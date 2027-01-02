"""Inspect the native packages in place. Never extract or execute evidence."""
import hashlib
import json
import re
import tarfile
import tomllib
from pathlib import Path, PurePosixPath

from inventory import require

ROOT = Path(__file__).resolve().parents[2]
TARGETS = {
    "aarch64-apple-darwin": ("macos", "arm64"),
    "x86_64-apple-darwin": ("macos", "x86_64"),
    "aarch64-unknown-linux-musl": ("linux", "arm64"),
    "x86_64-unknown-linux-musl": ("linux", "x86_64"),
}
LINUX = {key for key, (platform, _) in TARGETS.items() if platform == "linux"}
PACKAGE_SOURCES = {
    "LICENSE": "LICENSE",
    "RUNTIME.md": "packaging/native/RUNTIME.md",
    "notices/Lucide-LICENSE": "standalone/LUCIDE-LICENSE",
}
UPDATE_CASE = "issue:2626/rust:3"
HOST_CASES = {
    "issue:2608/rust:2", "issue:2623/rust:2",
    "issue:2626/rust:1", UPDATE_CASE, "issue:2630/rust:2",
}
CONTAINER_CASE = "issue:2626/rust:2"


def check_environment(target, environment):
    system, arch = TARGETS[target]
    machine = environment["architecture"].lower()
    aliases = {"arm64": {"arm64", "aarch64"}, "x86_64": {"x86_64", "amd64"}}
    require(environment["platform"].lower() == system and machine in aliases[arch],
            f"{target}: native observation has the wrong platform or architecture")


def check_host_report(report, target, candidate):
    require(isinstance(report, dict) and report.get("target") == target and
            report.get("mode") == "update" and report.get("candidate") == candidate,
            f"{target}: missing update or mismatched candidate")
    check_environment(target, {"platform": str(report.get("platform")), "architecture": str(report.get("machine"))})
    previous = report.get("previous")
    require(isinstance(previous, dict) and previous.get("target") == target and
            previous.get("component") == "vk" and previous.get("version") == "7.0.0" and
            previous.get("dirtyRehearsal") is False and
            all(isinstance(previous.get(key), str) and re.fullmatch(f"[0-9a-f]{{{length}}}", previous[key])
                and previous[key] != candidate[key] for key, length in
                (("archiveSha256", 64), ("binarySha256", 64), ("sourceRevision", 40))),
            f"{target}: missing distinct previous package")
    require(all(report.get(key) is True for key in
                ("emptyPath", "cleanInstall", "workerExecuted", "scheduledOnce", "rollbackLocked")),
            f"{target}: incomplete installation or update")
    plan = report.get("rollback")
    require(isinstance(plan, dict) and isinstance(plan.get("planSha256"), str) and
            re.fullmatch("[0-9a-f]{64}", plan["planSha256"]) and
            all(type(plan.get(key)) is int and plan[key] > 0 for key in ("before", "after", "unreviewed")) and
            plan["after"] == plan["before"] + 1, f"{target}: missing rollback change")


def binary_target(header, target):
    system, arch = TARGETS[target]
    if system == "linux":
        return (header[:6] == b"\x7fELF\x02\x01" and
                int.from_bytes(header[18:20], "little") == (183 if arch == "arm64" else 62))
    return (header[:4] == b"\xcf\xfa\xed\xfe" and
            int.from_bytes(header[4:8], "little") == (0x0100000C if arch == "arm64" else 0x01000007))


# Text that only test builds of vk contain.
TEST_ONLY = (b"VERITAS_SYNTHETIC", b"fixture-v1")


def inspect_archive(path, target, revision, checked_members, source=ROOT):
    required = {"manifest.json", "vk", *PACKAGE_SOURCES,
                "notices/Rust/COPYRIGHT-library.html", "notices/cargo-dependencies.json"}
    names = set()
    total = 0
    try:
        with tarfile.open(path, "r|gz") as archive:
            for entry in archive:
                name = entry.name
                total += entry.size
                require(len(names) < 10000 and total <= 512 * 1024 * 1024 and
                        entry.isfile() and 0 < entry.size and name not in names and
                        str(PurePosixPath(name)) == name and ".." not in PurePosixPath(name).parts and
                        (name in required or name.startswith("notices/")),
                        f"{target}: invalid or repeated native package member")
                names.add(name)
                if name == "vk":
                    require(entry.mode == 0o755, f"{target}: missing executable permissions")
                    stream = archive.extractfile(entry)
                    header = stream.read(64)
                    require(binary_target(header, target), f"{target}: wrong executable architecture")
                    value = hashlib.sha256(header)
                    tail = header
                    for chunk in iter(lambda: stream.read(1048576), b""):
                        value.update(chunk)
                        require(not any(mark in tail + chunk for mark in TEST_ONLY),
                                f"{target}: test providers or fixture checks in the package")
                        tail = chunk[-64:]
                    binary_hash = value.hexdigest()
                elif name in PACKAGE_SOURCES:
                    expected = (source / PACKAGE_SOURCES[name]).read_bytes()
                    require(entry.size == len(expected) and archive.extractfile(entry).read() == expected,
                            f"{target}: {name} differs from the reviewed source")
                elif name in {"manifest.json", "notices/cargo-dependencies.json"}:
                    require(entry.size <= 4 * 1024 * 1024, f"{target}: oversized package metadata")
                    data = json.loads(archive.extractfile(entry).read(), object_pairs_hook=checked_members)
                    if name == "manifest.json":
                        manifest = data
                    else:
                        inventory = data
    except (tarfile.TarError, EOFError, OSError) as error:
        raise ValueError(f"{target}: unreadable native package") from error

    require(required <= names and any(n.startswith("notices/Rust/licenses/") for n in names),
            f"{target}: missing native files or license notices")
    lock = (source / "Cargo.lock").read_bytes()
    pin = tomllib.loads((source / "rust-toolchain.toml").read_text())["toolchain"]["channel"]
    require(manifest["sourceRevision"] == revision and manifest["dirtyRehearsal"] is False and
            manifest["component"] == "vk" and manifest["version"] == "7.0.0" and
            manifest["target"] == target and manifest["binarySha256"] == binary_hash and
            manifest["lockfileSha256"] == hashlib.sha256(lock).hexdigest() and
            f"release: {pin}" in manifest["rustc"].splitlines() and
            re.fullmatch("[0-9a-f]{64}", manifest["personalWasmSha256"]),
            f"{target}: dirty, mismatched or stale native package")
    locked = {(item["name"], item["version"]) for item in tomllib.loads(lock.decode())["package"]}
    listed = set()
    require(isinstance(inventory, list) and inventory, f"{target}: empty dependency notices")
    for item in inventory:
        key = item["name"], item["version"]
        files = item["notices"]
        require(key in locked and key not in listed and isinstance(files, list) and files and
                len(set(files)) == len(files) and all(
                    "/" not in filename and f"notices/{key[0]}-{key[1]}/{filename}" in names
                    for filename in files), f"{target}: incomplete or unknown dependency notice")
        listed.add(key)
    require(any(name == "libsqlite3-sys" for name, _ in listed), f"{target}: missing SQLite notices")
    return manifest
