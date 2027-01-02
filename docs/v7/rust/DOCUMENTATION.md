# Documentation audit for the Rust decision

[File register](documents.csv) · [Candidate documentation issue](https://github.com/BradGroux/veritas-kanban/issues/2628) · [Release audit](../RELEASE-AUDIT.md)

The scope is the 7.0 runtime and release transition at [2ed45a12](https://github.com/BradGroux/veritas-kanban/commit/2ed45a12f9e5ffbf199211273a301a0ef9a815a5). The register covers all 324 tracked paths in the union of all Markdown and HTML, the complete docs and site trees and the standalone example directory. This includes nested archives, templates, instructions, schemas, examples, registers and recordings. The new planning documents are reviewed separately in the change that introduces them.

For every text file the review checked runtime, storage, execution, release and interface references. The five numeric columns count matching lines after edits. They identify topics, not defects. CSV counts exclude headers and JSON counts are top-level entries. The review parsed every data file and checked each media file for a readable visual stream. The release evidence rules require new recordings on the candidate. No old recording serves as proof of Rust behavior.

| Disposition | Files | Action |
| --- | ---: | --- |
| Current guidance changed | 30 | Clarify rollout, operating instructions, API and CLI compatibility, optional Node tools, migration, package evidence and the hold. |
| Historical records | 152 | Preserve the earlier revision, decisions and links. Do not rewrite historical results. |
| Contract, fixture or evidence | 29 | Carry forward every case. Diff the candidate and reconcile changed paths. |
| Earlier media | 25 | Retain prior illustrations with a warning. Recapture affected examples and verify all media on the candidate. |
| Public and example surfaces | 12 | Preserve current examples, site configuration and support paths. Check rendered claims before publication. |
| Existing tools | 10 | Keep source scripts, rehearsal steps, provider tools, older pilot commands and historical setup scoped to their environments. |
| Development or rehearsal runtime | 3 | Node remains valid for build and test tools. |
| Behavior retained | 63 | Recheck terminology, interaction and outcomes when implementation changes. |

## Findings and handoff

- The server, CLI, container health check and operator commands still invoke Node. Keep these commands usable for this revision. Replace them together with tested native instructions in RS16, RS19 and RS21. Include setup, health, backup, restore, reset, migration, diagnostics and troubleshooting.
- The Mac coding action has its own dependencies. Support pages and draft notes now scope the Node prerequisite to that action. Check each adapter independently. Remove the instruction if the shipped action no longer needs it.
- The release inventories and recordings predate Rust. Keep the earlier evidence intact. Add the new register in RS22. The final check must reject evidence from a different revision or package.
- Before publication, enumerate the final tree again, account for every added, moved and removed file, run all applicable commands on clean supported systems, validate every link and example, compare site copies and check transcripts, captions, playback, themes and screen sizes. Record results by path and distribution. This audit covers the planning change. Candidate execution, native verification and media renewal remain release work.

## Rust preview checks in progress

The findings above describe the planning revision. The preview now includes a native server, CLI and container. The root guide separates the Rust quick start from the Node comparison and marks future downloads. Both site entry points warn readers that publication is on hold.

Use `python3 -B scripts/rust-reference/documentation-ledger.py --candidate HEAD` to compare the whole checkout at a pinned commit with the planning register. Retain the per-path hashes and classifications outside the source tree. Run `node --run check:public-docs` for the public contract and tracked links. The local [preview check](../../../scripts/rust-reference/documentation-preview.mjs) opens all seven HTML pages in Chrome at desktop and phone widths, checks keyboard focus and layout, and decodes the 27 media assets. The preview passed those checks, including 12 silent videos with written steps. These results cover local rendering and decoding. The candidate audit stays open for the final file inventory, clean installation instructions, external destinations, accessible playback and replacement captures on each applicable package.

Check inline commands as well as fenced examples and HTML code blocks. Review each example in its documented environment. When a page contains only identifiers, record why execution does not apply. Keep the original commands in archived editions and check their historical context.

### Reproduce local guide checks

From the repository root, install the standalone test dependencies and use a native debug build at `target/debug/vk`. These checks create disposable accounts. Use Node 24 or later. The project examples also need Chrome, Python 3, ffmpeg with libx264 and ffprobe.

- Run `node scripts/rust-reference/cli-workspace.mjs "$PWD/target/debug/vk"` for task moves, assignment, links, read-only counts, the change feed and local grants. Add `tasks`, `access` or `connections` to select a group.
- Run `VERITAS_TEST_NATIVE="$PWD/target/debug/vk" node --test scripts/rust-reference/project-examples.test.mjs` for the published project guide inputs, a launch rehearsal that stops on a changed title and an external reviewer reply after restart.
- Run `VERITAS_TEST_NATIVE="$PWD/target/debug/vk" node --test scripts/rust-reference/standalone-guide.test.mjs` for a competing review and a board transfer into a workspace with existing tasks.
- Run `node scripts/rust-reference/cli-grants.mjs "$PWD/target/debug/vk"` for local Caller downloads, one-use worker access and a registered reviewer reply. Add `grants` or `reviewer` to check one group.
- Run `node scripts/rust-reference/cli-admin.mjs "$PWD/target/debug/vk"` on macOS with jq and Python 3. Add `plan` for plan approval and the import receipt, `operators` for backup and private team setup, or `controls` for queued cancellation. The diagnostic runs with access to the Tailscale program blocked. It checks how the command reports unavailable access.
- Follow the [connection checks](../../../crates/veritas-api/src/task/connections/README.md#verify-a-change-reader) for the literal JavaScript reader example and the Python clients.

### Accepted historical links

The maintainer accepted two historical destinations for the 7.0 documentation review. The original notes match the published release bodies. Preserve their exact contents.

- The [6.0.1 notes](../../releases/v6.0.1.md) link to the agent template and release evidence packet on `main`.
- The [6.2.0 notes](../../releases/v6.2.0.md) link to that same packet twice.

These four references can resolve to later content. Use [Earlier versions](../../README.md#earlier-versions) to find the original template, the archived prepublication record and the final 6.2.0 downloads. The exceptions cover only these references in the frozen notes. All current instructions, other links and release checks still apply.

### Bind local observations to a revision

Use a private directory outside this checkout. The first step lists every path and applicable check. The second records structural checks on JSON, CSV and YAML, preservation of each historical file, and earlier media observations only when the exact bytes match. Use Python 3.11 or newer and Ruby with YAML support. The preview uses the installed Chrome, FFmpeg and ffprobe. It checks all public HTML pages in `docs` and `site`. The request form and application HTML have their own Studio and client cases.

```sh
revision=$(git rev-parse HEAD)
evidence=$(mktemp -d)
python3 -B scripts/rust-reference/documentation-ledger.py --candidate "$revision" > "$evidence/files.json"
python3 -B scripts/rust-reference/documentation-links.py "$evidence/files.json" > "$evidence/links.json"
node scripts/rust-reference/documentation-preview.mjs > "$evidence/preview.json"
python3 -B scripts/rust-reference/documentation-observations.py "$evidence/files.json" \
  --preview "$evidence/preview.json" > "$evidence/findings.json"
python3 -B scripts/rust-reference/documentation-ledger.py --candidate "$revision" \
  --findings "$evidence/findings.json" > "$evidence/status.json"
```

The link inventory uses Pandoc with the GitHub Markdown reader in sandbox mode. It reads HTML directly. Every page has a row, including pages with no links. Check each external destination independently, including the expected revision, comment or heading. Compare ambiguous heading IDs with the GitHub renderer, especially headings with emoji. Review any manual attributes, scripted navigation, stylesheet URLs and absolute paths in their deployed context. A local line check confirms the range exists. Read the cited lines to check the claim. The inventory does not contact linked sites or certify a page.

Keep the original observations. Append the remaining file and channel findings to a copy of the findings array. Give each entry the ledger path, check, result and evidence reference. Omit the path for channel checks. Reconcile with the same pinned tree. Keep the audit incomplete until every item is resolved. A file that parses can still contain outdated references. Decoding all frames does not establish accessibility or that the footage shows the candidate.

### Reconcile link evidence

Keep external checks in a private JSON object with the original `inventoryId` and a `destinations` object. Use each exact external URL as a key. Give it a `result` of `pass`, `fail` or `blocked` and an `evidence` string identifying the check, time or pinned revision, and outcome. Check the destination on the intended branch as well as in the local tree. Leave a release-tag link blocked while the tag is absent. Do not publish a tag or change the target branch to make a link pass.

```sh
python3 -B scripts/rust-reference/documentation-links.py "$evidence/files.json" \
  --receipts "$evidence/destinations.json" > "$evidence/page-findings.json"
```

This command renders the pinned pages again, including social preview images. It applies each destination check to every page that uses it. It rejects duplicate and unrelated entries and leaves unverified destinations or manual attributes blocked. A missing local file fails its page. The command writes the results before returning status 1 for any failed or blocked page. Append its `findings` to the other file checks for the same inventory before reconciling the ledger. Keep the destination evidence with that ledger.

At implementation revision `7d3ee745` the link review covered 283 pages, 2,368 local destinations and anchors including repeated uses, and 1,241 distinct external destinations. The links on 280 pages passed. Both site indexes reference two planning guides that exist in the candidate but were absent from `main` at `b526f3dc`. The draft release notes reference the future release tag. Check those three pages again at the appropriate publication stage. This interim record leaves the release on hold.
