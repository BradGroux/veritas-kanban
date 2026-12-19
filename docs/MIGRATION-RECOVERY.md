# v5 SQLite Migration Recovery

This document defines the v5 file-to-SQLite rollback and failed-upgrade drill.

For a complete packaged Mac cutover, including the already-populated desktop
case, use
[`WEB-TO-MAC-DESKTOP-MIGRATION.md`](WEB-TO-MAC-DESKTOP-MIGRATION.md). Never run
file-to-SQLite migration against the authoritative database while the desktop
server has it open, and never copy a live WAL database as a backup.

## Recovery Contract

The v5 migration must never leave a project in a state where neither file
storage nor SQLite can be opened. The file-backed source remains the recovery
source of truth until the migrated SQLite database is accepted.

Every non-dry-run migration writes a JSON journal at
`.veritas-kanban/sqlite-migration-journal.json` unless an explicit
`journalPath` is supplied. The journal records:

- source root, target SQLite path, temporary SQLite path, and backup path
- started and updated timestamps
- current stage and completed stages
- scanned/written/skipped entity counts
- warnings for malformed source records, duplicate task IDs, missing attachment
  files, and backup copy issues
- failure name, message, and failed stage when migration fails
- safe-mode recommendation, next actions, and artifacts to preserve

## Failure Behavior

Migration stages are checkpointed as `scan-source`, `create-backup`,
`open-sqlite`, `write-sqlite`, `promote-database`, and `completed`.

If migration fails:

1. Keep the app on file storage.
2. Treat the project as `file-readonly` until a backup or retry path is chosen.
3. Preserve the journal, pre-migration backup, failed SQLite database, and any
   temporary SQLite files.
4. Show the failed stage, backup path, and next action to the admin.
5. Retry migration only after preserving the failed artifacts.

Interrupted migrations that were writing a new SQLite database use a temporary
database path and promote it only after writes and checkpointing complete. A
failed temporary database is removed after journaling the failure.

For desktop cutover, migrate into a fresh staging database with the desktop app
stopped. After the migration process closes the database, checkpoint it, run
`PRAGMA quick_check`, and install it only while no process owns the desktop
target. If the desktop database already contains the expected records, do not
rerun migration. Back it up and use the first-launch **Use Existing Data** path.

## Restore Drill

The rollback drill restores the file-backed state from the pre-migration backup:

```text
POST /api/v1/sqlite/migration/restore-backup
```

Recommended sequence:

1. Stop other writers. Retain an independent copy of the backup, database and journal. Run the restore from an isolated recovery server.
2. Rehearse into a separate empty target. Submit the same backup, target, journal and replacement setting for dry-run and restore. A dry-run with `replaceExisting: false` rejects an occupied target. Compare task, review, attachment and runtime records with the expected workspace.
3. For an intentional in-place replacement, dry-run with `replaceExisting: true`, then repeat with `dryRun: false`. The restore verifies the staged trees and installed bytes. It keeps the nested backup and SQLite evidence, and moves displaced entries to `previous/` under the reported `recoveryDirectory`.
4. If an operation stops during promotion, keep the workspace offline. Preserve all `.veritas-restore-*` directories and the original backup. Recheck the same backup and destination with a replacement dry-run, then retry with replacement enabled. An originally empty destination can now be partially populated. Displaced files from the first attempt remain in its own recovery directory.
5. After successful readback, boot with `VERITAS_STORAGE=file`. Verify board, task detail, search, workflow, chat, settings and work product attachments before resuming writes. Retain the recovery directories until the incident is closed.

The restore covers the archived `tasks/` and `.veritas-kanban/` trees. New backups bind each recorded entry to a content digest. For older manifests, the restore checks recorded entries and verifies staged and installed contents against the available backup. Historical manifests cannot prove the original bytes of an already damaged file. The default backup under `.veritas-kanban/backups/` is supported; use a separate empty destination for unusual overlapping layouts. Only the matching migration journal receives a restored status.

File-backed tasks now store review comments in Markdown frontmatter. Existing structured comments retain their IDs, timestamps and multiline text. For older section-only records, the reader reconstructs a stable identifier and uses the task timestamp because the original writer recorded only the file, line and comment text. If a section mixes findings with ambiguous prose, its bytes stay in the description. Retain the source Markdown when reviewing those records after migration. The original parser issue was identified by [Francois Altwies in PR #271](https://github.com/BradGroux/veritas-kanban/pull/271).

A legacy file has no marker distinguishing an exact trailing review block from prose written in the same format. The reader interprets an unambiguous block of that shape as reviews. An entry with two possible file/line separators stays in the description as written. To mark an intentionally literal example before conversion, set `reviewComments: []` in the frontmatter of a disposable copy and compare the result with the original. Structured frontmatter takes precedence over the body. Preserve the stopped source backup throughout the rehearsal.

SQLite portability export format 3 includes `work_product_artifacts` metadata and base64-wrapped BLOB content. Import decodes the wrapper and restores exact bytes; the focused portability test verifies post-import SHA-256 readback. Do not edit the encoded table JSON by hand.

## Downgrade Policy

During development, schema `down` migrations may exist to support controlled
iteration and recovery drills.

For GA users, rollback means restoring the pre-migration file-backed backup.
Indefinite downgrade from newer SQLite schema versions is unsupported.
If an older app sees a newer SQLite database, it must refuse normal startup,
report the schema version, and direct the admin to restore the pre-migration
backup or use a compatible newer app. The runtime enforces this with
`PRAGMA user_version` and active `schema_migrations` checks; newer schema
refusals use the `SQLITE_UNSUPPORTED_SCHEMA` error code.

## Support Bundle Contents

When support is needed, preserve:

- migration journal
- migration report response
- pre-migration backup manifest
- failed SQLite database, WAL, and SHM files
- temporary SQLite database if one remains
- server logs around the migration window
- redacted config and environment summary

Do not include plaintext secrets, API tokens, cookies, or private keys.

## 7.0 upgrade rehearsal

When an existing file database needs schema changes, the server uses SQLite to copy the committed database including WAL changes into a private sibling directory named `<database>.before-v<target>-<suffix>`. It checks the copy and publishes it as `snapshot.sqlite` before the first migration. A failed copy stops migration. An `incomplete` file is unusable. Fresh installations and ordinary restarts skip this step.

Allow space for a full copy. Protect the directory like the live database, including host access controls on Windows. Retain the snapshot through verification and remove it under your local retention policy. It contains historical credentials. Keep it offline. Starting the application on this copy could restore revoked access.

Portable exports are partial. Keep bundles private. Older bundles and raw work records can contain secrets. A fresh import takes only repository names, absolute local paths and default branches from application settings, including when reading an older bundle. Check those paths before use. Reconfigure providers, hooks, agent commands and access policies from current trusted settings. Replacement keeps existing destination settings and reports skipped configuration rows. Read `manifest.json` for the included and excluded tables. File migration backups exclude `config.json` and `security.json`. Retain current installation settings separately in protected storage. Even when reading older backups, file restore preserves the target’s current settings and upgrade snapshots. On an empty target, configure fresh installation settings before enabling access. For a test import, use an empty destination, compare table counts and verify access separately. Full recovery of a shared server still requires offline credential reconciliation before it can accept connections.

### Rehearse recovery from a trusted standalone database

Stop writers and listeners. Use a trusted, standalone SQLite backup from schema 36 or 37. Preserve the original and the current installation separately. From the repository root, run the following command with paths to the snapshot and a private directory outside your installation.

```sh
pnpm --filter @veritas-kanban/server recover-snapshot /path/to/snapshot.sqlite /path/to/private-directory /path/to/backup/tasks
```

Back up the storage root’s `tasks/attachments` and `tasks/archive-attachments` directories with the same writers stopped as the database. Pass their parent as the last argument. You can omit it for a database without attachments. Recovery copies referenced files into the new `tasks/` tree, checks sizes and recorded SHA-256 digests, and reads back every copy. For older rows without digests, compare the files against independent records before cutover. The count in `recovery.json` under `attachments.withoutHistoricalDigest` identifies how many need review. A missing file or mismatch stops publication. Keep the backup for any unreferenced files and derived text.

The command creates a new private directory. It refuses live sidecars, unsupported schema versions, unexpected workspaces, broken references and invalid audit history. Only a successful run publishes `recovered.sqlite` alongside `recovery.json`. Keep any failed copy isolated and retry from the original. No existing database or security file is replaced.

This operation recovers SQLite data for offline review. It removes application configuration, tokens, pairing codes, sessions and external sign-in links, disables memberships and invitations, and pauses scheduled deliverables. It leaves historical work intact. Check task counts, files stored outside SQLite, pending runs, approvals, automation and provider settings before any cutover. Retain current installation secrets separately. Never restore an old `security.json`. Access requires explicit reconciliation and fresh enrollment. The command does not activate a server.
