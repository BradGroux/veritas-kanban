#!/usr/bin/env python3
"""Build a locked native release, licenses, checksums, and a minimal OCI context."""

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SUPPORTED = (
    "aarch64-apple-darwin",
    "x86_64-apple-darwin",
    "aarch64-unknown-linux-musl",
    "x86_64-unknown-linux-musl",
)
WASM = "wasm32-unknown-unknown"
CARGO = ("cargo",)
# Text that only test builds contain. The release inspector checks the same list.
TEST_ONLY = (b"VERITAS_SYNTHETIC", b"fixture-v1")
CARGO_FLAGS = ("--locked", "--offline")
NOTICE_NAMES = ("COPYING", "COPYRIGHT", "LICENSE", "NOTICE", "UNLICENSE")


def run(*args, env=None):
    return subprocess.check_output(args, cwd=ROOT, env=env, text=True).strip()


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def source_identity(allow_dirty):
    revision = run("git", "rev-parse", "HEAD")
    dirty = bool(run("git", "status", "--porcelain"))
    if dirty and not allow_dirty:
        raise SystemExit("Package a clean, reviewed revision, or use --allow-dirty for a rehearsal.")
    return revision, dirty, int(run("git", "show", "-s", "--format=%ct", revision))


def build(target, package, env):
    subprocess.run(
        (*CARGO, "build", *CARGO_FLAGS, "--release", "--target", target, "-p", package),
        cwd=ROOT,
        env=env,
        check=True,
    )


def cargo_metadata(target=None):
    flags = ("--filter-platform", target) if target else ("--no-deps",)
    return json.loads(run(*CARGO, "metadata", *CARGO_FLAGS, "--format-version", "1", *flags))


def dependency_packages(builds):
    packages = {}
    for target, package in builds:
        graph = run(
            *CARGO, "tree", *CARGO_FLAGS, "--target", target, "-p", package,
            "--edges", "normal,build", "--prefix", "none", "--format", "{p}",
        )
        selected = set(re.findall(r"(?m)^(\S+) v(\S+)", graph))
        lookup = {(p["name"], p["version"]): p for p in cargo_metadata(target)["packages"]}
        if selected - lookup.keys():
            raise SystemExit("Could not match every Cargo dependency to its metadata.")
        for key in selected:
            if lookup[key]["source"]:
                packages[key] = lookup[key]
    return packages


def package_notices(builds, dest, sysroot):
    dest.mkdir()
    shutil.copyfile(ROOT / "standalone" / "LUCIDE-LICENSE", dest / "Lucide-LICENSE")
    rust_docs = sysroot / "share" / "doc" / "rust"
    shutil.copytree(rust_docs / "licenses", dest / "Rust" / "licenses")
    shutil.copyfile(rust_docs / "COPYRIGHT-library.html", dest / "Rust" / "COPYRIGHT-library.html")

    inventory = []
    packages = dependency_packages(builds)
    for (name, version), package in sorted(packages.items()):
        source = Path(package["manifest_path"]).parent
        directory = dest / f"{name}-{version}"
        directory.mkdir()
        notices = [
            path for path in source.iterdir()
            if path.is_file() and path.name.upper().startswith(NOTICE_NAMES)
        ]
        if package["license_file"]:
            notices.append(source / package["license_file"])
        if not notices and (name, version) == ("alloc-stdlib", "0.2.4"):
            # This release's crate omits the upstream notice. Preserve the license
            # from the exact commit identified by its .cargo_vcs_info.json.
            provenance = json.loads((source / ".cargo_vcs_info.json").read_text())
            if provenance["git"]["sha1"] == "ae42d22078b98549e987d2f03d12df7b984fde47":
                notices = [HERE / "notices" / "alloc-stdlib-0.2.4-LICENSE"]
        if not notices and name == "uuid-rng-internal":
            sibling = Path(packages[("uuid", version)]["manifest_path"]).parent
            rng_commit = json.loads((source / ".cargo_vcs_info.json").read_text())["git"]
            uuid_commit = json.loads((sibling / ".cargo_vcs_info.json").read_text())["git"]
            if rng_commit == uuid_commit:
                notices = sorted(sibling.glob("LICENSE*"))
        if not notices:
            raise SystemExit(f"Missing upstream license text for {name} {version}.")
        for notice in sorted(set(notices)):
            shutil.copyfile(notice, directory / notice.name)
        if name == "libsqlite3-sys":
            with (source / "sqlite3" / "sqlite3.c").open() as amalgamation:
                header = "".join(next(amalgamation) for _ in range(45))
            if "This file is an amalgamation" not in header:
                raise SystemExit("Verify the bundled SQLite notice.")
            (directory / "SQLite-NOTICE").write_text(
                "SQLite is dedicated to the public domain. See https://sqlite.org/copyright.html.\n\n"
                + header
            )
        inventory.append({
            "name": name,
            "version": version,
            "license": package["license"],
            "notices": sorted(path.name for path in directory.iterdir()),
        })
    (dest / "cargo-dependencies.json").write_text(json.dumps(inventory, indent=2) + "\n")


def write_archive(staging, output, epoch):
    with output.open("xb") as raw:
        with gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=epoch) as compressed:
            with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as archive:
                for path in sorted(staging.rglob("*")):
                    if path.is_file():
                        info = archive.gettarinfo(str(path), arcname=path.relative_to(staging))
                        info.mode = 0o755 if path.name == "vk" else 0o644
                        info.mtime = epoch
                        info.uid = info.gid = 0
                        info.uname = info.gname = ""
                        with path.open("rb") as stream:
                            archive.addfile(info, stream)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, choices=SUPPORTED)
    parser.add_argument("--output", type=Path, required=True, help="New output directory")
    parser.add_argument("--allow-dirty", action="store_true", help="Label a local rehearsal")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Choose a new output directory.")

    pin = re.search(r'channel\s*=\s*"([^"]+)"', (ROOT / "rust-toolchain.toml").read_text())[1]
    compiler = run("rustc", "--version", "--verbose")
    if f"release: {pin}" not in compiler.splitlines():
        raise SystemExit(f"Use the pinned Rust compiler {pin}.")
    revision, dirty, epoch = source_identity(args.allow_dirty)
    sysroot = Path(run("rustc", "--print", "sysroot"))
    env = dict(os.environ, SOURCE_DATE_EPOCH=str(epoch))
    # rust-objcopy from a directly invoked macOS toolchain may need the
    # compiler's LLVM library even if no rustup shim is in the search path.
    if sys.platform == "darwin" and (sysroot / "lib/libLLVM.dylib").is_file():
        search = [str(sysroot / "lib"), env.get("DYLD_LIBRARY_PATH")]
        env["DYLD_LIBRARY_PATH"] = os.pathsep.join(filter(None, search))
    targets = cargo_metadata()
    # A shared target directory can retain a different checkout's build
    # script even when Cargo sees newer source files in the previous tree.
    # Keep clean packages separate by source and compiler, including WASM.
    cache = Path(targets["target_directory"]) / "veritas-archives"
    toolchain = hashlib.sha256(compiler.encode()).hexdigest()[:16]
    artifacts = cache / ("rehearsal" if dirty else revision) / toolchain
    env["CARGO_TARGET_DIR"] = str(artifacts)
    env["CARGO_BUILD_BUILD_DIR"] = str(artifacts)

    builds = [(WASM, "veritas-browser"), (args.target, "veritas-cli")]
    subprocess.run(
        ("sh", "scripts/build-personal-wasm.sh"), cwd=ROOT,
        env=dict(env, CARGO_NET_OFFLINE="true"), check=True,
    )
    wasm = artifacts / WASM / "release" / "veritas_browser.wasm"
    build(*builds[1], dict(env, VERITAS_PERSONAL_WASM=str(wasm)))
    if not dirty and source_identity(False)[0] != revision:
        raise SystemExit("The reviewed revision changed during packaging.")
    vk = artifacts / args.target / "release" / "vk"
    version = next(item["version"] for item in targets["packages"] if item["name"] == "veritas-cli")
    if any(mark in vk.read_bytes() for mark in TEST_ONLY):
        raise SystemExit("Test providers or fixture checks are in the release program.")

    args.output.mkdir()
    with tempfile.TemporaryDirectory(dir=args.output) as workspace:
        staging = Path(workspace)
        package = staging / "package"
        package.mkdir()
        shutil.copyfile(vk, package / "vk")
        shutil.copyfile(ROOT / "LICENSE", package / "LICENSE")
        shutil.copyfile(HERE / "RUNTIME.md", package / "RUNTIME.md")
        package_notices(builds, package / "notices", sysroot)
        manifest = {
            "component": "vk", "version": version, "target": args.target,
            "sourceRevision": revision, "dirtyRehearsal": dirty, "sourceDateEpoch": epoch,
            "rustc": compiler, "cargo": run("cargo", "--version"),
            "lockfileSha256": sha256(ROOT / "Cargo.lock"),
            "personalWasmSha256": sha256(wasm), "binarySha256": sha256(package / "vk"),
        }
        (package / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")

        if dirty:
            suffix = "-dirty-rehearsal"
        else:
            suffix = f"-{revision[:12]}"
        output = args.output / f"vk-{version}-{args.target}{suffix}.tar.gz"
        write_archive(package, output, epoch)
        output.with_suffix(output.suffix + ".sha256").write_text(f"{sha256(output)}  {output.name}\n")

        if args.target.endswith("-linux-musl"):
            data = staging / "data"
            data.mkdir()
            (data / ".volume").touch()
            dockerfile = (HERE / "Dockerfile").read_text().replace("@SOURCE_REVISION@", revision)
            dockerfile = dockerfile.replace("@BINARY_SHA256@", manifest["binarySha256"])
            dockerfile = dockerfile.replace("@DIRTY_REHEARSAL@", str(dirty).lower())
            (staging / "Dockerfile").write_text(dockerfile)
            for path in staging.rglob("*"):
                os.utime(path, (epoch, epoch))
            image = args.output / "oci-context"
            staging.rename(image)

    print(output.resolve())


if __name__ == "__main__":
    main()
