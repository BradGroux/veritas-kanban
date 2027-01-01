"""Run the reviewed candidate's own checks on one disposable hosted machine."""
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
import time
import tomllib

TARGETS = {
    "macos-26": "aarch64-apple-darwin",
    "macos-26-intel": "x86_64-apple-darwin",
    "ubuntu-24.04": "x86_64-unknown-linux-musl",
    "ubuntu-24.04-arm": "aarch64-unknown-linux-musl",
}
ROOT = Path.cwd()
TEMP = Path(os.environ.get("RUNNER_TEMP", "/nonexistent"))
OUT = TEMP / "evidence"


def check(condition, reason):
    if not condition:
        raise ValueError(reason)


def run(*args, cwd=ROOT, output=None, env=None):
    print(time.strftime("%H:%M:%S UTC", time.gmtime()), *args[:2], flush=True)
    with (OUT / "commands.log").open("ab") as log:
        log.write((str(args) + "\n").encode())
        log.flush()
        if output:
            with output.open("xb") as file:
                subprocess.run(args, cwd=cwd, stdout=file, stderr=log, check=True, env=env)
        else:
            subprocess.run(args, cwd=cwd, stdout=log, stderr=subprocess.STDOUT, check=True, env=env)


def read(*args, cwd=ROOT):
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def record(name, data):
    (OUT / name).write_text(json.dumps(data, indent=2) + "\n")


def clean(revision, cwd=ROOT):
    check(read("git", "rev-parse", "HEAD", cwd=cwd) == revision and
          not read("git", "status", "--porcelain", cwd=cwd), "Candidate mismatch or dirty checkout")


def prepare(target):
    pin = tomllib.loads(Path("rust-toolchain.toml").read_text())["toolchain"]["channel"]
    os.environ.update(RUSTUP_TOOLCHAIN=pin, CARGO_BUILD_JOBS="2", PYTHONDONTWRITEBYTECODE="1")
    # Install licenses as well as the native and browser standard libraries.
    run("rustup", "toolchain", "install", pin, "--profile", "minimal", "--component", "rust-docs",
        "--target", target, "--target", "wasm32-unknown-unknown")
    if "linux" in target:
        run("sudo", "apt-get", "update")
        run("sudo", "apt-get", "install", "-y", "--no-install-recommends", "musl-tools")
        key = target.replace("-", "_")
        os.environ["CC_" + key] = "musl-gcc"
        os.environ["CARGO_TARGET_" + key.upper() + "_LINKER"] = "musl-gcc"
    run("cargo", "fetch", "--locked")


def package(cwd, revision, target, name):
    clean(revision, cwd)
    directory = OUT / name
    run("python3", "packaging/native/package.py", "--target", target, "--output", directory, cwd=cwd)
    archive, = directory.glob("*.tar.gz")
    checksum = digest(archive)
    check(Path(str(archive) + ".sha256").read_text().split() == [checksum, archive.name], "Bad archive")
    with tarfile.open(archive) as tar:
        manifest = json.load(tar.extractfile("manifest.json"))
        check(manifest["target"] == target and manifest["sourceRevision"] == revision and
              manifest["dirtyRehearsal"] is False, "Wrong build")
        if name == "candidate":
            binary = TEMP / "vk"
            binary.write_bytes(tar.extractfile("vk").read())
            check(digest(binary) == manifest["binarySha256"], "Bad binary")
            binary.chmod(0o700)
    record(name + ".json", manifest)
    return (archive, revision, checksum), manifest["personalWasmSha256"]


def image_digest(layout, arch):
    def entries(index):
        for item in json.loads(index.read_bytes())["manifests"]:
            if "index" in item["mediaType"]:
                yield from entries(layout / "blobs/sha256" / item["digest"].split(":")[1])
            elif item.get("platform", {}).get("architecture", arch) == arch:
                yield item["digest"]
    selected, = entries(layout / "index.json")
    return selected


def containers(target, candidate, wasm, previous_wasm):
    context = "vk-qualification"
    docker = ("docker", "--context", context)
    run("docker", "context", "create", context, "--docker", "host=unix:///var/run/docker.sock")
    images = []
    try:
        for name in ["previous", "candidate"]:
            tag = "vk-qualification:" + name
            run(*docker, "build", "--network=none", "--pull=false", "-t", tag, OUT / name / "oci-context")
            images.append(tag)
        old, new = images
        layout = OUT / "layout"
        layout.mkdir()
        saved = TEMP / "image.tar"
        run(*docker, "image", "save", new, output=saved)
        with tarfile.open(saved) as tar:
            tar.extractall(layout, filter="data")
        arch = "arm64" if target.startswith("aarch64") else "amd64"
        version = read(*docker, "version", "--format", "{{.Server.Version}}")
        record("linux-env.json", dict(id="linux-" + arch, platform="linux", architecture=platform.machine(),
                                     runtime="Docker " + version, details=platform.platform()))
        verify = ("python3", "packaging/native/verify-container.py", context)
        run(*verify, new, wasm, "--receipt", OUT / "receipt.json", "--evidence-root", OUT,
            "--oci-layout", layout, "--image-digest", image_digest(layout, arch),
            "--native-archive", candidate[0], "--environment", OUT / "linux-env.json",
            "--target", target, "--revision", candidate[1])
        run(*verify, old, previous_wasm, "--update-image", new)
    finally:
        try:
            if images:
                run(*docker, "image", "rm", *images)
        finally:
            run("docker", "context", "rm", context)


def idle():
    for _ in range(30):
        sample = read("top", "-l", "2", "-s", "2", "-n", "0")
        with (OUT / "idle.log").open("a") as log:
            print(time.time(), sample, file=log)
        if float(re.findall(r"([0-9.]+)% idle", sample)[-1]) >= 80:
            return
        time.sleep(2)
    raise RuntimeError("Runner did not become idle")


def load(folder, binary):
    env = dict(os.environ, VERITAS_CAPACITY_RAW="1")
    env.pop("VERITAS_TEST_NATIVE", None)
    for engine in ["node", "rust"]:
        if engine == "rust":
            env = dict(env, VERITAS_TEST_NATIVE=str(binary))
        for suite, test in [("team", "capacity.js"), ("planning", "planning-capacity.js")]:
            idle()
            run("node", "test/" + test, cwd=ROOT / "standalone", env=env,
                output=folder / f"{suite}-{engine}.jsonl")
        idle()
        run("node", "scripts/rust-reference/scale.mjs", binary if engine == "rust" else "--reference",
            env=env, output=folder / f"scale-{engine}.jsonl")
    run("node", "scripts/rust-release/capacity.mjs", folder, output=folder / "capacity.json")


def connections(folder, executable):
    for rate in ["1", "10", "100", "recovery"]:
        args = ["recovery-capacity.js"] if rate == "recovery" else ["connection-capacity.js", rate]
        idle()
        run("node", "standalone/test/" + args[0], *args[1:], env=dict(os.environ, VERITAS_CAPACITY_RAW="1"),
            output=folder / f"node-{rate}.json")
        idle()
        run("python3", "scripts/rust-reference/connection-capacity-native.py",
            executable, rate, folder / f"native-{rate}.json")
    run("python3", "scripts/rust-release/connection_evidence.py", folder, output=folder / "connections.json")


def measure(revision):
    run("npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund", cwd=ROOT / "standalone")
    build = TEMP / "build.jsonl"
    run("cargo", "test", "--locked", "--offline", "--release", "-p", "veritas-storage",
        "--lib", "--no-run", "--message-format=json", output=build)
    executable, = [entry["executable"] for entry in map(json.loads, build.read_text().splitlines())
                   if entry.get("executable") and entry["target"]["name"] == "veritas_storage"]
    storage = OUT / "connections/storage-test"
    storage.parent.mkdir()
    shutil.copy(executable, storage)
    (OUT / "load").mkdir()
    record("timing.json", dict(cpu=read("sysctl", "-n", "machdep.cpu.brand_string"),
                               memory=read("sysctl", "-n", "hw.memsize"), power=read("pmset", "-g", "custom"),
                               node=read("node", "--version"), nodeSha256=digest(Path(shutil.which("node"))),
                               storageSha256=digest(storage), vkSha256=digest(TEMP / "vk")))
    failures = []
    for trial, binary in [(load, TEMP / "vk"), (connections, storage)]:
        clean(revision)
        try:
            trial(OUT / trial.__name__, binary)
        except subprocess.CalledProcessError as error:
            failures.append(error)
    if failures:
        raise failures[0]


def main():
    os.umask(0o077)
    revision = os.environ["REVIEWED_REVISION"]
    label = os.environ["HOST_LABEL"]
    target = TARGETS[label]
    clean(revision)
    system = platform.system()
    machine = platform.machine().replace("arm64", "aarch64")
    check(target.startswith(machine + "-") and system == ("Linux" if "linux" in target else "Darwin"),
          "Unexpected host architecture")
    if system == "Darwin":
        check(read("sysctl", "-in", "sysctl.proc_translated") != "1", "Translated process")
    record("machine.json", dict(label=label, target=target, revision=revision, platform=platform.platform(),
                                cpus=os.cpu_count(), free=shutil.disk_usage(TEMP).free, started=time.time(),
                                control=os.environ["GITHUB_SHA"], run=os.environ["GITHUB_RUN_ID"],
                                attempt=os.environ["GITHUB_RUN_ATTEMPT"]))
    prepare(target)
    candidate, wasm = package(ROOT, revision, target, "candidate")
    if label == "macos-26":
        measure(revision)
    else:
        run("python3", "scripts/rust-reference/native-smoke.py", TEMP / "vk")
        previous = read("git", "rev-parse", "HEAD^")
        prior = TEMP / "prior"
        run("git", "worktree", "add", "--detach", prior, previous)
        if digest(prior / "Cargo.lock") != digest(ROOT / "Cargo.lock"):
            run("cargo", "fetch", "--locked", cwd=prior)
        old, old_wasm = package(prior, previous, target, "previous")
        run("python3", "scripts/rust-release/host.py", target, "--candidate", *candidate,
            "--previous", *old, output=OUT / "host.json")
        if system == "Linux":
            containers(target, candidate, wasm, old_wasm)
    clean(revision)
    record("complete.json", dict(revision=revision, finished=time.time()))


if __name__ == "__main__":
    main()
