# Validate the Rust evidence for VERITAS 7.0

[RS22](https://github.com/BradGroux/veritas-kanban/issues/2629) checks current release evidence against the [Rust register](register.json) and the unchanged [RS00 reference](../reference/catalog.json). A passing check feeds the integrated review under [RS23](https://github.com/BradGroux/veritas-kanban/issues/2630). Publication still requires a separate maintainer decision, Apple approval and resolution of the [release hold](https://github.com/BradGroux/veritas-kanban/issues/2211).

The register contains the original 75 Rust checks. It pins the reference revision and inherited inventories with 389 milestone items and 823 frozen criteria and tracking entries. The 897 pre-release results include the 75 Rust checks and 822 inherited entries. One inherited check remains scheduled for after publication. Record evidence for retained behavior in each of the 16 rescoped entries and cite the approved decision. Their disposition is `rescoped`. The human reader and external qualification follow-ups remain out of the milestone. Keep the three unverified external routes disabled and retain the local and worker checks.

## Apply the approved scope

The maintainer approved the 7.0 scope in [#2641](https://github.com/BradGroux/veritas-kanban/issues/2641). The register records it without changing the frozen reference.

- `scopeDecision` names the owner comment. Its text is fingerprinted under `scope.comments`.
- `additions` holds the issues added to the milestone after the reference was frozen, with their title, body and criteria. Each needs evidence except the three trackers, #2641, #2646 and #2695.
- `nonblocking` lists criteria that are useful but don't block. Their evidence and checkboxes are optional. If you include a result, it must pass. Record a failure in its issue, and check whether it also breaks a must-pass check.
- `mustPass` links each required criterion to the numbered checks in #2641.

The 822 inherited entries keep their wording and still need a result each. [`inherited.json`](inherited.json) links them to the same numbered checks. It starts from the work areas in the [RS00 reference](../reference/catalog.json) and adds any surface named in the criterion or its issue title. The register holds its SHA-256.

## Reuse an earlier result

A required criterion can use a result from an earlier commit when no later change affects its must-pass checks. [`reuse.py`](../../../../scripts/rust-release/reuse.py) maps changed files to checks. A file it doesn't recognize invalidates everything.

Add the earlier package to `artifacts` with `"reused": true`, its own `revision` and `builtAt`. Give the result and its proof that same revision. The commit must be in the candidate's history. A change to shared code, storage, the server API, the browser interface or locked dependencies invalidates every inherited result. Release and sign-off entries never reuse one.

Packages, installed Mac checks, containers, capacity, connections, documentation, traces, client logs and final sign-off always need the final candidate. A reused package never stands in for a candidate package.

## Bind the native comparison

Use the [native comparison commands](../reference/README.md#compare-a-rust-candidate) with the exact executable from the tested Mac host archive. Store the private bundle’s relative `file`, `sha256` and host `target` in the manifest’s `traces` object. The target is `aarch64-apple-darwin` or `x86_64-apple-darwin`. Keep the two private debug files alongside the bundle. Add a `debugBinary` object and a `personalAsset` object under `traces`, each with its relative `file`, `sha256` and source `revision`. Include the bundle digest as `tracesSha256` in every RS23.2 observation and matching proof entry.

Preflight compares the submitted events again with the current plan, verifies the candidate revision and checks the binary against the archive. The debug checks use their own executable and Personal asset hashes. Both installed channels still require separate proof.

## Check capacity measurements

Follow the [capacity guide](../../../../standalone/CAPACITY.md) with the packaged `vk` executable from the Mac host archive selected by `traces.target`. The file in `traces.debugBinary` runs the Swift desktop checks only. Save `capacity.json` beside all six raw logs. Set `capacity.file` to the report path relative to the evidence directory and `capacity.sha256` to its digest. Include that digest as `capacitySha256` on each of the three #2627 Rust observations and matching proof entries.

Preflight recomputes the team, planning and scale reports from the logs. It checks the revision, executable, Node driver, machine details, workload counts and budgets. Short fixture runs cannot qualify. Record the actual host and power settings, review unsupported sizes and explain each refusal.

Follow [Compare connection timings](../../../../standalone/CAPACITY.md#compare-connection-timings) on Darwin. Keep `connections.json`, all 11 inputs and the storage test executable in the evidence directory. Record the report’s relative path and digest in `connections.file` and `connections.sha256`. Record the executable’s relative path in `connections.storageBinary`. Include `connectionsSha256` beside `capacitySha256` in all three observations and proofs. The verifier reads the saved measurements for 1, 10 and 100 requests per second and both 60,000-row recoveries. It checks that one interrupted job remains uncertain on each engine. It does not run the retained executable.

When the comparison format changes, keep the original logs, binary and report. Recompute a separate report from those same inputs and update its digest in the manifest, observations and proofs together. This preserves the original revision. It cannot qualify a different executable. A reported overrun at 100 requests per second describes the observed limit even when reconciliation succeeds.

## Check retained clients

Use the [client checks](../NATIVE.md#reproduce-compatibility-and-load-checks) with the executable from the tested Mac host archive and the same Node version used for discovery. Keep the raw JSONL logs private. In the manifest’s `clients` object, record the summary’s relative `file` and `sha256`, the Mac archive `target`, the reviewed WebKit executable’s `webkitSha256` and an ordered `streams` array of relative log paths. Use the order shown in the summary’s `reports`. Include failed runs before their retries. Copy the summary digest to `clientsSha256` in each RS23.2 observation and matching proof.

The validator discovers current test registrations and reads the logs offline. It checks each case and nested result against the packaged host and compares the entire regenerated summary. It does not launch browsers or workers. Installed providers, archive checks, companion programs and separately enabled branches still need their own evidence.

## Run the checks

From the repository root, use Python 3.11 or newer. Candidate evidence checks also use the repository’s Node toolchain for the existing Mac verification scripts. Live reads use the authenticated GitHub CLI. Keep raw reports, packages and the candidate manifest in a private directory outside the checkout.

```sh
python3 -B scripts/rust-release/test_verify.py
python3 -B scripts/rust-release/verify.py preflight
python3 -B scripts/rust-release/verify.py inventory
```

Preflight uses local files. Inventory is read-only against GitHub and compares the full milestone, title and prose fingerprints, parent links, blocker sets, ordered checklists and approved scope notes. It reports unchecked criteria without treating them as accepted. Checkbox state may advance without changing the frozen wording. Reconcile changed membership, requirements and scope against the approved source in a separate review. Keep the historical inventories in place.

Once you have qualified the complete candidate, run preflight against its evidence. After the live checklist is complete, an owner decision can be read back with the live sign-off command.

```sh
revision=$(git rev-parse HEAD)
python3 -B scripts/rust-release/verify.py preflight --revision "$revision" --evidence "$evidence/manifest.json"
python3 -B scripts/rust-release/verify.py signoff --revision "$revision" --evidence "$evidence/manifest.json" --decision-comment "$comment_id" \
  --direct-app "$direct_app" --testflight-app "$testflight_app" --native-evidence "$native_json"
```

Live sign-off needs a clean checkout at the tested commit, the complete current milestone and an explicit decision by the repository owner. The command reads the comment on [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950) and compares its exact content, author and date. Use the full commit and the SHA-256 hashes of the manifest and register files.

```text
VERITAS 7.0 Rust technical decision
Commit <full commit>
Evidence SHA-256 <candidate manifest hash>
Register SHA-256 <Rust register hash>
Decision Accepted for release review
```

## Verify both installed Mac channels

This step requires the notarized and stapled direct ZIP, signed Store installer, extracted Developer ID app, installed TestFlight app and current [WebKit capture](../../mac-acceptance.md) for the same build. A local test signature cannot qualify an installed distribution. Collect only after these artifacts are available. Keep the ZIP, PKG and report under the private evidence directory.

```sh
node scripts/rust-release/mac.mjs collect "$revision" "$direct_zip" "$store_pkg" \
  "$native_json" "$direct_app" "$testflight_app" > "$evidence/mac.json"
```

The collector checks the package signatures, channel identity, entitlements, shared build, executable layout and WebKit images. It runs the existing personal exercises before and after restart in both themes and checks all 855 project links on each installed channel. It records the package hashes, installed bundle digests, capture hash and exercise results.

Set the manifest’s `mac` object to the report’s relative `file` and `sha256`. Put that digest in `macSha256` on each Mac observation and its matching proof entry for RS18.2, RS18.3 and RS23.2. Use the actual macOS architecture, `arm64` or `x86_64`. Offline preflight checks the archive structure, revision, build and saved results. Live sign-off checks both installed apps and the original packages and capture again. It does not rerun the app exercises. Record separate evidence for system pickers, assistive technology, external actions, installation continuity and rollback.

## Verify native packages

Keep the signed Mac application records separate from the server and CLI archives. Use each full Rust target below as the archive’s `channel`. Artifact IDs use dashes in place of underscores. Set platform and architecture to the system actually tested. Describe hardware, virtualization, resource limits and any translation in the environment details.

| Native archive channel | Platform | Architecture |
| --- | --- | --- |
| `aarch64-apple-darwin` | macOS | arm64 |
| `x86_64-apple-darwin` | macOS | x86_64 |
| `aarch64-unknown-linux-musl` | Linux | arm64 |
| `x86_64-unknown-linux-musl` | Linux | x86_64 |

Record separate observations for all four archives on RS01.2, RS16.2, RS19.1, RS19.3 and RS23.2. RS19.2 requires both Linux targets. For each container, identify its image digest and match its installed executable and served Personal module to that archive. Record the actual constrained ARM host separately. Keep the signed app checks on RS23.2 as well.

The validator reads each archive without installing it. It compares the revision, compiler pin, lockfile, target, executable architecture and hash. It checks for the runtime guide, licenses, Rust notices and the dependency notice files named in the archive. Use a checkout with the tested lockfile and toolchain. These checks do not prove an archive runs or that the dependency list is exhaustive. Preserve the offline package build inventory and installation results.

On a matching host, use the following command with trusted local archives. Obtain the full commit IDs and reviewed SHA-256 values independently. The checkout must contain the corresponding Git objects. This launches local processes and uses disposable storage. When the previous preview uses the system default permissions for temporary backup folders, run the upgrade in a subshell with `umask 077`. Check the candidate separately with the normal host permissions. The update compares all earlier backup metadata and permits only the addition of the exact list of excluded access fields. Omitting `--previous` checks restart only. An update requires two different revisions and executables.

```sh
python3 -B scripts/rust-release/host.py "$target" \
  --candidate "$archive" "$revision" "$digest" \
  --previous "$old_archive" "$old_revision" "$old_digest" > "$evidence/host-$target.json"
```

Start with an existing private evidence directory. The check uses an empty search path. It creates a fresh candidate workspace and runs a checklist worker. In a separate workspace it upgrades the previous build, verifies the served module, replays a scheduling receipt and saves an edit. Offline rollback must flag the new work for review. The previous executable must reject the old login on a locked restore. Use [the migration rehearsal](../MIGRATION.md) for full rollback and access recovery.

For each RS19.3 native observation, set `host` to an object with the report’s relative `file` and `sha256`. Put that digest in the proof result as `hostSha256`. Keep the previous archive with the evidence. Preflight checks the recorded previous identity and compares the candidate with the supplied archive. It does not rerun the installation or authenticate the previous archive.

## Record evidence

Use UTF-8 JSON and UTC timestamps in the form `2026-12-31T19:00:00Z`. Use relative paths for proof files and artifacts. The manifest and reports must exclude credentials, personal data and signing secrets.

| Record | Fields |
| --- | --- |
| Manifest | `schema` set to 1, `repository` set to `BradGroux/veritas-kanban`, `milestone` set to 24, tested `revision`, `builtAt`, `artifacts`, `environments`, `mac`, `documentation`, `traces`, `clients`, `capacity`, `connections` and `results` |
| Artifact | Unique `id`, `revision`, `file`, `sha256` and release `channel`. Supply distinct `mac-direct` ZIP and `mac-store` PKG artifacts. Use other channel values for the additional native artifacts under test. |
| Environment | Unique `id`, `platform`, `architecture`, `runtime` and `details`. Include version and setup details someone else can reproduce. Compute the environment digest from compact UTF-8 JSON with keys sorted and literal Unicode. |
| Result | Criterion `id`, exact `criterion` SHA-256, candidate `revision`, `status` of `passed` or `rescoped`, scope comment IDs in `scope` when prescribed, and one observation. Use `additional` for more artifact and environment observations of the same criterion. |
| Observation | `artifact`, `artifactSha256`, `environment`, `environmentSha256`, `checkedAt`, `steps`, `expected`, `observed`, `gaps` and `proof` with `file` and `sha256`. A passing or rescoped result requires an empty `gaps` list. |
| Proof file | `revision`, `artifactSha256`, `environmentSha256` and a `results` object keyed by criterion ID. Each value contains the exact `criterion`, `status`, `checkedAt`, `steps`, `expected`, `observed` and `gaps` from the observation. A file may cover several checks on the same artifact and environment. |

Rust criterion IDs follow `issue:<number>/rust:<one-based number>`. Use the SHA-256 of the exact criterion text in the register. Inherited IDs and fingerprints come from the `rules` list in the RS00 catalog. RS18.2, RS18.3 and RS23.2 require separately bound observations for both Mac packages. Use the full scope and original owner to identify the fixtures each row needs. Retain failed attempts in the evidence record. After a verified retest, link the passing observation to the outcome for that row.

The verifier checks declarations, scope sources, file bytes and the owner decision. The underlying release procedures still establish the observations. Use the current [packaged acceptance procedure](../../mac-acceptance.md), both signed builds, applicable provider trials and the full original local verification plan.

## Bind the documentation review

Use the completed [documentation findings](../DOCUMENTATION.md#bind-local-observations-to-a-revision) for this commit. Set the manifest’s `documentation` object to the relative `file` and `sha256` of that findings file. If the reviewer included extra paths, list them in `documentation.include` exactly as supplied to the inventory command. Keep the tested commit and baseline Git objects available offline.

Each observation for RS21.1–3 and RS23.1 and its matching proof entry must include `documentationSha256` equal to that file’s digest. A summary or a pending ledger cannot stand in for the findings. The validator rebuilds the inventory from Git. It checks the inventory ID, original historical file bytes and modes, and every required file and channel result. Each finding needs an evidence reference. A reviewer can record `not-applicable` with a reason only for a file’s examples, media accessibility or candidate media claims. All channels need passing results. Keep the underlying reports available for human review. Publication checks remain separate.

## Decisions

| Choice | Alternative | Reason |
| --- | --- | --- |
| Separate Rust register referencing the frozen membership and original checks | Replace or rewrite the original ledgers | Preserve historical evidence and exception wording while requiring new results on the native candidate. |
| Read-only live inventory and separate owner sign-off | Use a cached issue export or infer acceptance from checked boxes | Detect current changes and require the owner to review the exact evidence and artifact set. |
| Group proof records by artifact and environment | Bind every requirement to one generic test report | Reuse the same output when applicable and require separate observations where the distribution or runtime differs. |
| Check explicit exclusions and retain the after-publication item | Treat skipped work as a pass or require publication before readiness | Preserve approved boundaries, keep local verification in force and retain the later readback requirement. |

## Verification recorded for RS22

On macOS 27.2.1 on Apple silicon with Python 3.15.3, the offline source preflight and nine focused tests passed. A complete synthetic candidate exercised 897 results, both Mac channels and the owner-decision format. Negative fixtures rejected missing, changed, duplicate, unchecked, stale and disconnected records, changed scope decisions and an absent or mismatched owner decision.

The authenticated, read-only milestone comparison matched all 389 entries at the time of this review. It found 76 unchecked criteria, including 75 Rust checks and the release review requirement on #1950. No real release candidate evidence or owner decision was used. Keep the release on hold.

### Record the Linux container checks

For RS19.2, use a separate disposable Docker context on each matching Linux host. Prepare the clean native archive, its environment JSON and the local OCI layout of the same image under the evidence root. Use the platform manifest digest, including `sha256:`, and the Personal module hash from the archive. Keep the layout with the receipt. Some Docker versions identify containers by the image index. In that case the receipt must also show the same platform manifest on first start, restart and restore. The index must contain that manifest. The verifier reads plain or gzip layers locally.

```sh
python3 -B packaging/native/verify-container.py "$context" "$image" "$wasm_digest" \
  --receipt "$evidence/$target.json" --evidence-root "$evidence" \
  --oci-layout "$evidence/$target-layout" --image-digest "$image_digest" \
  --native-archive "$archive" --environment "$environment_json" \
  --target "$target" --revision "$revision"
```

Copy the printed observation fields into that target’s record. Preserve the exact `checkedAt`, `artifactSha256`, `environmentSha256` and `container` values. Set the matching proof result’s `containerSha256` to the receipt hash in `container.sha256`. The verifier compares the image, installed executable, served module, restart, backup and restored task. Run the update rehearsal separately. The synthetic tests in `scripts/rust-release/test_oci.py` check the verifier alone.

### Reopen the previous container after a native trial

For [#2367](https://github.com/BradGroux/veritas-kanban/pull/2367), keep the pinned Node 24 image available until the old runtime is retired. Use the same disposable local Docker context and native image as above. Build the reference from the frozen checkout in a new temporary directory. The build needs access to the pinned base image and locked dependencies. Use a unique tag and keep the image ID in the private record.

```sh
(
  set -eu
  ref=12a54909d7841ff91eff2b616afe9abde95e8446
  work=$(mktemp -d)
  tag="vk-reference:$(basename "$work")"
  git archive "$ref:standalone" > "$work/source.tar"
  mkdir "$work/source"
  tar -xf "$work/source.tar" -C "$work/source"
  docker --context "$context" build --label "org.opencontainers.image.revision=$ref" \
    -t "$tag" "$work/source"
  trap 'docker --context "$context" image rm "$tag"' EXIT
  python3 -B packaging/native/verify-container.py "$context" "$image" "$wasm_digest" \
    --reference-image "$tag"
)
```

Remove the temporary build directory and disposable profile after checking for retained data. The check keeps the old image offline on an independent volume while the native service runs. It reopens the original session and compares the workspace, revision and task, even when the trial fails. Preserve both errors if recovery also fails. This covers the return to untouched storage. Use [rollback review](../MIGRATION.md) to account for work accepted after cutover. Record this drill separately from the native image receipt.
