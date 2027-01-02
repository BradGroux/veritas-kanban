import io
from functools import lru_cache
import plistlib
import runpy
import struct
import zipfile
import zlib
import tarfile
import hashlib
import tomllib
import copy
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from unittest.mock import patch

import verify
from reuse import EVERY, affected, changed_paths
from native_artifact import CONTAINER_CASE, HOST_CASES, LINUX, PACKAGE_SOURCES, ROOT, TARGETS, UPDATE_CASE, check_host_report, inspect_archive
from test_oci import make_container_fixture
from inventory import REPO, body_digest, compare_live, digest, endpoint
from connection_evidence import reconcile as reconcile_connections
from verify import (
    connection_evidence,
    CAPACITY_CHECKS, DOCUMENT_CHECKS, capacity_evidence, content_digest, documentation_inventory, json_digest, load_register,
    check_scope, dependencies, useful_checks, verify_candidate, verify_decision,
)

REVISION = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
NOW = datetime(2026, 12, 31, 20, tzinfo=timezone.utc)
BUILT = "2026-12-31T18:00:00Z"
CHECKED = "2026-12-31T19:00:00Z"
SIGNED = "2026-12-31T19:30:00Z"


def write_json(path, value):
    path.write_text(json.dumps(value))
    return content_digest(path)


def owner_comment(issue, number, text):
    return {
        "id": number, "issue_url": "https://api.github.com/" + endpoint(f"issues/{issue}"),
        "author_association": "OWNER", "user": {"login": "BradGroux"},
        "performed_via_github_app": None, "body": text, "created_at": SIGNED, "updated_at": SIGNED,
    }


def native_package(path, target, *, stale_file=None, contains=b"", **overrides):
    platform, machine = TARGETS[target]
    arm = machine == "arm64"
    if platform == "linux":
        binary = b"\x7fELF\x02\x01" + bytes(12) + (183 if arm else 62).to_bytes(2, "little")
    else:
        binary = b"\xcf\xfa\xed\xfe" + (0x0100000C if arm else 0x01000007).to_bytes(4, "little")
    binary += contains
    lock = (ROOT / "Cargo.lock").read_bytes()
    pin = tomllib.loads((ROOT / "rust-toolchain.toml").read_text())["toolchain"]["channel"]
    sqlite = next(p for p in tomllib.loads(lock.decode())["package"] if p["name"] == "libsqlite3-sys")
    notice = {**sqlite, "notices": ["SQLite-NOTICE"]}
    manifest = {
        "component": "vk", "version": "7.0.0", "dirtyRehearsal": False, "sourceRevision": REVISION,
        "target": target, "binarySha256": hashlib.sha256(binary).hexdigest(),
        "lockfileSha256": hashlib.sha256(lock).hexdigest(), "personalWasmSha256": "e" * 64,
        "rustc": "release: " + pin, **overrides,
    }
    with tarfile.open(path, "w:gz") as archive:
        for name, data in {
            "manifest.json": json.dumps(manifest).encode(), "vk": binary,
            **{name: b"stale" if name == stale_file else (ROOT / source).read_bytes()
               for name, source in PACKAGE_SOURCES.items()},
            "notices/Rust/COPYRIGHT-library.html": b"fixture", "notices/Rust/licenses/MIT": b"fixture",
            "notices/cargo-dependencies.json": json.dumps([notice]).encode(),
            f"notices/libsqlite3-sys-{sqlite['version']}/SQLite-NOTICE": b"fixture",
        }.items():
            member = tarfile.TarInfo(name)
            member.size = len(data)
            member.mode = 0o755 if name == "vk" else 0o644
            archive.addfile(member, io.BytesIO(data))


@lru_cache(maxsize=1)
def synthetic_clients(binary):
    # Register the current cases once. Do not launch a browser or either host.
    return json.loads(subprocess.check_output([
        "node", "--input-type=module", "--eval", """
        import { inventory, expectedBrowser } from './scripts/rust-reference/client-cases.mjs';
        import { clientEvidence } from './scripts/rust-reference/client-evidence.mjs';
        const [revision, nativeSha256] = process.argv.slice(1);
        const candidate = { revision, nativeSha256, webkitSha256: 'c'.repeat(64) };
        const plan = inventory();
        const lines = rows => rows.map(row => JSON.stringify(row)).join('\\n') + '\\n';
        const streams = ['paired', 'reference'].map(scope => {
          const paired = scope === 'paired';
          const cases = plan.cases.filter(row => !row.kind.startsWith('installed-') && ['paired', 'native-only'].includes(row.kind) === paired);
          return lines([
            { event: 'start', ...candidate, nativeSha256: paired ? nativeSha256 : null, clean: true,
              scope, inventoryId: plan.inventoryId, selected: cases.map(row => row.id) },
            ...cases.map(row => ({
              event: 'case', id: row.id, result: 'pass',
              runs: (row.kind === 'native-only' ? ['native'] : paired ? ['reference', 'native'] : ['reference']).map(engine => ({
                engine, result: 'pass', status: 0, signal: null, expired: false, overflow: false,
                nativeAttempts: engine === 'native' ? 2 : null, nativeCommands: 1, nativeServers: 1,
                environment: { isolation: 'macOS loopback-only', home: 'disposable', browser: expectedBrowser(row) },
                argv: [...row.argv.slice(0, 2), '--test-reporter', 'client-cases-report.mjs', ...row.argv.slice(2)],
                stdout: lines([row, ...row.subtests].map(({ name, line }, i) =>
                  ({ name, line, level: Number(i > 0), type: 'test:pass' }))),
              })),
            })),
            { event: 'end', completed: true, exitCode: 0 },
          ]);
        });
        console.log(JSON.stringify({ streams, report: clientEvidence(plan, candidate, streams) }));
        """, REVISION, binary], cwd=ROOT))


def synthetic_connections(root):
    fixture = runpy.run_path(str(ROOT / "scripts/rust-reference/connection_fixture.py"))["fixture"]
    storage = root / "storage-test"
    storage.write_bytes(b"synthetic storage test")
    common = dict(cpu="Fixture CPU", os="27", arch="arm64", platform="darwin", clean=True,
                  revision=REVISION, preflight=False)
    node = dict(common, engine="node", fixture=False, node="v26", nodeSha256="a"*64, executableSha256="a"*64)
    rust = dict(common, exitCode=0, testBinarySha256=content_digest(storage))
    for rate in (1, 10, 100):
        row, samples = fixture(rate)
        latency = root / f"native-{rate}.latency.json"
        write_json(latency, list(samples.values()))
        write_json(root / f"native-{rate}.json", dict(row, **rust, latencyFile=latency.name,
                                                      latencyColumns=list(samples)))
        write_json(root / f"node-{rate}.json", dict(row, **node, samples=samples))
    recovery = dict(case="recovery", count=60000, verified=60000, uncertain=1, restoreMs=2, peakKiB=10)
    write_json(root / "node-recovery.json", dict(node, **recovery))
    write_json(root / "native-recovery.json", dict(rust, **recovery, billedUnits=0, cents=0, bytes=10))
    file = root / "connections.json"
    return {"file": file.name, "storageBinary": storage.name,
            "sha256": write_json(file, reconcile_connections(root))}


class ConnectionEvidence(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.binding = synthetic_connections(self.root)
        self.report_path = self.root / self.binding["file"]

    def change_native_receipt(self, rate, p95, elapsed):
        report_path = self.root / f"native-{rate}.json"
        samples_path = self.root / f"native-{rate}.latency.json"
        report = json.loads(report_path.read_bytes())
        samples = json.loads(samples_path.read_bytes())
        samples[0] = [p95] * len(samples[0])
        report["receipt"].update(p95ms=p95, maxMs=p95)
        write_json(report_path, {**report, "elapsed": elapsed})
        write_json(samples_path, samples)

    def test_unbudgeted_load_and_restore_retain_their_timings(self):
        self.change_native_receipt(100, 394571, 1042160)
        recovery_path = self.root / "native-recovery.json"
        recovery = json.loads(recovery_path.read_bytes())
        write_json(recovery_path, {**recovery, "restoreMs": 6606})

        report = reconcile_connections(self.root)
        budgets = [(tier["receiptBudgetMs"], tier["receiptBudgetStatus"]) for tier in report["tiers"]]
        self.assertEqual(budgets, [(2000, "passed"), (2000, "passed"), (None, "unbudgeted")])
        native = report["tiers"][2]["native"]
        self.assertEqual(native["receipt"]["p95ms"], 394571)
        self.assertEqual(native["loadOverrunMs"], 442160)
        self.assertIsNone(report["restoreBudgetMs"])
        self.assertEqual(report["recovery"]["native"]["restoreMs"], 6606)
        self.assertEqual(report["recovery"]["native"]["uncertain"], 1)
        self.binding["sha256"] = write_json(self.report_path, report)
        self.assertEqual(connection_evidence(self.binding, self.root, REVISION), self.binding["sha256"])

        report["tiers"][2]["receiptBudgetStatus"] = "passed"
        self.binding["sha256"] = write_json(self.report_path, report)
        with self.assertRaisesRegex(ValueError, "differs from retained"):
            connection_evidence(self.binding, self.root, REVISION)

    def test_required_receipt_budget_blocks_release(self):
        self.change_native_receipt(10, 2000, 600000)
        with self.assertRaisesRegex(ValueError, "Receipt budget exceeded: Rust at 10/s, p95 2000 ms"):
            connection_evidence(self.binding, self.root, REVISION)


class BackupCompatibility(unittest.TestCase):
    def test_only_the_access_exclusion_disclosure_may_be_added(self):
        from host import check_backup_report
        previous = {"workspace": "test", "revision": 3, "sha256": "1" * 64}
        current = {**previous, "excluded": ["sessions", "invites", "users.password",
                                            "users.recovery", "server environment and provider tokens",
                                            "agent_tokens"]}
        check_backup_report(previous, current)
        check_backup_report(current, current)
        for change in ({"revision": 4}, {"excluded": []}, {"other": True}, {"sha256": "2" * 64}):
            with self.assertRaisesRegex(ValueError, "metadata changed"):
                check_backup_report(previous, {**current, **change})
        with self.assertRaisesRegex(ValueError, "metadata changed"):
            check_backup_report({**previous, "excluded": []}, current)


class CandidateEvidence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.register, cls.catalog, _, cls.requirements = load_register()
        cls.scope = cls.register["scope"]

    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name).resolve()
        environments = [
            {"id": "apple-silicon", "platform": "macOS", "architecture": "arm64",
             "runtime": "Rust fixture", "details": "Synthetic runner"}
        ]
        artifacts = []
        for identifier, suffix in [("mac-direct", "zip"), ("mac-store", "pkg")]:
            path = self.root / f"{identifier}.{suffix}"
            if suffix == "zip":
                with zipfile.ZipFile(path, "w") as archive:
                    prefix = "VERITAS.app/Contents/"
                    archive.writestr(prefix + "Info.plist", plistlib.dumps({
                        "CFBundleIdentifier": "io.digitalmeld.veritas.mac", "CFBundleVersion": "21",
                        "CFBundleShortVersionString": "7.0.0", "VeritasChannel": "direct",
                        "VeritasSourceRevision": REVISION,
                    }))
                    archive.writestr(prefix + "MacOS/VeritasMac", "fixture")
                    archive.writestr(prefix + "_CodeSignature/CodeResources", "fixture")
            else:
                toc = b"<xar><signature/><name>Distribution</name><name>io.digitalmeld.veritas.mac.pkg</name></xar>"
                encoded = zlib.compress(toc)
                path.write_bytes(struct.pack(">4sHHQQI", b"xar!", 28, 1, len(encoded), len(toc), 1)
                                 + encoded + b"fixture")
            artifacts.append({"id": identifier, "channel": identifier, "file": path.name,
                              "sha256": content_digest(path), "revision": REVISION})
        for target, (platform, machine) in TARGETS.items():
            path = self.root / f"{target}.tar.gz"
            native_package(path, target)
            artifacts.append({"id": target.replace("_", "-"), "channel": target, "file": path.name,
                              "sha256": content_digest(path), "revision": REVISION})
            environments.append({"id": target.replace("_", "-"), "platform": platform, "architecture": machine,
                                 "runtime": "Rust fixture", "details": "Synthetic host"})
        self.mac = {
            "schema": "veritas-signed-mac/v1", "build": 21, "capture": "d" * 64,
            "packages": {"directZip": artifacts[0]["sha256"], "storePkg": artifacts[1]["sha256"]},
            "installed": {channel: dict(revision=REVISION, build=21, channel=channel,
                                        sha256=key * 64, links=855)
                          for channel, key in [("direct", "a"), ("testflight", "b")]},
            "personal": {"schema": "veritas-personal-v1", "revision": REVISION, "build": 21,
                         "rows": [dict(channel=channel, dark=dark, resume=resume, build=21,
                                       version="7.0.0", bundle="io.digitalmeld.veritas.mac", revision=REVISION,
                                       history="a"*64, plan="b"*64, planBytes=15,
                                       checks=["brief", "self", "apply", "planner", "plan-export", "plan-import"])
                                  for channel in ("direct", "testflight")
                                  for dark in (False, True) for resume in (False, True)]},
        }
        mac = {"file": "mac.json", "sha256": write_json(self.root / "mac.json", self.mac)}
        ledger = documentation_inventory(REVISION, ())
        findings = [{"path": row["path"], "check": check}
                    for row in ledger["rows"] for check in row["checks"]]
        findings.extend({"check": check} for check in ledger["channels"])
        self.findings = {"inventoryId": ledger["inventoryId"], "findings": [
            {**item, "result": "pass", "evidence": "Synthetic test fixture"} for item in findings]}
        self.docs = self.root / "documentation.json"
        documentation = {"file": self.docs.name, "sha256": write_json(self.docs, self.findings)}
        target = "aarch64-apple-darwin"
        package = inspect_archive(self.root / f"{target}.tar.gz", target, REVISION, dict)
        fixture = synthetic_clients(package["binarySha256"])
        clients = {"target": target, "file": "clients.json", "webkitSha256": "c" * 64,
                   "sha256": write_json(self.root / "clients.json", fixture["report"]),
                   "streams": ["paired.jsonl", "reference.jsonl"]}
        for name, text in zip(clients["streams"], fixture["streams"]):
            (self.root / name).write_text(text)
        debug = {}
        for name in ("debugBinary", "personalAsset"):
            file = self.root / name
            file.write_text(f"Synthetic {name}")
            debug[name] = {"revision": REVISION, "file": name, "sha256": content_digest(file)}
        connections = synthetic_connections(self.root)
        self.capacity_binary = package["binarySha256"]
        subprocess.run([
            "node", "--input-type=module", "--eval", """
            import { capacityFixtures } from './scripts/rust-reference/capacity-fixtures.mjs';
            import { writeFileSync } from 'node:fs';
            import { join } from 'node:path';
            const [dir, revision, binary] = process.argv.slice(1);
            for (const [key, text] of Object.entries(capacityFixtures(revision, binary)))
              writeFileSync(join(dir, key + '.jsonl'), text);
            """, self.root, REVISION, self.capacity_binary,
        ], cwd=ROOT, check=True)
        self.capacity_file = self.root / "capacity.json"
        self.capacity_report = json.loads(subprocess.check_output(
            ["node", ROOT / "scripts/rust-release/capacity.mjs", self.root]))
        capacity = {"file": self.capacity_file.name,
                    "sha256": write_json(self.capacity_file, self.capacity_report)}
        self.bundle = json.loads(subprocess.check_output([
            "node", "--input-type=module", "--eval", """
            import { readFileSync } from 'node:fs';
            import { candidatePlan, candidateReceipt } from './scripts/rust-reference/candidate-reconcile.mjs';
            import { nativeContract } from './scripts/rust-reference/candidate-contract.mjs';
            const read = name => readFileSync('docs/v7/rust/reference/' + name + '.json');
            const frozen = read('traces');
            const plan = candidatePlan(read('catalog'), frozen);
            const [revision, binarySha256, debugBinarySha256, personalAssetSha256] = process.argv.slice(1);
            const base = { revision, binarySha256 };
            const candidate = { ...base, mac: {debugBinarySha256, personalAssetSha256} };
            const receipts = JSON.parse(frozen).map((row, i) => candidateReceipt(plan,
              row.surface === 'mac' ? candidate : base, plan.scenarios[i].producer.path,
              [nativeContract(row).expected]));
            console.log(JSON.stringify({candidate, receipts}));
            """, REVISION, package["binarySha256"], debug["debugBinary"]["sha256"], debug["personalAsset"]["sha256"]], cwd=ROOT))
        self.traces = self.root / "traces.json"
        traces = {**debug, "file": self.traces.name, "target": target, "sha256": write_json(self.traces, self.bundle)}
        self.rows = []
        bindings = {}
        both = {"issue:2625/rust:2", "issue:2625/rust:3", "issue:2630/rust:2"}
        for index, artifact in enumerate(artifacts):
            selected = [(key, rule) for n, (key, rule) in enumerate(self.requirements.items())
                        if key in both or n % 2 == index]
            environment = environments[0]
            if index >= 2:
                environment = environments[index - 1]
                selected = [(key, rule) for key, rule in self.requirements.items()
                            if key in HOST_CASES or (key == CONTAINER_CASE and artifact["channel"] in LINUX)]
            shared = {"revision": REVISION, "artifactSha256": artifact["sha256"],
                      "environmentSha256": json_digest(environment)}
            report = {}
            for key, (checksum, status) in selected:
                assertion = {"criterion": checksum, "status": status, "checkedAt": CHECKED,
                             "steps": "Run the local fixture", "expected": "One result",
                             "observed": "One result", "gaps": []}
                if key in both and index < 2:
                    assertion["macSha256"] = mac["sha256"]
                if key == "issue:2630/rust:2":
                    assertion["tracesSha256"] = traces["sha256"]
                    assertion["clientsSha256"] = clients["sha256"]
                if key in CAPACITY_CHECKS:
                    assertion["capacitySha256"] = capacity["sha256"]
                    assertion["connectionsSha256"] = connections["sha256"]
                if key in DOCUMENT_CHECKS:
                    assertion["documentationSha256"] = documentation["sha256"]
                report[key] = assertion
                observation = {
                    **shared, **assertion, "artifact": artifact["id"], "environment": environment["id"],
                }
                if key == UPDATE_CASE and artifact["channel"] in TARGETS:
                    target = artifact["channel"]
                    package = inspect_archive(self.root / artifact["file"], target, REVISION, dict)
                    system, machine = TARGETS[target]
                    host = {"target": target, "platform": system, "machine": machine, "mode": "update",
                            "candidate": {**package, "archiveSha256": artifact["sha256"]},
                            "previous": {**package, "sourceRevision": "1"*40, "archiveSha256": "2"*64,
                                         "binarySha256": "3"*64},
                            "cleanInstall": True, "emptyPath": True, "workerExecuted": True,
                            "scheduledOnce": True, "rollbackLocked": True,
                            "rollback": {"before": 2, "after": 3, "unreviewed": 8, "planSha256": "4"*64}}
                    path = self.root / f"host-{target}.json"
                    observation["host"] = {"file": path.name, "sha256": write_json(path, host)}
                    assertion["hostSha256"] = observation["host"]["sha256"]
                if key == CONTAINER_CASE and artifact["channel"] in LINUX:
                    package = inspect_archive(self.root / artifact["file"], artifact["channel"], REVISION, dict)
                    binding = make_container_fixture(self.root, observation, package)
                    observation["container"] = binding
                    assertion["containerSha256"] = binding["sha256"]
                if key in bindings:
                    bindings[key].setdefault("additional", []).append(observation)
                else:
                    observation.update(id=key, scope=self.scope["rescoped"].get(key, []))
                    self.rows.append(observation)
                    bindings[key] = observation
            path = self.root / f"{artifact['id']}-proof.json"
            receipt = {"file": path.name, "sha256": write_json(path, {**shared, "results": report})}
            for key, _ in selected:
                binding = bindings[key]
                event = binding if binding["artifact"] == artifact["id"] else binding["additional"][-1]
                event["proof"] = receipt
        self.valid = {
            "schema": 1, "repository": REPO, "milestone": 24, "revision": REVISION,
            "mac": mac, "documentation": documentation, "traces": traces, "clients": clients, "capacity": capacity, "connections": connections, "builtAt": BUILT, "artifacts": artifacts, "environments": environments, "results": self.rows,
        }
        self.key = self.rows[0]["id"]

    def verify(self, fixture):
        return verify_candidate(fixture, self.root, REVISION, self.requirements, self.scope, NOW,
                                dependencies(self.register), useful_checks(self.register))

    def test_complete_candidate_and_human_decision(self):
        latest = self.verify(self.valid)
        # 75 Rust, 822 inherited and the added 7.0 issues except the two trackers.
        added = sum(len(item["criteria"]) for item in self.register["additions"].values() if item["evidence"])
        self.assertEqual(len(self.rows), 897 + added)
        self.assertEqual(latest.hour, 19)
        result_bytes = json_digest(self.valid)
        decision = owner_comment(1950, 12, "\n".join([
            "VERITAS 7.0 Rust technical decision", f"Commit {REVISION}",
            f"Evidence SHA-256 {result_bytes}", "Register SHA-256 " + "b" * 64,
            "Decision Accepted for release review",
        ]))
        verify_decision(decision, 12, REVISION, result_bytes, "b" * 64, latest, NOW)
        bad = [
            (None, "owner comment"),
            ({"author_association": "CONTRIBUTOR"}, "requires human readback"),
            ({"performed_via_github_app": {"id": 1}}, "requires human readback"),
            ({"issue_url": "https://example.invalid"}, "wrong owner comment"),
            ({"body": decision["body"].replace("Accepted for release review", "Hold")}, "human decision absent"),
            ({"body": decision["body"].replace(result_bytes, "c" * 64)}, "human decision absent"),
            ({"created_at": BUILT}, "human decision is stale"),
        ]
        for changed, reason in bad:
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                verify_decision({**decision, **changed} if changed else {}, 12, REVISION,
                                result_bytes, "b" * 64, latest, NOW)

    def test_offline_cli_checks_a_complete_candidate_without_live_signoff(self):
        path = self.root / "manifest.json"
        write_json(path, self.valid)
        verified = subprocess.run([
            sys.executable, "-B", str(Path(__file__).with_name("verify.py")), "preflight",
            "--revision", REVISION, "--evidence", str(path),
        ], capture_output=True, text=True, check=True)
        self.assertIn(f"Verified {len(self.rows)} evidence results, 0 reused", verified.stdout)
        self.assertIn("Live inventory and owner acceptance remain separate", verified.stdout)

    def test_missing_changed_duplicated_unchecked_stale_and_disconnected_results(self):
        changes = [
            ("missing", lambda x: x["results"].pop(0), "Missing required evidence"),
            ("extra", lambda x: x["results"].append({"id": "unrelated"}), "Unexpected evidence"),
            ("duplicate", lambda x: x["results"].append(x["results"][0]), "duplicate"),
            ("criterion", lambda x: x["results"][0].update(criterion="f" * 64), "criterion changed"),
            ("unchecked", lambda x: x["results"][0].update(status="unchecked"), "unchecked"),
            ("revision", lambda x: x["results"][0].update(revision="b" * 40), "outside the candidate history"),
            ("time", lambda x: x["results"][0].update(checkedAt="2026-12-30T19:00:00Z"), "stale or future"),
            ("artifact", lambda x: x["results"][0].update(artifactSha256="f" * 64), "disconnected artifact"),
            ("environment", lambda x: x["environments"][0].update(runtime="changed runtime"), "disconnected environment"),
            ("source", lambda x: x["results"][0].update(observed="changed report"), "disconnected or changed proof"),
            ("gaps", lambda x: x["results"][0].update(gaps=["not run"]), "unresolved gaps"),
            ("scope", lambda x: x["results"][0].update(scope=[45232]), "changed scope exception"),
        ]
        for label, change, reason in changes:
            with self.subTest(label=label):
                fixture = copy.deepcopy(self.valid)
                change(fixture)
                with self.assertRaisesRegex(ValueError, reason):
                    self.verify(fixture)

    def reuse(self, *paths, key="issue:2610/rust:1", built=BUILT, **artifact):
        """Attach one result from an earlier build, then pretend these files changed since."""
        earlier = "1" * 40
        row = next(row for row in self.rows if row["id"] == key)
        source = next(item for item in self.valid["artifacts"] if item["id"] == row["artifact"])
        file = self.root / "earlier.bin"
        file.write_bytes(b"earlier build")
        reused = {"id": "earlier", "channel": source["channel"], "file": file.name, "sha256": content_digest(file),
                  "revision": earlier, "reused": True, "builtAt": built, **artifact}
        self.valid["artifacts"].append(reused)
        shared = {"revision": earlier, "artifactSha256": reused["sha256"],
                  "environmentSha256": row["environmentSha256"]}
        names = ("criterion", "status", "checkedAt", "steps", "expected", "observed", "gaps")
        proof = {**shared, "results": {key: {name: row[name] for name in names}}}
        row.update(shared, artifact="earlier",
                   proof={"file": "earlier.json", "sha256": write_json(self.root / "earlier.json", proof)})
        with patch.object(verify, "changed_paths", return_value=list(paths)):
            return self.verify(self.valid)

    def test_earlier_result_survives_only_unrelated_changes(self):
        self.reuse("mac/Sources/App.swift", "docs/v7/README.md", "crates/veritas-cli/src/main.rs")

    def test_earlier_result_is_rejected_when_its_code_changed(self):
        for path in ("crates/veritas-storage/src/lib.rs", "crates/veritas-core/src/task.rs", "Cargo.lock", "new/file"):
            with self.subTest(path=path):
                self.setUp()
                with self.assertRaisesRegex(ValueError, "later changes invalidate must-pass check"):
                    self.reuse("docs/v7/README.md", path)

    def test_inherited_result_follows_its_own_dependencies(self):
        # Team roles in the browser (#1906): independent of Mac code and docs, not of the page itself.
        key = next(row["id"] for row in self.rows if row["id"].startswith("issue:1906/"))
        self.reuse("mac/Info.plist", "docs/v7/README.md", key=key)
        for path in ("standalone/public/app.js", "crates/veritas-api/src/lib.rs", "crates/veritas-storage/src/lib.rs"):
            with self.subTest(path=path):
                self.setUp()
                with self.assertRaisesRegex(ValueError, "later changes invalidate"):
                    self.reuse(path, key=key)

    def test_measured_and_final_results_are_never_reused(self):
        with self.assertRaisesRegex(ValueError, "stale candidate revision"):
            self.reuse(key="issue:2628/rust:2")
        inherited = next(row["id"] for row in self.rows if row["id"].startswith("issue:1950/"))
        for key in ("issue:2629/rust:1", inherited):
            with self.subTest(key=key):
                self.setUp()
                with self.assertRaisesRegex(ValueError, "invalidate must-pass check 12"):
                    self.reuse(key=key)

    def test_reused_build_cannot_replace_or_postdate_the_candidate(self):
        with self.assertRaisesRegex(ValueError, "newer than the candidate"):
            self.reuse(built=CHECKED)
        self.setUp()
        with self.assertRaisesRegex(ValueError, "invalid reused revision"):
            self.reuse(revision=REVISION)
        self.setUp()
        self.valid["artifacts"][0].update(reused=True, revision="1" * 40, builtAt=BUILT)
        with self.assertRaisesRegex(ValueError, "Distinct direct ZIP and Store PKG"):
            self.verify(self.valid)

    def test_useful_results_are_optional_but_required_ones_are_not(self):
        useful = useful_checks(self.register)
        self.assertIn("issue:2607/rust:1", useful)
        self.valid["results"] = [row for row in self.rows if row["id"] not in useful]
        # Keep proofs and artifacts connected through the remaining rows.
        self.verify(self.valid)
        self.valid["results"] = [row for row in self.rows if row["id"] != "issue:2647/added:3"]
        with self.assertRaisesRegex(ValueError, "Missing required evidence for issue:2647/added:3"):
            self.verify(self.valid)

    def test_connections_reject_short_changed_and_incomplete_results(self):
        binding = self.valid["connections"]
        for name, field, value, reason in [
            ("node-10", "preflight", True, "full run mismatch"),
            ("native-100", "deliveries", 1, "Effect totals"),
            ("node-1", "revision", "0" * 40, "full run mismatch"),
            ("native-recovery", "uncertain", 0, "interrupted recovery"),
            ("node-recovery", "verified", 59999, "interrupted recovery"),
            ("node-recovery", "restoreMs", 17, "differs from retained"),
        ]:
            with self.subTest(name=name, field=field):
                path = self.root / (name + ".json")
                data = path.read_bytes()
                write_json(path, {**json.loads(data), field: value})
                with self.assertRaisesRegex(ValueError, reason):
                    connection_evidence(binding, self.root, REVISION)
                path.write_bytes(data)
        (self.root / binding["storageBinary"]).write_bytes(b"other")
        with self.assertRaisesRegex(ValueError, "Storage test executable: evidence bytes changed"):
            connection_evidence(binding, self.root, REVISION)

    def test_capacity_recomputes_every_pair_for_the_traced_binary(self):
        binding = self.valid["capacity"]

        def check(binary=self.capacity_binary):
            return capacity_evidence(binding, self.root, REVISION, binary)

        self.assertEqual(check(), binding["sha256"])
        with self.assertRaisesRegex(ValueError, "different candidate"):
            check("0" * 64)
        with self.assertRaisesRegex(ValueError, "different candidate"):
            check(self.valid["traces"]["debugBinary"]["sha256"])
        for log in (self.root / f"{workload}-{engine}.jsonl"
                    for workload in ("team", "planning", "scale") for engine in ("node", "rust")):
            data = log.read_bytes()
            log.write_bytes(data + b"\n")
            with self.assertRaisesRegex(ValueError, "Capacity log: evidence bytes changed"):
                check()
            log.write_bytes(data)
        log = self.root / "planning-rust.jsonl"
        lines = log.read_text().splitlines()
        header = json.loads(lines[0])
        header["executableSha256"] = "0" * 64
        lines[0] = json.dumps(header)
        data = log.read_bytes()
        log.write_text("\n".join(lines))
        self.capacity_report["planning"]["rust"]["sha256"] = content_digest(log)
        self.capacity_report["planning"]["rust"]["executableSha256"] = header["executableSha256"]
        binding["sha256"] = write_json(self.capacity_file, self.capacity_report)
        with self.assertRaisesRegex(ValueError, "differs from raw logs"):
            check()
        log.write_bytes(data)
        self.capacity_report["planning"]["rust"].update(sha256=content_digest(log),
                                                        executableSha256=self.capacity_binary)
        self.capacity_report["team"]["rust"]["results"].pop()
        binding["sha256"] = write_json(self.capacity_file, self.capacity_report)
        with self.assertRaisesRegex(ValueError, "differs from raw logs"):
            check()

    def test_clients_require_complete_logs_and_matching_package(self):
        from verify import client_evidence
        binding = self.valid.pop("clients")
        with self.assertRaisesRegex(ValueError, "Missing candidate client"):
            self.verify(self.valid)
        self.valid["clients"] = binding
        target = binding["target"]
        native = {target: inspect_archive(self.root / f"{target}.tar.gz", target, REVISION, dict)}
        for updates, reason in [
            ({"streams": ["paired.jsonl"]}, "Missing client streams"),
            ({"streams": binding["streams"][::-1]}, "bytes changed"),
            ({"webkitSha256": "0" * 64}, "Wrong client candidate"),
            ({"target": next(iter(LINUX))}, "packaged Mac"),
        ]:
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                client_evidence({**binding, **updates}, self.root, REVISION, native)
        path = self.root / "paired.jsonl"
        lines = path.read_text().splitlines()
        header = json.loads(lines[0])
        header["selected"].pop()
        lines.pop(-2)
        lines[0] = json.dumps(header)
        path.write_text("\n".join(lines) + "\n")
        summary = self.root / binding["file"]
        report = json.loads(summary.read_text())
        report["reports"][0]["sha256"] = content_digest(path)
        report["reports"][0]["cases"] -= 1
        binding["sha256"] = write_json(summary, report)
        with self.assertRaisesRegex(ValueError, "incomplete client evidence"):
            client_evidence(binding, self.root, REVISION, native)
        with self.assertRaisesRegex(ValueError, "disconnected client evidence"):
            self.verify(self.valid)

    def test_candidate_traces_require_matching_package_and_every_observation(self):
        binding = self.valid.pop("traces")
        with self.assertRaisesRegex(ValueError, "Missing candidate trace bundle"):
            self.verify(self.valid)
        self.valid["traces"] = binding
        for label, alter in [
            ("missing", lambda b: b["receipts"].pop()),
            ("duplicate", lambda b: b["receipts"].append(b["receipts"][0])),
            ("other Mac", lambda b: b["candidate"]["mac"].update(debugBinarySha256="0" * 64)),
            ("other binary", lambda b: b["candidate"].update(binarySha256="0" * 64)),
            ("changed", lambda b: b["receipts"][0]["traces"][0]["events"][0].update(status=0)),
        ]:
            with self.subTest(label=label):
                bundle = copy.deepcopy(self.bundle)
                alter(bundle)
                binding["sha256"] = write_json(self.traces, bundle)
                with self.assertRaisesRegex(ValueError, "Invalid or incomplete candidate traces"):
                    self.verify(self.valid)
        self.bundle["receipts"].reverse()
        binding["sha256"] = write_json(self.traces, self.bundle)
        with self.assertRaisesRegex(ValueError, "disconnected candidate traces"):
            self.verify(self.valid)

    def test_changelog_history_stays_as_published(self):
        older = verify.earlier_versions(REVISION)
        self.assertIn(b"## [6.4.0]", older)
        self.assertNotIn(b"## [7.0.0]", older)
        for text in (b"# Changelog\n", b"# Changelog\n\n## Earlier versions\n"):
            with patch("verify.subprocess.check_output", return_value=text):
                with self.assertRaisesRegex(ValueError, "history is missing"):
                    verify.earlier_versions(REVISION)

    def test_documentation_must_cover_exact_inventory_and_channels(self):
        self.valid.pop("documentation")
        with self.assertRaisesRegex(ValueError, "Missing documentation evidence"):
            self.verify(self.valid)
        for label, change, reason in [
            ("missing file", lambda f: f["findings"].pop(0), "Missing documentation checks"),
            ("missing channel", lambda f: f["findings"].pop(), "Missing documentation checks"),
            ("duplicate", lambda f: f["findings"].append(f["findings"][0]), "duplicate documentation"),
            ("stale", lambda f: f.update(inventoryId="0" * 64), "Stale documentation"),
            ("blank", lambda f: f["findings"][0].update(evidence=" "), "evidence or reason"),
            ("failed", lambda f: f["findings"][0].update(result="fail"), "Incomplete documentation"),
            ("blocked", lambda f: f["findings"][-1].update(result="blocked"), "Incomplete documentation"),
            ("skipped", lambda f: f["findings"][-1].update(result="not-applicable"), "Incomplete documentation"),
            ("changed", lambda f: f["findings"][0].update(evidence="changed"), "disconnected documentation"),
        ]:
            with self.subTest(label=label):
                findings = copy.deepcopy(self.findings)
                change(findings)
                self.valid["documentation"] = {"file": self.docs.name, "sha256": write_json(self.docs, findings)}
                with self.assertRaisesRegex(ValueError, reason):
                    self.verify(self.valid)

    def test_mutated_artifact_and_proof_bytes(self):
        proof = self.root / self.rows[0]["proof"]["file"]
        actual = proof.read_bytes()
        proof.write_bytes(actual + b" ")
        with self.assertRaisesRegex(ValueError, "evidence bytes changed"):
            self.verify(self.valid)
        proof.write_bytes(actual)
        artifact = self.root / self.valid["artifacts"][0]["file"]
        artifact.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Artifact mac-direct: evidence bytes changed"):
            self.verify(self.valid)

    def test_proof_path_outside_evidence(self):
        self.rows[0]["proof"] = {"file": "../outside.json", "sha256": "f" * 64}
        with self.assertRaisesRegex(ValueError, "outside the evidence directory"):
            self.verify(self.valid)

    def test_wrong_mac_package_content(self):
        for artifact in self.valid["artifacts"][:2]:
            path = self.root / artifact["file"]
            original = path.read_bytes()
            path.write_bytes(b"wrong")
            artifact["sha256"] = content_digest(path)
            with self.assertRaisesRegex(ValueError, "Invalid direct Mac package|Truncated Store package"):
                self.verify(self.valid)
            path.write_bytes(original)
            artifact["sha256"] = content_digest(path)

    def test_signed_installed_mac_evidence(self):
        for change in [
            lambda r: r["installed"]["direct"].update(links=854),
            lambda r: r["installed"]["testflight"].update(sha256="a"*64),
            lambda r: r["personal"]["rows"].pop(),
            lambda r: r["personal"]["rows"][3].update(planBytes=47),
            lambda r: r["installed"]["direct"].update(revision="0"*40),
            lambda r: r["packages"].update(storePkg="f"*64),
        ]:
            report = copy.deepcopy(self.mac)
            change(report)
            self.valid["mac"]["sha256"] = write_json(self.root / "mac.json", report)
            with self.assertRaisesRegex(ValueError, "Invalid signed Mac"):
                self.verify(self.valid)
        self.valid["mac"]["sha256"] = write_json(self.root / "mac.json", self.mac)
        row = next(row for row in self.rows if row["id"] == "issue:2625/rust:2")
        row["additional"][0].pop("macSha256")
        with self.assertRaisesRegex(ValueError, "disconnected Mac qualification"):
            self.verify(self.valid)

    def test_separate_proof_for_each_mac_channel(self):
        row = next(row for row in self.rows if row["id"] == "issue:2625/rust:2")
        row.pop("additional")
        with self.assertRaisesRegex(ValueError, "separate evidence required for both Mac channels"):
            self.verify(self.valid)

    def test_host_update_requires_matching_packages_and_rollback(self):
        row = next(item for item in self.rows if item["id"] == UPDATE_CASE)
        hosts = [item for item in row["additional"] if "host" in item]
        self.assertEqual(len(hosts), len(TARGETS))
        binding = hosts[0].pop("host")
        with self.assertRaisesRegex(ValueError, "missing host report"):
            self.verify(self.valid)
        report = json.loads((self.root / binding["file"]).read_bytes())
        candidate = report["candidate"]
        for change in ({"mode": "restart"}, {"machine": "unknown"}, {"workerExecuted": False},
                       {"candidate": {**candidate, "archiveSha256": "0"*64}},
                       {"previous": {**report["previous"], "binarySha256": candidate["binarySha256"]}},
                       {"rollback": None}, {"rollback": {**report["rollback"], "after": 2}},
                       {"rollback": {**report["rollback"], "unreviewed": True}}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                check_host_report({**report, **change}, report["target"], candidate)

    def test_linux_requires_own_installed_container_proof(self):
        row = next(item for item in self.rows if item["id"] == CONTAINER_CASE)
        linux = [item for item in row["additional"] if "container" in item]
        self.assertEqual(len(linux), 2)
        for first, other in (linux, linux[::-1]):
            saved = first.pop("container")
            with self.assertRaisesRegex(ValueError, "Missing installed OCI"):
                self.verify(self.valid)
            first["container"] = other["container"]
            with self.assertRaisesRegex(ValueError, "different revision or target"):
                self.verify(self.valid)
            first["container"] = saved

    def test_native_host_package_and_observations(self):
        for key in sorted(HOST_CASES | {CONTAINER_CASE}):
            with self.subTest(key=key):
                fixture = copy.deepcopy(self.valid)
                row = next(item for item in fixture["results"] if item["id"] == key)
                row["additional"].pop()
                with self.assertRaisesRegex(ValueError, "separate evidence required"):
                    self.verify(fixture)
        self.valid["artifacts"].pop()
        with self.assertRaisesRegex(ValueError, "Missing required native"):
            self.verify(self.valid)

    def test_native_observation_must_use_matching_host(self):
        row = next(item for item in self.rows if item["id"] == "issue:2626/rust:2")
        item = row["additional"][-1]
        other = self.valid["environments"][0]
        item.update(environment=other["id"], environmentSha256=json_digest(other))
        with self.assertRaisesRegex(ValueError, "wrong platform or architecture"):
            self.verify(self.valid)

    def test_native_package_requires_reviewed_guide_and_licenses(self):
        path = self.root / "stale.tar.gz"
        target = next(iter(TARGETS))
        for name in ("RUNTIME.md", "LICENSE", "notices/Lucide-LICENSE"):
            with self.subTest(name=name):
                native_package(path, target, stale_file=name)
                with self.assertRaisesRegex(ValueError, "differs from the reviewed source"):
                    inspect_archive(path, target, REVISION, dict)

    def test_native_package_refuses_test_providers(self):
        path = self.root / "fixtures.tar.gz"
        target = next(iter(TARGETS))
        for mark in (b"VERITAS_SYNTHETIC_CHAT", b"fixture-v1"):
            # The second position splits the text across two reads.
            for start in (0, 1048576 + 64 - 20 - 4):
                with self.subTest(mark=mark, start=start):
                    native_package(path, target, contains=bytes(start) + mark + bytes(64))
                    with self.assertRaisesRegex(ValueError, "test providers or fixture checks"):
                        inspect_archive(path, target, REVISION, dict)

    def test_dirty_stale_or_changed_native_payload(self):
        path = self.root / "native-test.tar.gz"
        target = next(iter(TARGETS))
        for changes in ({"dirtyRehearsal": True}, {"sourceRevision": "0" * 40},
                        {"binarySha256": "0" * 64}, {"lockfileSha256": "f" * 64}):
            with self.subTest(changes=changes):
                native_package(path, target, **changes)
                with self.assertRaisesRegex(ValueError, "dirty, mismatched or stale"):
                    inspect_archive(path, target, REVISION, dict)
        with self.assertRaisesRegex(ValueError, "wrong executable architecture"):
            inspect_archive(path, "x86_64-apple-darwin", REVISION, dict)

    def test_missing_distribution_and_unknown_revision(self):
        old = self.valid["artifacts"].pop(1)
        with self.assertRaisesRegex(ValueError, "Distinct direct ZIP and Store PKG"):
            self.verify(self.valid)
        self.valid["artifacts"].append(old)
        self.valid["revision"] = "b" * 40
        with self.assertRaisesRegex(ValueError, "Candidate revision changed"):
            self.verify(self.valid)


class ScopeAndReuse(unittest.TestCase):
    def test_paths_select_the_approved_checks(self):
        for path, expected in {
            "docs/v7/README.md": {10}, "docs/mac/index.html": {7, 10}, "mac/Info.plist": {7},
            "docs/v7/examples/open_items.py": {4, 8, 10}, "standalone/public/app.js": {5, 7, 8},
            "crates/veritas-worker/src/lib.rs": {4, 8, 9}, "packaging/native/compose.yaml": {8},
            "crates/veritas-mac-bridge/src/lib.rs": {5, 7},
        }.items():
            with self.subTest(path=path):
                self.assertEqual(affected([path]), expected | {12})
        for unknown in ("standalone/server.js", "rust-toolchain.toml", "README.md.exe", "crates/new/src/lib.rs"):
            self.assertEqual(affected([unknown]), EVERY)
        self.assertEqual(affected([]), {12})

    def test_changed_paths_follow_history_and_include_renames(self):
        with tempfile.TemporaryDirectory() as root:
            def git(*args):
                return subprocess.check_output(["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                                                "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", *args],
                                               cwd=root, text=True, stderr=subprocess.DEVNULL).strip()
            git("init", "-q")
            (Path(root) / "old name").write_text("same")
            git("add", ".")
            git("commit", "-qm", "one")
            first = git("rev-parse", "HEAD")
            git("mv", "old name", "new")
            git("commit", "-qm", "two")
            second = git("rev-parse", "HEAD")
            self.assertEqual(changed_paths(root, first, second), ["new", "old name"])
            with self.assertRaisesRegex(ValueError, "outside the candidate history"):
                changed_paths(root, second, first)

    def test_inherited_map_is_pinned_and_follows_the_build(self):
        register = load_register()[0]
        inherited = {key: set(groups) for key, groups in dependencies(register).items()
                     if "/rust:" not in key and "/added:" not in key}
        self.assertEqual(len(inherited), 822)
        for path in ("crates/veritas-core/src/task.rs", "crates/veritas-storage/src/lib.rs",
                     "crates/veritas-api/src/lib.rs", "standalone/public/app.js", "Cargo.lock"):
            with self.subTest(path=path):
                self.assertTrue(all(groups & affected([path]) for groups in inherited.values()))
        with self.assertRaisesRegex(ValueError, "Inherited dependency map changed"):
            dependencies({**register, "inherited": "0" * 64})

    def test_scope_map_must_match_criteria_and_owner_decision(self):
        register = load_register()[0]
        for change, reason in [
            (lambda r: r["mustPass"].pop("issue:2610/rust:1"), "Must-pass map"),
            (lambda r: r["mustPass"].update({"issue:2610/rust:1": [13]}), "Must-pass map"),
            (lambda r: r["nonblocking"].update({"2610": [1]}), "Must-pass map"),
            (lambda r: r["nonblocking"].update({"2610": [4]}), "unknown nonblocking"),
            (lambda r: r.update(scopeDecision=1), "Missing owner scope decision"),
        ]:
            with self.subTest(reason=reason):
                changed = copy.deepcopy(register)
                change(changed)
                with self.assertRaisesRegex(ValueError, reason):
                    check_scope(changed)


class LiveInventory(unittest.TestCase):
    def setUp(self):
        milestone = {"number": 24, "title": "v7.0.0", "description": "Retained release scope"}
        rows = {}
        graph = {}
        entries = []
        rust = {"2605": ["Accept the Rust port"], "2607": ["Check the task"]}
        for number, body, parent, blockers, children in [
            (1950, "- [x] Review the candidate", None, [2605], []),
            (2211, "Keep the hold open", None, [2605], []),
            (2605, "- [x] Accept the Rust port", None, [2607], [2607]),
            (2607, "- [x] Check the task", 2605, [], []),
            (2647, "- [x] Host a team\n- [ ] Optional", None, [], []),
            (3010, "Fixture PR", None, [], []),
        ]:
            title = f"Fixture item {number}"
            row = {"number": number, "title": title, "body": body, "milestone": milestone, "state": "open"}
            if number == 3010:
                row["pull_request"] = {}
            else:
                graph[number] = {"parent": parent, "blockedBy": blockers[:], "subIssues": children[:]}
            rows[number] = row
            if number == 2647:
                continue
            entries.append({"source": f"issue:{number}", "kind": "PR" if number == 3010 else "Issue",
                            "title": digest(title), "blockedBy": blockers, "subIssues": children})
        milestone["open_issues"] = len(rows)
        milestone["closed_issues"] = 0
        exception = owner_comment(2211, 4, "Retain current recovery checks")
        followup = {"number": 2509, "title": "Fictional participant follow-up", "body": "Keep independent", "milestone": None}
        self.register = {
            "rust": rust, "releaseReview": {"13": "Review the candidate"},
            "milestone": {"number": 24, "title": milestone["title"], "description": digest(milestone["description"])},
            "normalizedBodies": {str(n): body_digest(row["body"]) for n, row in rows.items() if n != 2647},
            "additions": {"2647": {"title": digest("Fixture item 2647"), "body": body_digest(rows[2647]["body"]),
                                   "evidence": True, "criteria": ["Host a team", "Optional"]}},
            "nonblocking": {"2647": [2]},
            "scope": {"comments": {"4": {"issue": 2211, "body": digest(exception["body"])}},
                      "nonblockingFollowups": {"2509": {"title": digest(followup["title"]), "body": body_digest(followup["body"])}}},
        }
        self.catalog = {"entries": entries}
        self.snapshot = milestone, rows, graph, {"4": exception}, {"2509": followup}

    def compare(self, fixture):
        return compare_live(self.register, self.catalog, {}, fixture)

    def test_complete_and_unchecked(self):
        self.assertEqual(self.compare(self.snapshot), [])
        self.snapshot[1][2607]["body"] = "- [ ] Check the task"
        self.assertEqual(self.compare(self.snapshot), ["#2607 check 1"])
        self.snapshot[1][2647]["body"] = "- [ ] Host a team\n- [ ] Optional"
        self.assertEqual(self.compare(self.snapshot), ["#2607 check 1", "#2647 check 1"])

    def test_membership_parent_blocker_checklist_and_scope_changes(self):
        def replace_member(snapshot):
            rows = snapshot[1]
            rows[4000] = rows.pop(3010)
        mutations = [
            ("membership", replace_member, "membership changed"),
            ("pagination", lambda x: x[0].update(open_issues=200), "pagination is incomplete"),
            ("parent", lambda x: x[2][2607].update(parent=1950), "#2607: parent link changed"),
            ("blocker", lambda x: x[2][2605].update(blockedBy=[]), "#2605: blockedBy changed"),
            ("child", lambda x: x[2][2605].update(subIssues=[]), "#2605: subIssues changed"),
            ("checklist", lambda x: x[1][2607].update(body="- [x] Changed"), "#2607: checklist text or order changed"),
            ("added body", lambda x: x[1][2647].update(body="- [x] Host a team\n- [ ] Optional\nMore"), "#2647: body or scope changed"),
            ("added link", lambda x: x[2][2647].update(parent=2605), "#2647: issue links changed"),
            ("scope", lambda x: x[3]["4"].update(body="New scope"), "#2211: scope comment"),
            ("scope follow-up", lambda x: x[4]["2509"].update(body="New scope"), "#2509: scope follow-up changed"),
            ("hold", lambda x: x[1][2211].update(state="closed"), "keep release readiness and the hold open"),
        ]
        for label, mutate, reason in mutations:
            with self.subTest(label=label):
                fixture = copy.deepcopy(self.snapshot)
                mutate(fixture)
                with self.assertRaisesRegex(ValueError, reason):
                    self.compare(fixture)


if __name__ == "__main__":
    unittest.main()
