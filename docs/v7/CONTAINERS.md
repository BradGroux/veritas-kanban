# Run a local VERITAS 7 server with Compose

This recipe uses the current Node image. The [release plan](rust/README.md) requires a native image, health check and recovery commands. Keep the matching image and volume together until restore and reversal pass.

[Choose the source version](../../README.md#choose-the-source-version) and start in the repository root. Use Docker with Compose v2 or newer. Check that `docker compose up --help` lists `--wait`. If you installed the same version separately, substitute `docker-compose` for `docker compose`. Use a dedicated project name on a trusted Docker host. Never mount the 6.4 volume here. Read the [migration runbook](../MIGRATION.md) before importing a reviewed 6.4 export.

```sh
cd standalone
export VERITAS_PORT=7030
docker compose -p veritas7 up -d --build --wait
docker compose -p veritas7 ps
docker compose -p veritas7 port web "$VERITAS_PORT"
```

Confirm the binding is 127.0.0.1 on the configured port. Open the address reported by Compose in your browser (by default http://127.0.0.1:7030) and create the owner. Save the recovery key privately. If another installation owns the port, choose a different unused port for both Compose and the browser. Keep this port stable for browser storage.

The container listens on its Docker network. Keep other containers off that network. Never expose the port on the LAN or run the container flag outside Docker. This recipe covers a local server. For private team hosting use the [enrolled team procedure](../../standalone/README.md). The health check tests HTTP availability. Sign in and verify a saved task separately.

If Colima reports a healthy container but the Mac cannot open the loopback URL, check `docker context show` and the published port. Test the URL from the Mac itself. A broken host port forward can leave the container healthy. To isolate a forwarding problem, try a separate disposable Colima profile with the gRPC port forwarder. Keep the existing profile and volumes intact.

## Restart and copy

The named volume holds /data/workspace. Browser-only profiles and drafts need separate backups. To stop, use `docker compose -p veritas7 down` without the volume removal flag. Restart with the same project name and port. For a backup, leave the server running, stop editing and choose a fresh private destination outside the checkout.

```sh
umask 077
copy=$(mktemp -d) &&
snapshot="/data/$(basename "$copy").json" &&
docker compose -p veritas7 exec -T web node workspace.js backup "$snapshot" &&
docker compose -p veritas7 exec -T web node workspace.js verify "$snapshot" &&
docker compose -p veritas7 exec -T web cat "$snapshot" >"$copy/snapshot.json"
```

Stop if any command fails. A partial copy can still leave a file on disk. Continue in this terminal so `$copy` still points to the private directory. The verified snapshot also remains in the source volume at `$snapshot`. Keep an encrypted off-host copy. Review the [backup exclusions and account recovery steps](../../standalone/README.md).

## Restore and roll back

Choose an unused Compose project. Keep the original volume intact and stop its server before starting the recovered instance. Verify the copy again in the new volume.

```sh
test -s "${copy:?Set copy to the backup directory}/snapshot.json" &&
docker compose -p veritas7 down &&
docker compose -p recovered7 build web &&
docker compose -p recovered7 run --rm -T web sh -ec '
  umask 077
  cat >/data/copy.json
  node workspace.js verify /data/copy.json
  node workspace.js restore /data/copy.json /data/workspace
' <"$copy/snapshot.json"
```

Stop on any error. Confirm the owner in the report. Replace samlee with that username. Run the reset while the recovered server is stopped.

```sh
docker compose -p recovered7 run --rm -T web node server.js reset samlee
```

If the reset succeeds, replace KEY_FILE_PATH with the returned keyFile path. Read the key in a private terminal. Start the recovered server only after you have the key.

```sh
docker compose -p recovered7 run --rm -T web cat KEY_FILE_PATH &&
docker compose -p recovered7 up -d --wait
```

Use Forgot password in a fresh browser profile. After recovery, remove the used key file from the recovered volume. Compare tasks, permissions and history. Re-enroll other accounts individually. To roll back, reconcile any later edits, stop recovered7 with down, and restart veritas7 using its original image and volume. Preserve both until reconciled.

On a fresh checkout, run `npm ci` in standalone first. Run `sh test/container.sh` from standalone with Node 24+, jq, Compose with `--wait-timeout` support and a free port (default 17981) to rehearse creation, recreation, backup, restore, owner recovery and rollback on disposable 7.0 volumes. The drill builds from a private copy of the application files and checks that the non-root server can read them without write access. This drill does not convert a 6.4 database.

## Rehearse a 6.4 container upgrade

Use an isolated Docker host with Git history, Node 24 or later, Chrome and a checkout containing the 6.4.0 tag. From the repository root, build the original production image. The archive must include the whole tree.

```sh
sh <<'REHEARSAL'
set -eu
test "$(git rev-parse 'v6.4.0^{commit}')" = 206b89fa5ca35675a117c2de03b879c5774bd080
tag="vk-rehearsal:$(node -p 'crypto.randomUUID()')"
trap 'docker image rm "$tag"' EXIT
git archive v6.4.0 | docker build -t "$tag" -
image=$(docker image inspect --format '{{.Id}}' "$tag")
cd standalone
npm ci
VERITAS_TEST_64_IMAGE="$image" node --test test/installed-64.js
REHEARSAL
```

The test runs the old server modules without network access and attaches a new anonymous volume at `/app/data`. The 6.4 SQLite safety check can reject the container overlay because locking is unverified. Use a Docker volume on a supported local filesystem. Leave the check enabled.

The rehearsal creates four fictional tasks, exports a scoped workspace and a full backup, restores the backup to a separate database and compares each exported table. It checks the titles, locations and dependency after importing into an offline personal board and a signed-in local workspace. The test removes its own container and anonymous volume on completion. The shell removes only the unique image tag created for this run. If cleanup fails, check for a leftover test container before removing the tag. Keep any image used by a running service. Run the same test without the environment variable on macOS with Swift and the installed 6.4.0 Mac app to exercise that installation separately.

For real data, follow the [migration runbook](../MIGRATION.md). Keep the original image, volume and validated full backup until reconciliation and rollback are complete.
