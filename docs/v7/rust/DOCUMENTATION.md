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
