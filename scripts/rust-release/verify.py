"""Verify Rust release evidence locally and read back the separate human decision."""
import argparse
import json
import re
import runpy
from functools import lru_cache
import subprocess
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path

from connection_evidence import reconcile as reconcile_connections
from mac_artifact import check_package
from oci import check_container_observation
from native_artifact import CONTAINER_CASE, HOST_CASES, LINUX, TARGETS, UPDATE_CASE, check_environment, check_host_report, inspect_archive

from inventory import (
    REPO, compare_live, digest, endpoint, gh, ordered_checklists, owner_comment,
    read_live, require, unique,
)
from reuse import EVERY, affected, changed_paths

ROOT = Path(__file__).resolve().parents[2]
DOCS = ROOT / "docs/v7"
REGISTER = DOCS / "rust/release/register.json"
INHERITED = DOCS / "rust/release/inherited.json"
COMMIT = re.compile(r"[0-9a-f]{40}")
SHA = re.compile(r"[0-9a-f]{64}")
ID = re.compile(r"[a-z0-9][a-z0-9.-]{0,62}")
RESULT_ID = re.compile(r"issue:[1-9]\d*/(?:rust|added|original|build-12-criteria|workstream-criteria):\d+")


def content_digest(path):
    with path.open("rb") as stream:
        digest = sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
        return digest.hexdigest()


def read_json(path):
    return json.loads(path.read_text(), object_pairs_hook=checked_members)


def json_digest(value):
    return digest(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False))


def requirements(register, catalog):
    frozen = {key: (checksum, status) for key, checksum, status, _ in catalog["rules"]}
    require(len(frozen) == len(catalog["rules"]), "Duplicate inherited requirement")
    expected_scopes = {key for key, (_, status) in frozen.items() if status == "Rescoped"}
    require(expected_scopes == set(register["scope"]["rescoped"]), "Frozen scope exception set changed")
    for key, comments in register["scope"]["rescoped"].items():
        require(comments and len(set(comments)) == len(comments) and
                all(str(comment) in register["scope"]["comments"] for comment in comments),
                f"{key}: disconnected scope exception")
    deferred = {key for key, (_, status) in frozen.items() if status == "After publication"}
    require(deferred == set(register["scope"]["afterPublication"]), "Post-publication scope changed")
    checks = {
        key: (checksum, "rescoped" if status == "Rescoped" else "passed")
        for key, (checksum, status) in frozen.items() if key not in deferred
    }
    for issue, criteria in register["rust"].items():
        for n, text in enumerate(criteria, 1):
            checks[f"issue:{issue}/rust:{n}"] = (digest(text), "passed")
    for issue, item in register["additions"].items():
        if item["evidence"]:
            for n, text in enumerate(item["criteria"], 1):
                checks[f"issue:{issue}/added:{n}"] = (digest(text), "passed")
    return checks


def useful_checks(register):
    """Results to record when available. They do not block a release."""
    return {f"issue:{issue}/{'rust' if issue in register['rust'] else 'added'}:{index}"
            for issue, indexes in register["nonblocking"].items() for index in indexes}


def dependencies(register):
    """Map every required result to the must-pass checks that invalidate it."""
    require(content_digest(INHERITED) == register["inherited"], "Inherited dependency map changed")
    inherited = read_json(INHERITED)
    require(all(groups and groups == sorted(set(groups)) and set(groups) <= EVERY for groups in inherited.values()),
            "Invalid inherited dependency map")
    return {**inherited, **register["mustPass"]}


def check_scope(register):
    """The approved scope must cover known criteria and name its owner decision."""
    criteria = {**register["rust"], **{n: item["criteria"] for n, item in register["additions"].items()}}
    require(not register["rust"].keys() & register["additions"].keys(), "Duplicate scope issue")
    for issue, indexes in register["nonblocking"].items():
        require(issue in criteria and indexes == sorted(set(indexes)) and
                all(1 <= index <= len(criteria[issue]) for index in indexes), f"#{issue}: unknown nonblocking criterion")
    evidence = {f"issue:{n}/rust:{i}" for n, texts in register["rust"].items() for i in range(1, len(texts) + 1)}
    evidence |= {f"issue:{n}/added:{i}" for n, item in register["additions"].items() if item["evidence"]
                 for i in range(1, len(item["criteria"]) + 1)}
    evidence -= useful_checks(register)
    require(register["mustPass"].keys() == evidence and
            all(groups and set(groups) <= EVERY for groups in register["mustPass"].values()),
            "Must-pass map does not match the required criteria")
    decision = register["scope"]["comments"].get(str(register["scopeDecision"]))
    require(decision is not None and decision["issue"] == 2641, "Missing owner scope decision")


def load_register():
    register = read_json(REGISTER)
    require(register["schema"] == 1 and register["repository"] == REPO and
            register["milestone"]["number"] == 24, "Wrong Rust register identity")
    for name, checksum in register["files"].items():
        require(content_digest(DOCS / name) == checksum, f"{name}: archived source changed")
    require(register["files"].keys() == {"rust/reference/catalog.json", "release-criteria.csv", "release-cases.csv",
            "build-12-criteria.json", "workstream-criteria.json", "release-inventory.csv", "DELIVERY.md"},
            "Incomplete inherited source register")
    catalog = read_json(DOCS / "rust/reference/catalog.json")
    require(register["referenceRevision"] == catalog["revision"], "Wrong reference revision")
    require(set(register["normalizedBodies"]) ==
            {entry["source"].split(":")[1] for entry in catalog["entries"]}, "Incomplete source body register")
    require(set(register["rust"]) == {str(n) for n in [2605, *range(2607, 2631)]} and
            all(len(checks) == 3 and len(set(checks)) == len(checks) for checks in register["rust"].values()),
            "Incomplete Rust requirement register")
    backlog = (DOCS / "rust/BACKLOG.md").read_text()
    for track in range(24):
        rows = re.findall(fr"^- \*\*RS{track:02}\.([1-3])\*\* (.+)$", backlog, re.M)
        expected = [(str(index), text) for index, text in enumerate(register["rust"][str(2607 + track)], 1)]
        require(rows == expected, f"RS{track:02}: local backlog criterion changed")
    check_scope(register)
    groups = read_json(DOCS / "build-12-criteria.json") + read_json(DOCS / "workstream-criteria.json")
    checks = requirements(register, catalog)
    require(dependencies(register).keys() == checks.keys() - useful_checks(register),
            "Dependency map does not cover every required result")
    return register, catalog, ordered_checklists(groups), checks


def stamp(text, label):
    require(isinstance(text, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z", text),
            f"{label}: expected a UTC timestamp")
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(f"{label}: invalid UTC timestamp") from None


def checked_file(root, name, digest, label):
    require(isinstance(name, str) and name and not any(ord(ch) < 32 for ch in name), f"{label}: missing file")
    relative = Path(name)
    require(not relative.is_absolute() and ".." not in relative.parts, f"{label}: file is outside the evidence directory")
    file = root / relative
    require(not file.is_symlink() and file.resolve().is_relative_to(root) and file.is_file(),
            f"{label}: missing or disconnected evidence file")
    require(isinstance(digest, str) and SHA.fullmatch(digest) and content_digest(file) == digest,
            f"{label}: evidence bytes changed")
    return file


DOCUMENT_CHECKS = {"issue:2628/rust:1", "issue:2628/rust:2", "issue:2628/rust:3", "issue:2630/rust:1"}


@lru_cache(maxsize=1)
def documentation_inventory(revision, additions):
    # Git objects for a full revision are immutable. Never cache evidence supplied by the reviewer.
    ledger = runpy.run_path(str(ROOT / "scripts/rust-reference/documentation-ledger.py"))
    return ledger["inventory"](revision, additions)


def earlier_versions(revision):
    """The changelog gains notes for this release. Everything older stays as it was published."""
    text = subprocess.check_output(["git", "show", f"{revision}:CHANGELOG.md"], cwd=ROOT)
    _, heading, older = text.partition(b"\n## Earlier versions\n")
    require(heading and older.strip(), "Changelog history is missing")
    return older


def verify_documentation(binding, root, revision):
    require(isinstance(binding, dict), "Missing documentation evidence")
    path = checked_file(root, binding.get("file"), binding.get("sha256"), "Documentation")
    findings = read_json(path)
    additions = binding.get("include", [])
    require(isinstance(additions, list) and all(isinstance(p, str) for p in additions)
            and len(set(additions)) == len(additions), "Invalid documentation scope")
    ledger = documentation_inventory(revision, tuple(sorted(additions)))
    require(findings.get("inventoryId") == ledger["inventoryId"], "Stale documentation inventory")
    expected = {(row["path"], check) for row in ledger["rows"] for check in row["checks"]}
    expected.update((None, check) for check in ledger["channels"])
    for row in ledger["rows"]:
        if row["classification"] == "Preserve historical record":
            same = row["baselineFile"] == row["candidateFile"] or (row["path"] == "CHANGELOG.md" and
                    earlier_versions(ledger["baselineCommit"]) == earlier_versions(revision))
            require(same, f"Historical file changed: {row['path']}")
    for item in findings["findings"]:
        key = item.get("path"), item["check"]
        require(key in expected, f"Unknown or duplicate documentation finding: {key}")
        expected.remove(key)
        result = item.get("result")
        require(result == "pass" or (result == "not-applicable" and key[0] is not None
                and key[1] in {"examples", "candidate-media-claims", "media-accessibility"}),
                f"Incomplete documentation check: {key}")
        require(isinstance(item.get("evidence"), str) and item["evidence"].strip(),
                f"Missing documentation evidence or reason: {key}")
    require(not expected, f"Missing documentation checks: {len(expected)}")
    return binding["sha256"]


MAC_CASES = {"issue:2625/rust:2", "issue:2625/rust:3", "issue:2630/rust:2"}
MAC_CHANNELS = {"mac-direct", "mac-store"}


def mac_evidence(manifest, root, revision, packages, installed=None):
    binding = manifest.get("mac")
    require(isinstance(binding, dict), "Missing signed Mac report")
    path = checked_file(root, binding.get("file"), binding.get("sha256"), "Signed Mac report")
    report = read_json(path)
    if installed is None:
        for artifact in manifest["artifacts"]:
            channel = artifact["channel"]
            if channel in MAC_CHANNELS and artifact.get("reused") is not True:
                build = check_package(root / artifact["file"], channel, revision)
                if channel == "mac-direct":
                    require(build == str(report.get("build")), "Mac report build differs from direct ZIP")
        args = ["preflight", revision, packages["mac-direct"], packages["mac-store"]]
    else:
        paths = {a["channel"]: root / a["file"] for a in manifest["artifacts"]
                 if a["channel"] in MAC_CHANNELS and a.get("reused") is not True}
        args = ["signoff", revision, paths["mac-direct"], paths["mac-store"], *installed]
    result = subprocess.run(["node", ROOT / "scripts/rust-release/mac.mjs", *args],
                            input=json.dumps(report), text=True, capture_output=True,
                            timeout=15 if installed is None else 1200)
    require(result.returncode == 0, "Invalid signed Mac report or installed channel evidence")
    return binding["sha256"]


def trace_evidence(binding, root, revision, native):
    require(isinstance(binding, dict), "Missing candidate trace bundle")
    file = checked_file(root, binding.get("file"), binding.get("sha256"), "Candidate traces")
    target = binding.get("target")
    require(target in native and target not in LINUX, "Candidate traces require a packaged Mac host")
    bundle = read_json(file)
    debug_digests = []
    for key in ("debugBinary", "personalAsset"):
        artifact = binding.get(key)
        require(isinstance(artifact, dict) and artifact.get("revision") == revision,
                f"Missing or stale Mac debug input: {key}")
        checked_file(root, artifact.get("file"), artifact.get("sha256"), key)
        debug_digests.append(artifact["sha256"])
    require(len(set(debug_digests)) == 2, "Duplicate Mac debug input")
    result = subprocess.run(
        ["node", ROOT / "scripts/rust-reference/candidate-reconcile.mjs", "check-bundle",
         revision, native[target]["binarySha256"], *debug_digests],
        input=json.dumps(bundle, allow_nan=False), text=True, capture_output=True, timeout=30,
    )
    require(result.returncode == 0, "Invalid or incomplete candidate traces")
    return binding["sha256"]


CAPACITY_CHECKS = {f"issue:2627/rust:{i}" for i in range(1, 4)}


def connection_evidence(binding, root, revision):
    require(isinstance(binding, dict), "Missing candidate connection evidence")
    file = checked_file(root, binding.get("file"), binding.get("sha256"), "Connection evidence")
    report = read_json(file)
    require(report["revision"] == revision, "Stale connection evidence")
    checked_file(root, binding.get("storageBinary"), report["testBinarySha256"], "Storage test executable")
    require(json_digest(reconcile_connections(file.parent)) == json_digest(report),
            "Connection evidence differs from retained results")
    return binding["sha256"]


def capacity_evidence(binding, root, revision, binary):
    require(isinstance(binding, dict), "Missing candidate capacity evidence")
    path = checked_file(root, binding.get("file"), binding.get("sha256"), "Capacity report")
    report = read_json(path)
    require(isinstance(report, dict) and set(report) == {"team", "planning", "scale"},
            "Incomplete capacity report")
    for workload, pair in report.items():
        for engine, side in (("node", "reference"), ("rust", "native")):
            if workload == "scale":
                checksum = pair[side]["logSha256"]
            else:
                checksum = pair[engine]["sha256"]
            checked_file(root, str(path.relative_to(root).with_name(f"{workload}-{engine}.jsonl")),
                         checksum, "Capacity log")
    meta = report["scale"]["native"]["meta"]
    require(meta.get("revision") == revision and meta.get("sha256") == binary,
            "Capacity evidence uses a different candidate")
    result = subprocess.run(["node", ROOT / "scripts/rust-release/capacity.mjs", path.parent],
                            text=True, capture_output=True, timeout=30)
    require(result.returncode == 0 and json_digest(json.loads(result.stdout)) == json_digest(report),
            "Capacity comparison differs from raw logs or failed")
    return binding["sha256"]


def client_evidence(binding, root, revision, native):
    require(isinstance(binding, dict), "Missing candidate client evidence")
    target = binding.get("target")
    require(target in native and target not in LINUX, "Client evidence requires a packaged Mac host")
    path = checked_file(root, binding.get("file"), binding.get("sha256"), "Client summary")
    report = read_json(path)
    webkit = binding.get("webkitSha256")
    require(isinstance(webkit, str) and SHA.fullmatch(webkit), "Missing client WebKit digest")
    candidate = {"revision": revision, "nativeSha256": native[target]["binarySha256"], "webkitSha256": webkit}
    require(isinstance(report, dict) and report.get("candidate") == candidate, "Wrong client candidate")
    logs = binding.get("streams")
    reports = report.get("reports")
    require(isinstance(logs, list) and logs and isinstance(reports, list) and len(logs) == len(reports),
            "Missing client streams")
    paths = []
    for name, row in zip(logs, reports):
        require(isinstance(row, dict), "Invalid client stream")
        paths.append(str(checked_file(root, name, row.get("sha256"), "Client stream").resolve()))
    require(len(set(paths)) == len(paths), "Duplicate client stream")
    # Recreate the complete summary from current registrations and raw logs.
    # Never execute a command, test callback or executable supplied as evidence.
    result = subprocess.run(
        ["node", "--input-type=module", "--eval", """
        import assert from 'node:assert/strict';
        import { readFileSync } from 'node:fs';
        import { inventory } from './scripts/rust-reference/client-cases.mjs';
        import { clientEvidence } from './scripts/rust-reference/client-evidence.mjs';
        const { report, paths } = JSON.parse(readFileSync(0, 'utf8'));
        const actual = clientEvidence(inventory(), report.candidate, paths.map(path => readFileSync(path)));
        assert.equal(actual.localComplete, true);
        assert.deepEqual(actual, report);
        """],
        cwd=ROOT, input=json.dumps({"report": report, "paths": paths}, allow_nan=False),
        text=True, capture_output=True, timeout=90,
    )
    require(result.returncode == 0, "Invalid or incomplete client evidence")


# These results bind a measurement or package to the candidate binary, so they always run on it.
CANDIDATE_ONLY = MAC_CASES | HOST_CASES | {CONTAINER_CASE} | CAPACITY_CHECKS | DOCUMENT_CHECKS


def check_reuse(key, earlier, revision, must_pass):
    """Accept an earlier result only if nothing it depends on has changed since."""
    groups = must_pass.get(key)
    require(groups and key not in CANDIDATE_ONLY, f"{key}: stale candidate revision")
    stale = affected(changed_paths(ROOT, earlier, revision)) & set(groups)
    require(not stale, f"{key}: later changes invalidate must-pass check " + ", ".join(map(str, sorted(stale))))


def verify_candidate(manifest, root, revision, checks, scope, now, must_pass=None, useful=frozenset()):
    must_pass = must_pass or {}
    require(manifest.get("schema") == 1 and COMMIT.fullmatch(revision) and manifest.get("revision") == revision,
            "Candidate revision changed or is missing")
    require(manifest.get("repository") == REPO and manifest.get("milestone") == 24,
            "Evidence belongs to another repository or milestone")
    built = stamp(manifest.get("builtAt"), "Candidate")
    require(built <= now, "Candidate build time is in the future")
    artifacts = unique(manifest["artifacts"], lambda artifact: artifact["id"], "Artifact")
    environments = unique(manifest["environments"], lambda env: env["id"], "Environment")
    used_artifacts = set()
    used_environments = set()
    packages = {}
    native = {}
    proofs = {}
    artifact_files = set()
    for identifier, artifact in artifacts.items():
        require(ID.fullmatch(identifier), "Invalid artifact ID")
        earlier = artifact.get("reused") is True
        if earlier:
            require(isinstance(artifact.get("revision"), str) and COMMIT.fullmatch(artifact["revision"]) and
                    artifact["revision"] != revision, f"Artifact {identifier}: invalid reused revision")
            require(stamp(artifact.get("builtAt"), f"Artifact {identifier}") <= built,
                    f"Artifact {identifier}: reused build is newer than the candidate")
        else:
            require(artifact.get("revision") == revision, f"Artifact {identifier}: stale candidate revision")
        file = checked_file(root, artifact.get("file"), artifact.get("sha256"), f"Artifact {identifier}")
        require(file.resolve() not in artifact_files, f"Artifact {identifier}: duplicate file")
        artifact_files.add(file.resolve())
        if earlier:
            continue
        channel = artifact.get("channel")
        if channel in TARGETS:
            require(channel not in native, f"Artifact {identifier}: duplicate native target")
            native[channel] = inspect_archive(file, channel, revision, checked_members)
        if channel in {"mac-direct", "mac-store"}:
            require(channel not in packages, f"Artifact {identifier}: duplicate {channel} package")
            require(file.suffix == (".zip" if channel == "mac-direct" else ".pkg"),
                    f"Artifact {identifier}: wrong package type")
            packages[channel] = artifact["sha256"]
    require(packages.keys() == {"mac-direct", "mac-store"} and len(set(packages.values())) == 2,
            "Distinct direct ZIP and Store PKG evidence is required")
    require(native.keys() == TARGETS.keys(), "Missing required native host package")
    mac = mac_evidence(manifest, root, revision, packages)
    for identifier, environment in environments.items():
        require(ID.fullmatch(identifier), "Invalid environment ID")
        for name in ("platform", "architecture", "runtime", "details"):
            require(isinstance(environment.get(name), str) and environment[name].strip(),
                    f"Environment {identifier}: missing {name}")
    for row in manifest["results"]:
        identifier = row.get("id")
        require(isinstance(identifier, str) and RESULT_ID.fullmatch(identifier), "Unexpected evidence result ID")
    rows = unique(manifest["results"], lambda row: row["id"], "Result")
    missing = sorted(checks.keys() - useful - rows.keys())
    extra = sorted(rows.keys() - checks.keys())
    require(not missing, "Missing required evidence for " + ", ".join(missing[:8]))
    require(not extra, "Unexpected evidence for " + ", ".join(extra[:8]))
    documentation = verify_documentation(manifest.get("documentation"), root, revision)
    traces = trace_evidence(manifest.get("traces"), root, revision, native)
    binding = manifest.get("clients")
    require(isinstance(binding, dict) and isinstance(binding.get("sha256"), str), "Missing candidate client evidence")
    clients = binding["sha256"]
    capacity = capacity_evidence(manifest.get("capacity"), root, revision,
                                 native[manifest["traces"]["target"]]["binarySha256"])
    connections = connection_evidence(manifest.get("connections"), root, revision)
    latest = built
    for key, (fingerprint, status) in checks.items():
        if key in useful and key not in rows:
            continue
        row = rows[key]
        require(row.get("criterion") == fingerprint, f"{key}: criterion changed")
        source = row.get("revision")
        require(isinstance(source, str) and COMMIT.fullmatch(source), f"{key}: stale candidate revision")
        if source != revision:
            check_reuse(key, source, revision, must_pass)
        require(row.get("status") == status, f"{key}: unchecked, failed or invalid result")
        require(row.get("scope", []) == scope["rescoped"].get(key, []), f"{key}: changed scope exception")
        observed = set()
        channels = set()
        for observation in [row, *row.get("additional", [])]:
            artifact = observation.get("artifact")
            environment = observation.get("environment")
            require((artifact, environment) not in observed, f"{key}: duplicate observation")
            observed.add((artifact, environment))
            require(artifact in artifacts and observation.get("artifactSha256") == artifacts[artifact]["sha256"],
                    f"{key}: disconnected artifact")
            require(artifacts[artifact]["revision"] == source, f"{key}: artifact is from another revision")
            require(environment in environments and observation.get("environmentSha256") == json_digest(environments[environment]),
                    f"{key}: disconnected environment")
            used_artifacts.add(artifact)
            used_environments.add(environment)
            channel = artifacts[artifact].get("channel")
            started = built if source == revision else stamp(artifacts[artifact]["builtAt"], key)
            if channel in TARGETS:
                check_environment(channel, environments[environment])
            channels.add(channel)
            checked = stamp(observation.get("checkedAt"), key)
            require(started <= checked <= now, f"{key}: stale or future evidence")
            latest = max(latest, checked)
            for label in ("steps", "expected", "observed"):
                require(isinstance(observation.get(label), str) and observation[label].strip(),
                        f"{key}: missing {label}")
            require(observation.get("gaps") == [], f"{key}: unresolved gaps")
            proof = observation.get("proof") or {}
            path, checksum = proof.get("file"), proof.get("sha256")
            if path not in proofs:
                file = checked_file(root, path, checksum, key)
                proofs[path] = (checksum, read_json(file))
            recorded_digest, report = proofs[path]
            entry = {"criterion": fingerprint, "status": status}
            if key == UPDATE_CASE and channel in TARGETS:
                host_binding = observation.get("host")
                require(isinstance(host_binding, dict), f"{channel}: missing host report")
                file = checked_file(root, host_binding.get("file"), host_binding.get("sha256"), "Host update")
                check_host_report(read_json(file), channel,
                                  {**native[channel], "archiveSha256": observation["artifactSha256"]})
                entry["hostSha256"] = host_binding["sha256"]
            if key == CONTAINER_CASE and channel in LINUX:
                check_container_observation(observation, environments[environment], native[channel], root)
                entry["containerSha256"] = observation["container"]["sha256"]
            if key in MAC_CASES and channel in MAC_CHANNELS:
                host = environments[environment]
                require(host["platform"] == "macOS" and host["architecture"] in {"arm64", "x86_64"},
                        f"{key}: wrong installed Mac environment")
                require(observation.get("macSha256") == mac, f"{key}: disconnected Mac qualification")
                entry["macSha256"] = mac
            if key == "issue:2630/rust:2":
                require(observation.get("tracesSha256") == traces, f"{key}: disconnected candidate traces")
                entry["tracesSha256"] = traces
                require(observation.get("clientsSha256") == clients, f"{key}: disconnected client evidence")
                entry["clientsSha256"] = clients
            if key in CAPACITY_CHECKS:
                require(observation.get("capacitySha256") == capacity, f"{key}: disconnected capacity evidence")
                entry["capacitySha256"] = capacity
                require(observation.get("connectionsSha256") == connections, f"{key}: disconnected connection evidence")
                entry["connectionsSha256"] = connections
            if key in DOCUMENT_CHECKS:
                require(observation.get("documentationSha256") == documentation,
                        f"{key}: disconnected documentation evidence")
                entry["documentationSha256"] = documentation
            entry.update({name: observation[name] for name in ("checkedAt", "steps", "expected", "observed", "gaps")})
            require(recorded_digest == checksum and report.get("revision") == source and
                    report.get("artifactSha256") == observation["artifactSha256"] and
                    report.get("environmentSha256") == observation["environmentSha256"] and
                    report.get("results", {}).get(key) == entry, f"{key}: disconnected or changed proof")
        if key in HOST_CASES:
            require(TARGETS.keys() <= channels, f"{key}: separate evidence required for all native host targets")
        if key == CONTAINER_CASE:
            require(LINUX <= channels, f"{key}: separate evidence required for both Linux targets")
        if key in MAC_CASES:
            require({"mac-direct", "mac-store"} <= channels, f"{key}: separate evidence required for both Mac channels")
    require(used_artifacts == artifacts.keys(), "Candidate has disconnected artifacts")
    require(used_environments == environments.keys(), "Candidate has disconnected environments")
    client_evidence(binding, root, revision, native)
    return latest


def verify_decision(comment, number, revision, manifest_digest, register_digest, latest, now):
    owner_comment(comment, 1950, number)
    expected = [
        "VERITAS 7.0 Rust technical decision",
        f"Commit {revision}",
        f"Evidence SHA-256 {manifest_digest}",
        f"Register SHA-256 {register_digest}",
        "Decision Accepted for release review",
    ]
    require((comment.get("body") or "").strip().splitlines() == expected,
            "#1950: human decision absent or disconnected from this candidate, evidence and register")
    created = stamp(comment.get("created_at"), "#1950 decision")
    updated = stamp(comment.get("updated_at"), "#1950 decision")
    require(latest <= created <= updated <= now, "#1950: human decision is stale")


def git_value(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True, stderr=subprocess.DEVNULL).strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    offline = commands.add_parser("preflight", help="offline source and optional candidate evidence checks")
    offline.add_argument("--evidence", type=Path)
    offline.add_argument("--revision")
    commands.add_parser("inventory", help="read and compare live milestone without accepting a release")
    live = commands.add_parser("signoff", help="verify live inventory, exact evidence and an owner decision")
    live.add_argument("--evidence", type=Path, required=True)
    live.add_argument("--revision", required=True)
    live.add_argument("--decision-comment", type=int, required=True)
    for option in ("direct-app", "testflight-app", "native-evidence"):
        live.add_argument("--" + option, type=Path, required=True)
    args = parser.parse_args()

    register, catalog, frozen, checks = load_register()
    if args.command in {"inventory", "signoff"}:
        pending = compare_live(register, catalog, frozen, read_live(register))
        print(f"Compared {len(catalog['entries'])} live milestone items. {len(pending)} unchecked criteria.")
        if args.command == "inventory":
            print("Inventory matched. This read does not accept a release.")
            return
        require(not pending, "Unchecked live criteria: " + ", ".join(pending[:8]))
        require(git_value("rev-parse", "HEAD") == args.revision and
                not git_value("status", "--porcelain", "--untracked-files=all"),
                "Sign-off requires a clean checkout at the tested revision")
    now = datetime.now(timezone.utc)
    if args.evidence:
        require(args.revision is not None, "Set --revision to the tested candidate")
        manifest_path = args.evidence.resolve()
        raw = manifest_path.read_bytes()
        manifest = json.loads(raw, object_pairs_hook=checked_members)
        latest = verify_candidate(manifest, manifest_path.parent, args.revision, checks, register["scope"], now,
                                  dependencies(register), useful_checks(register))
        reused = sum(row["revision"] != args.revision for row in manifest["results"])
        print(f"Verified {len(manifest['results'])} evidence results, {reused} reused from earlier commits. Post-publication checks remain scheduled.")
    elif args.revision:
        parser.error("--revision requires --evidence")
    if args.command == "preflight":
        print("Offline preflight passed. Live inventory and owner acceptance remain separate.")
        return
    require(args.decision_comment > 0, "Set --decision-comment to the owner comment on #1950")
    mac_evidence(manifest, manifest_path.parent, args.revision, None,
                 (args.native_evidence, args.direct_app, args.testflight_app))
    comment = gh(endpoint(f"issues/comments/{args.decision_comment}"))
    verify_decision(comment, args.decision_comment, args.revision, sha256(raw).hexdigest(),
                    content_digest(REGISTER), latest, now)
    print("Technical evidence and owner decision verified. Release hold and publication authority are separate.")


def checked_members(pairs):
    decoded = dict(pairs)
    require(len(decoded) == len(pairs), "Duplicate JSON member")
    return decoded


if __name__ == "__main__":
    try:
        main()
    except ValueError as error:
        raise SystemExit(f"Rust release check failed: {error}") from None
    except (KeyError, AttributeError, TypeError):
        raise SystemExit("Rust release check failed: malformed inventory or evidence") from None
    except (OSError, subprocess.SubprocessError):
        raise SystemExit("Rust release check failed: could not read the checkout or evidence") from None
