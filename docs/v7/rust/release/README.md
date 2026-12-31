# Validate the Rust evidence for VERITAS 7.0

[RS22](https://github.com/BradGroux/veritas-kanban/issues/2629) checks current release evidence against the [Rust register](register.json) and the unchanged [RS00 reference](../reference/catalog.json). A passing check feeds the integrated review under [RS23](https://github.com/BradGroux/veritas-kanban/issues/2630). Publication still requires a separate maintainer decision, Apple approval and resolution of the [release hold](https://github.com/BradGroux/veritas-kanban/issues/2211).

The register contains the original 75 Rust checks. It pins the reference revision and inherited inventories with 389 milestone items and 823 frozen criteria and tracking entries. The 897 pre-release results include the 75 Rust checks and 822 inherited entries. One inherited check remains scheduled for after publication. Record evidence for retained behavior in each of the 16 rescoped entries and cite the approved decision. Their disposition is `rescoped`. The human reader and external qualification follow-ups remain out of the milestone. Keep the three unverified external routes disabled and retain the local and worker checks.

## Run the checks

From the repository root, use Python 3 and the authenticated GitHub CLI for live reads. Keep raw reports, packages and the candidate manifest in a private directory outside the checkout.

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
python3 -B scripts/rust-release/verify.py signoff --revision "$revision" --evidence "$evidence/manifest.json" --decision-comment "$comment_id"
```

Live sign-off needs a clean checkout at the tested commit, the complete current milestone and an explicit decision by the repository owner. The command reads the comment on [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950) and compares its exact content, author and date. Use the full commit and the SHA-256 hashes of the manifest and register files.

```text
VERITAS 7.0 Rust technical decision
Commit <full commit>
Evidence SHA-256 <candidate manifest hash>
Register SHA-256 <Rust register hash>
Decision Accepted for release review
```

## Record evidence

Use UTF-8 JSON and UTC timestamps in the form `2026-12-31T19:00:00Z`. Use relative paths for proof files and artifacts. The manifest and reports must exclude credentials, personal data and signing secrets.

| Record | Fields |
| --- | --- |
| Manifest | `schema` set to 1, `repository` set to `BradGroux/veritas-kanban`, `milestone` set to 24, tested `revision`, `builtAt`, `artifacts`, `environments` and `results` |
| Artifact | Unique `id`, `revision`, `file`, `sha256` and release `channel`. Supply distinct `mac-direct` ZIP and `mac-store` PKG artifacts. Use other channel values for the additional native artifacts under test. |
| Environment | Unique `id`, `platform`, `architecture`, `runtime` and `details`. Include version and setup details someone else can reproduce. Compute the environment digest from compact UTF-8 JSON with keys sorted and literal Unicode. |
| Result | Criterion `id`, exact `criterion` SHA-256, candidate `revision`, `status` of `passed` or `rescoped`, scope comment IDs in `scope` when prescribed, and one observation. Use `additional` for more artifact and environment observations of the same criterion. |
| Observation | `artifact`, `artifactSha256`, `environment`, `environmentSha256`, `checkedAt`, `steps`, `expected`, `observed`, `gaps` and `proof` with `file` and `sha256`. A passing or rescoped result requires an empty `gaps` list. |
| Proof file | `revision`, `artifactSha256`, `environmentSha256` and a `results` object keyed by criterion ID. Each value contains the exact `criterion`, `status`, `checkedAt`, `steps`, `expected`, `observed` and `gaps` from the observation. A file may cover several checks on the same artifact and environment. |

Rust criterion IDs follow `issue:<number>/rust:<one-based number>`. Use the SHA-256 of the exact criterion text in the register. Inherited IDs and fingerprints come from the `rules` list in the RS00 catalog. RS18.2, RS18.3 and RS23.2 require separately bound observations for both Mac packages. Use the full scope and original owner to identify the fixtures each row needs. Retain failed attempts in the evidence record. After a verified retest, link the passing observation to the outcome for that row.

The verifier checks declarations, scope sources, file bytes and the owner decision. The underlying release procedures still establish the observations. Use the current [packaged acceptance procedure](../../mac-acceptance.md), both signed builds, applicable provider trials and the full original local verification plan.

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
