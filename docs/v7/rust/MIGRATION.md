# Inspect a migration with vk

Use these commands on isolated copies before changing a workspace. Each command creates a private JSON report at a new path. The reports contain workspace IDs, original references, and sometimes task titles. Store them with the protected backup and keep them out of public support logs.

These commands read selected files. Applying a checked plan is a separate action in the browser. Keep the original workspace and an independently verified restore until the cutover and rollback checks pass. Follow the [migration guide](../../MIGRATION.md) for those checks and the decision to switch writers.

## Choose a report

| Command | What the report checks |
| --- | --- |
| `vk migration inventory BUNDLE NEW_REPORT` | Checks the manifest and all 40 files in a 6.4 format 3 export. Records each row's fields and disposition, the file hashes, and the task mapping against an empty board. |
| `vk migration legacy BUNDLE DESTINATION_JSON NEW_REPORT [SELECTED_FILE ...]` | Checks the full export and previews a single 6.4 workspace against the destination. Includes each task's ID map, relationships, exclusions, capacity estimate, and selected attachment checks. |
| `vk migration server BACKUP NEW_REPORT` | Verifies a private server archive in a temporary database. Records board hashes, each task and relationship, attachment and edition digests, a fingerprint for every exported record and any original import manifest. |
| `vk migration rollback BASELINE POST_CUTOVER NEW_REPORT --tree FROZEN COPY` | Compares two native archives and verifies an independent copy of each prior tree. See [rollback decisions](#reconcile-changes-before-rollback) for accepted evidence and exit codes. |
| `vk migration personal BACKUP NEW_REPORT` | Verifies a complete personal JSON or VKB2 backup. Lists tasks, relationships, edition digests, attachment hashes, recordings, and the hashes of preserved board and state fields. |
| `vk migration transfer TRANSFER_FILE DESTINATION_JSON NEW_REPORT` | Previews a portable work transfer. Records source and target IDs, remapped links and parents, and the content that stays in the original workspace. |
| `vk migration issues ORIGIN EXPORT DESTINATION_JSON PROJECT NEW_REPORT` | Previews Jira or Linear CSV or GitHub issue JSON. Records field mapping, new issues, repeated references and row errors. |

The report destination must be outside the source bundle for the two 6.4 commands. Save the inventory with the original protected export. To test selected attachments, pass their original stored filenames from the copied attachment directory. Read all omitted rows and fields in the private inventory. Checking selected file hashes does not verify the unselected files or prove recovery.

A work transfer carries ordinary tasks. Read the full personal backup with the `personal` command when you need evidence that history, private work, or recordings survived. A partial personal copy cannot be restored.

## Preserve later access restrictions

When restoring an older native archive, stop the current host and keep an independent, private copy of its latest checkpointed workspace directory. Make sure all writes have stopped. Keep SQLite journal files intact. If any remain, stop and get a clean checkpoint before continuing. Use a new destination outside both copies.

```sh
vk operator restore "$older_archive" "$new_directory" --authority-from "$stopped_copy"
```

The workspace, owner, private team host and earlier audit entries must match. The current revision must be at least as recent as the archive. A mismatch stops the restore. Use a trusted copy. These checks cannot establish that the directory is the latest one.

The archive supplies the board. The current copy supplies later account removals, reserved usernames, access history and grant restrictions. A missing or revoked connection grant stays revoked. A managed model must have explicit approval in both copies. Accounts stay locked and dispatch stays paused. Compare `authority.sourceRevision`, `authority.auditRecords` and `authority.revokedGrants` with the stopped source. Check that `restoredRevision` is one greater than the current revision.

Keep the current copy for [rollback review](#reconcile-changes-before-rollback). Later edits and external effects still need reconciliation. If the current copy is unavailable, a plain restore can only use the archive. Keep access closed until you have independently checked all later restrictions. The standalone archive option below is separate.

## Preserve managed model approvals

Stop the standalone team host. Make a checkpointed copy of its database files before creating the archive from the same stopped installation. The standalone backup reader can create temporary SQLite files. Keep the host stopped until both copies are complete. Never discard a journal to make a copy pass this check. Set the copy's directory mode to `0700` and the modes of `veritas.sqlite` and `team-chat.sqlite` to `0600`. Use copies with no SQLite `-wal`, `-shm` or `-journal` files. Make sure both database files came from the same stopped team instance. The model approval file has no workspace ID of its own.

```sh
vk restore "$ARCHIVE" "$NEW_DIRECTORY" --model-approvals-from "$STOPPED_SOURCE_COPY"
```

The restore checks the source board's workspace ID, team host, owner and revision against the archive. If the model approval file or its approval record is absent, the team starts with no approved models. A mismatched source or invalid approval record stops the restore before it creates the destination. The private restore report includes `workspaceModelApprovals.source` and `workspaceModelApprovals.approved`, the number of approved IDs carried into the restore. Only IDs also configured on the new host appear in Chat.

Standalone provider credentials and prior usage are outside this transfer. Record the current billing allowance when planning the change. After the restore, ask an owner or admin to verify the models and allowance in Settings. Without the source copy, restore the archive normally and approve the intended managed models explicitly.

From the repository root, run `node scripts/rust-reference/model-approvals.mjs /absolute/path/to/vk` to compare both restore modes using a disposable standalone team and verify that the source files stay unchanged.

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

## Reconcile changes before rollback

Stop new writes and dispatch. Preserve the original deployment and its offline data trees. Keep two private native archives for the same workspace. Take the first just before opening native access and the second after stopping all writers. Make an independent copy of every frozen prior tree. Compare the copies before opening them. Rehearse startup and access changes on a separate working copy so the compared trees stay unchanged.

Use the native `vk` command offline. It needs no server or Node installation. Set the variables below to your two distinct archive files, private report directory and stopped original and copy directories. Keep archives and decisions readable only by their owner. Store reports outside the compared directories. Repeat `--tree` for every additional pair. Use separate, nonempty directories with UTF-8 filenames. A link, a special file, a changed file or a missing entry stops the comparison. Give the command space for a temporary archive copy and a restored database.

```sh
umask 077
vk migration rollback \
  "$BASELINE" "$POST_CUTOVER" "$PRIVATE/plan.json" --tree "$FROZEN" "$COPY"
```

Exit 2 means decisions or evidence are missing. Exit 1 means verification failed. Keep the switch blocked in either case. Inspect each difference and its record ID. Reapply revocations before restoring access. Verify external results separately and keep uncertain jobs paused. Preserve work that the previous edition cannot read in an independently restored native copy.

Create a private JSON file with the report's `plan` value, a `decisions` array and a `safeguards` object. Each decision needs the exact change `id`, an `outcome` from the table and an `evidence` string pointing to the private verification record.

| Review | Allowed outcomes |
| --- | --- |
| work | `verified-transfer` or `reviewed-archive` |
| access | `verified-access` |
| effect | `verified-outcome`, `confirmed-no-effect` or `retained-paused` |

For each of `priorRestore`, `revocations` and `externalEffects` in `safeguards`, supply an object with `result` set to `verified` and an `evidence` string. Repeat the command with a new report filename and add `--decisions "$PRIVATE/decisions.json"`. Exit 0 means all required entries match the plan. The command checks the records supplied by the operator. It cannot confirm external effects, transfer changes or authorize a switch. Leave dispatch paused until the restored copy and all dispositions have been independently checked.

To check compatibility from a development checkout, run `node scripts/rust-reference/rollback-native.mjs "$PWD/target/debug/vk"`. The fixture compares native reports with the earlier JavaScript helper. Only the comparison driver needs Node.

## Rehearse cutover with fictional work

Use a local native `vk` build, Node 24 or later, and the installed dependencies
under `standalone/`. The tests create their own workspaces and browser
profiles. They stop the rehearsed services and remove their temporary copies.

On macOS, use a private home and temporary directory for the tests. Set
`VERITAS_TEST_NATIVE` to the absolute path of the native executable. This
setup limits the test process to local connections.

```sh
cd /path/to/veritas-source
checkout=$PWD
vk="$checkout/target/debug/vk"
review=$(mktemp -d)
mkdir "$review/home" "$review/tmp"
policy='(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))'

run_migration_test() {
  env -i PATH="$PATH" HOME="$review/home" CFFIXED_USER_HOME="$review/home" \
    TMPDIR="$review/tmp" XDG_CONFIG_HOME="$review/home" \
    VERITAS_TEST_NATIVE="$vk" TEST_WEBKIT="${TEST_WEBKIT:-}" \
    VERITAS_TEST_64_IMAGE="${VERITAS_TEST_64_IMAGE:-}" \
    DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}" DOCKER_CONTEXT="${DOCKER_CONTEXT:-}" \
    /usr/bin/sandbox-exec -p "$policy" node "$@"
}

cd "$checkout/standalone"
run_migration_test --test test/installed-64.js
TEST_WEBKIT=$(node -p 'require("playwright").webkit.executablePath()') \
  run_migration_test --test test/installed-64.js
run_migration_test test/upgrade-rehearsal.mjs
```

The installed check locates the 6.4.0 Mac app and runs its exporter modules in
the private workspace. It checks the complete prior recovery tree, all 40
exported tables, both selected attachments and the Personal and server
imports. The native server check saves a new edit through MCP, verifies
receipt replay and restores the later archive into another workspace. It
checks that the old session and password fail after restore. The resulting
rollback draft stays blocked until the operator accounts for each change.
The test invokes the exporter modules directly.

The build 11 check uses the local Git commit
`b451d3025031ecdeec40b4167a4617c3797cf61a`. It verifies an offline Personal
backup and reload, restores the original shared archive in the earlier
runtime, and checks every recovered task, account role and journal entry
on the native server.

### Rehearse the 6.4 Docker source

Use a new [disposable Colima profile](../CONTAINERS.md) with no other services
or data. Build from the original 6.4.0 tag. Building can download public base
images and the tagged lockfile's dependencies. The test runs the old exporter
inside a separate container with networking disabled and a new anonymous
volume. It keeps the older container and the native server on separate data
copies.

From the same source checkout and shell, choose an unused profile name. The
example allocates 4 GiB to the build. Confirm the resulting context and socket.
On Apple silicon, build the Linux ARM64 image.

```sh
cd "$checkout"
profile=vk64-rehearsal
colima start "$profile" --activate=false --template=false --mount none --cpus 2 --memory 4
export DOCKER_CONTEXT="colima-$profile"
test "$(git rev-parse 'v6.4.0^{commit}')" = 206b89fa5ca35675a117c2de03b879c5774bd080 || exit 1
mkdir "$review/source64"
git archive v6.4.0 | tar -xf - -C "$review/source64"
tag="vk64-rehearsal:$(node -p 'crypto.randomUUID()')"
docker --context "$DOCKER_CONTEXT" build --platform linux/arm64 -t "$tag" "$review/source64"
image=$(docker --context "$DOCKER_CONTEXT" image inspect --format '{{.Id}}' "$tag")
socket=$(docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
case "$socket" in unix://*) socket=${socket#unix://} ;; *) exit 1 ;; esac
policy="$policy(allow network-outbound (remote unix-socket (literal \"$socket\")))"

cd "$checkout/standalone"
VERITAS_TEST_64_IMAGE="$image" run_migration_test --test test/installed-64.js
TEST_WEBKIT=$(node -p 'require("playwright").webkit.executablePath()') \
  VERITAS_TEST_64_IMAGE="$image" run_migration_test --test test/installed-64.js
```

Check the disposable context for leftover containers and volumes. Remove the
rehearsal image from that context, then delete the disposable Colima profile
and its data. Confirm its Docker context, disk and profile metadata are gone.
Keep other profiles and services intact.
