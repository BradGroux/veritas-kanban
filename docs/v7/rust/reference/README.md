# Compare the 7.0 reference with a replacement

[RS00](https://github.com/BradGroux/veritas-kanban/issues/2607) starts from [12a54909](https://github.com/BradGroux/veritas-kanban/commit/12a54909d7841ff91eff2b616afe9abde95e8446), the integrated head of [#2498](https://github.com/BradGroux/veritas-kanban/pull/2498) at capture. It includes the [#2572 merge](https://github.com/BradGroux/veritas-kanban/commit/2d3782857aa11050335425db49eeef1729ac9c94). This reference records behavior before the port. Keep release acceptance separate.

## Find a requirement

[The register](catalog.json) contains 389 sources, 438 blocker links, 130 child links and 823 frozen register entries. It includes 352 unchanged milestone entries, 11 with appended Rust instructions and 26 additions relative to [intake](../baseline.csv). The 823 entries include tracking rows and approved scope changes. They are not 823 independent tests.

Each source ID starts with `issue:` and its GitHub number. The kind distinguishes PRs. Append `/body:12` for line 12, `/comment:ID:3` for a comment's third line, or `/blockedBy:2605` for a dependency. Line numbers start at one and include blank lines. The title, full body and each comment have independent fingerprints. The register retains source locations instead of reproducing free text. Every line inherits the source's responsible workstreams. Each workstream specifies a role, an interface and fixture paths. An original criterion's exact case IDs take precedence over the general fixtures.

The [capture tool](../../../../scripts/rust-reference/snapshot.py) uses authenticated GitHub CLI reads. Run from the repository root. Keep raw data outside version control. Use a fresh directory each time.

```sh
evidence=$(mktemp -d)
python3 scripts/rust-reference/snapshot.py "$evidence/issues.json"
python3 scripts/rust-reference/catalog.py "$evidence/issues.json" "$evidence/catalog.json" --sheet "$evidence/results.csv"
```

At capture the sheet expanded to 13,009 source locations and 22,501 assignments. Enter evidence for each affected assignment. All rows start unverified. A matching fingerprint establishes source identity only. If a source changes, review the original and new text, update the mapping and explain the delta in a separate record. Do not replace the historical register to obtain a passing comparison.

## Replay behavior locally

Use a clean checkout containing these scripts, macOS with Swift 6, Chrome, Playwright WebKit, Python 3, Git and Node 24 or later. Install the dependencies from the three locked manifests using [the repository instructions](../../../../AGENTS.md). The reference used Node 26.15.1 on Apple silicon. Use disposable directories and local loopback services. The Mac fixture creates a separate debug identity. The provider fixtures use fictional responses. No signed package, external provider, production database or remote worker account is needed.

```sh
python3 -B scripts/rust-reference/test_catalog.py
node --test scripts/rust-reference/compare.test.mjs
node scripts/rust-reference/run.mjs capture "$evidence/observed.json"
node scripts/rust-reference/run.mjs compare docs/v7/rust/reference/catalog.json "$evidence/observed.json"
```

Check the candidate's own observed output against the frozen contract. The Node reference collector runs the existing implementation. A replacement must emit its own observations in the same format. Passing the Node collector alone cannot qualify Rust.

Each trace contains the source ID, surface, scenario and ordered events. Every event includes an observed status. The adapters select fields before serialization and compare generated identities by equality or round trip. They omit credentials, private paths, ports, signing material and payloads outside the fixture. Clock-dependent values use fixed inputs or declared time comparisons. The comparator never sorts events, rewrites errors or masks arbitrary differences. A missing source, changed prerequisite, missing criterion, reordered event or changed status must identify its source. Review the actual result even when it matches an earlier limitation.

## Compare a Rust candidate

Use a clean checkout, the locked Rust toolchain and cached dependencies. Use the packaged Mac CLI built with the matching Personal WebAssembly module. The Pi fixture needs the actual Rust compiler path from the pinned toolchain. Prepare the matching Rust-enabled Mac debug executable and its Personal HTML asset. Set `vk`, `debug` and `personal` to their absolute paths. Set `evidence` to a new private directory outside the checkout. Run these commands from the repository root.

```sh
set -eu
umask 077
rev=$(git rev-parse HEAD)
export VERITAS_FIXTURE_RUSTC="$(rustup which rustc)"
runner=scripts/rust-reference/candidate-reconcile.mjs
node "$runner" inventory >"$evidence/plan.json"
mkdir -m 700 "$evidence/rows"
for group in invitation board recovery dispatcher workflow team webhook cli caller automation \
  products browser coding reservation workers rex terminal pi
do
  node "$runner" "capture-$group" "$rev" "$vk" "$evidence/rows/$group.json"
done
node "$runner" capture-mac "$rev" "$vk" "$evidence/rows/mac.json" "$debug" "$personal"
node "$runner" verify "$rev" "$vk" --mac "$debug" "$personal" "$evidence"/rows/*.json >"$evidence/result.json"
node "$runner" bundle "$rev" "$vk" --mac "$debug" "$personal" "$evidence"/rows/*.json >"$evidence/traces.json"
```

The inventory names the check files and the collector for every scenario. Verification exits unsuccessfully for any missing collector or receipt. It rejects duplicate scenarios, mixed revisions, changed executables and changed observations. Keep build records separately. File hashes bind receipts to bytes but cannot establish which revision produced a binary.

The reservation, worker and Rex status fixtures call the Rust libraries directly, as the original fixtures did with JavaScript. Each runs one named Cargo test and checks its complete event list. The coding fixture runs the optional JavaScript Mac action for its original 15 events, including cancellation. Four additional Rust observations cover preflight and durable review with the same patches. The native operator’s cancellation test runs separately. The browser fixtures load the native service’s own modules. The workflow preview checks changed roles and repeated approval in the browser before accepted commands reach WebAssembly. The Mac fixture uses a disposable debug identity. Keep transport tests and installed package reviews separate.

A result of `matched` means the entire frozen sequence matched. A result of `native-contract` identifies a deliberate difference and checks the complete native sequence instead. The [comparison rules](../../../../scripts/rust-reference/candidate-contract.mjs) preserve the originals and specify the expected changes separately. These include the native archive format and added inventory counts, the revision advance after restore, the explicit loopback transport flag, clean exit after SIGTERM and the private session file instruction. The Rex viewer uses the internal `rex-viewer` command. It refuses a denied initial connection with exit 1 and no task output. The original fixture changed a running attempt to a simulated permission state. The native tests keep the running attempt intact and exercise permission separately with a real held request.

The [Pi comparison](../../../../scripts/rust-reference/candidate-pi-contract.mjs) checks the pinned native executable, the attempt journal and receipt reads after settlement. A receipt read cannot attach to a live process or run the prompt again. The two Pi fixtures and the Rex viewer add 12 observations. Review all 352 candidate events across 43 scenarios against the 336 original events and the declared differences. Keep the private bundle with the [release evidence](../release/README.md).

## Evidence limits

The source register includes every earlier item. Reference traces exercise the migration boundaries and do not replace the original tests. Keep the complete role and route matrices, migration inventories, native link matrix, accessibility and phone checks, both signed distributions, recipient installations, approved provider trials, capacity tiers and media verification in the integrated release plan. The release stays on hold under [#2211](https://github.com/BradGroux/veritas-kanban/issues/2211).

## Local capture at 12a54909

[The recorded observations](traces.json) cover 43 scenarios and 336 ordered events. Two runs of each group matched. The local checks used macOS 27.2.1 on Apple silicon, Swift 6.4.2, Chrome 159 and Playwright WebKit 2413.

| Fixture | Scenarios | Events | Boundary |
| --- | ---: | ---: | --- |
| server | 9 | 74 | Enrollment, invitations, roles, competing edits, receipts, WebSockets, backup, process interruption and workflow approvals |
| network | 4 | 59 | Private HTTPS and WSS on loopback, forwarded requests, webhook validation, delivery and duplicate acknowledgement |
| worker | 11 | 114 | Native command contract reference through the Node CLI, preview, caller replay, worker cancellation, provider fixtures and limits |
| monitor | 2 | 19 | Pi streaming and cancellation, Rex terminal connection, retry and revocation through a local socket |
| products | 3 | 16 | 6.4 preview and reconciliation, guide source changes and recording cancellation and recovery |
| client | 14 | 54 | Chrome, WebKit and the isolated Swift debug app, including offline drafts, quota recovery, Library links and two-window state |

The negative fixtures rejected a missing criterion, a missing prerequisite, a duplicate ID, a missing scenario, reordered socket events, a changed status and private evidence fields. The network checks use a local TLS fixture. The worker and monitor checks use synthetic provider programs. They cannot establish availability of a real tailnet or third-party account.
