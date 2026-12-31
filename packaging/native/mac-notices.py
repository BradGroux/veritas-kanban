"""Collect notices for both static Rust libraries inside a universal Mac app."""
import argparse
import json
from pathlib import Path
import shutil
import tomllib

from package import ROOT, SUPPORTED, package_notices, run, sha256


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Use a new Resources/Notices directory")
    pin = tomllib.loads((ROOT / "rust-toolchain.toml").read_text())["toolchain"]["channel"]
    if "release: " + pin not in run("rustc", "--version", "--verbose").splitlines():
        parser.error(f"Use the pinned Rust toolchain {pin}")
    targets = [target for target in SUPPORTED if target.endswith("-apple-darwin")]
    builds = [(target, "veritas-mac-bridge") for target in targets]
    package_notices(builds, args.output, Path(run("rustc", "--print", "sysroot")))
    shutil.copyfile(ROOT / "LICENSE", args.output / "VERITAS-LICENSE")
    inventory = args.output / "cargo-dependencies.json"
    record = {
        "targets": targets,
        "revision": run("git", "rev-parse", "HEAD"),
        "rust": pin,
        "lockfileSha256": sha256(ROOT / "Cargo.lock"),
        "inventorySha256": sha256(inventory),
    }
    (args.output / "rust-build.json").write_text(json.dumps(record, indent=2) + "\n")


if __name__ == "__main__":
    main()
