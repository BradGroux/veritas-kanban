# Inspect a migration with vk

Use these commands on isolated copies before changing a workspace. Each command creates a private JSON report at a new path. The reports contain workspace IDs, original references, and sometimes task titles. Store them with the protected backup and keep them out of public support logs.

These commands read selected files. Applying a checked plan is a separate action in the browser. Keep the original workspace and an independently verified restore until the cutover and rollback checks pass. Follow the [migration guide](../../MIGRATION.md) for those checks and the decision to switch writers.

## Choose a report

| Command | What the report checks |
| --- | --- |
| `vk migration inventory BUNDLE NEW_REPORT` | Checks the manifest and all 40 files in a 6.4 format 3 export. Records each row's fields and disposition, the file hashes, and the task mapping against an empty board. |
| `vk migration legacy BUNDLE DESTINATION_JSON NEW_REPORT [SELECTED_FILE ...]` | Checks the full export and previews a single 6.4 workspace against the destination. Includes each task's ID map, relationships, exclusions, capacity estimate, and selected attachment checks. |
| `vk migration server BACKUP NEW_REPORT` | Verifies a private server archive in a temporary database. Records board hashes, each task and relationship, attachment and edition digests, a fingerprint for every exported record and any original import manifest. |
| `vk migration personal BACKUP NEW_REPORT` | Verifies a complete personal JSON or VKB2 backup. Lists tasks, relationships, edition digests, attachment hashes, recordings, and the hashes of preserved board and state fields. |
| `vk migration transfer TRANSFER_FILE DESTINATION_JSON NEW_REPORT` | Previews a portable work transfer. Records source and target IDs, remapped links and parents, and the content that stays in the original workspace. |
| `vk migration issues ORIGIN EXPORT DESTINATION_JSON PROJECT NEW_REPORT` | Previews Jira or Linear CSV or GitHub issue JSON. Records field mapping, new issues, repeated references and row errors. |

The report destination must be outside the source bundle for the two 6.4 commands. Save the inventory with the original protected export. To test selected attachments, pass their original stored filenames from the copied attachment directory. Read all omitted rows and fields in the private inventory. Checking selected file hashes does not verify the unselected files or prove recovery.

A work transfer carries ordinary tasks. Read the full personal backup with the `personal` command when you need evidence that history, private work, or recordings survived. A partial personal copy cannot be restored.

## Destination snapshots

Use a snapshot from the isolated destination before any preview. Supply its real workspace ID, board revision, account version, owner's display name, configured save limit and board. The command estimates capacity using the supplied board and name.

```json
{
  "workspace": "synthetic-destination",
  "revision": 1,
  "version": 0,
  "name": "Owner",
  "saveMiB": 8,
  "shared": {
    "projects": ["Verification"],
    "types": ["Task"],
    "tasks": [],
    "templates": [],
    "messages": []
  }
}
```

For issue imports, use `jira`, `linear`, or `github` as the origin. Project and column numbers start at zero. Override a CSV header mapping with `--columns ID TITLE`. For GitHub exports without a repository field, pass `--repository OWNER/REPO`. Preview uses the repository and destination project to detect repeated issues.

Reopen the browser preview if the workspace ID, revision, account version or source files change. If a write was interrupted, check the original receipt and reconcile existing IDs before retrying. A saved preview only records what was proposed. The browser holds the confirmation and applies any changes.
