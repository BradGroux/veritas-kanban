# Run a local VERITAS 7 server with Compose

From the checkout, use Docker with Compose v2 or newer. Substitute `docker-compose` for `docker compose` if installed separately. Use a dedicated project name on a trusted Docker host. Never mount the 6.4 volume here. Read the [migration runbook](../MIGRATION.md) before importing a reviewed 6.4 export.

```sh
cd standalone
export VERITAS_PORT=7030
docker compose -p veritas7 up -d --build --wait
docker compose -p veritas7 ps
docker compose -p veritas7 port web 7030
```

Confirm the binding is 127.0.0.1 on the configured port. Open http://127.0.0.1:7030 and create the owner. Save the recovery key privately. If another installation owns the port, choose a different unused port for both Compose and the browser. Keep this port stable for browser storage.

The container listens on its Docker network. Keep other containers off that network. Never expose the port on the LAN or run the container flag outside Docker. This recipe covers a local server. For private team hosting use the [enrolled team procedure](../../standalone/README.md). The health check tests HTTP availability. Sign in and verify a saved task separately.

## Restart and copy

The named volume holds /data/workspace. Browser-only profiles and drafts need separate backups. To stop, use `docker compose -p veritas7 down` without the volume removal flag. Restart with the same project name and port. For a backup, stop editing and choose a fresh private destination outside the checkout.

```sh
umask 077
copy=$(mktemp -d)
docker compose -p veritas7 exec -T web node workspace.js backup /data/snapshot.json &&
docker compose -p veritas7 exec -T web node workspace.js verify /data/snapshot.json &&
docker compose -p veritas7 exec -T web cat /data/snapshot.json >"$copy/snapshot.json"
```

Use a unique filename each time. Keep an encrypted off-host copy. Review the [backup exclusions and account recovery steps](../../standalone/README.md).

## Restore and roll back

Choose an unused Compose project. Keep the original volume intact and stop its server before starting the recovered instance. Verify the copy again in the new volume.

```sh
docker compose -p veritas7 down
docker compose -p recovered7 build web
docker compose -p recovered7 run --rm -T web sh -ec '
  umask 077
  cat >/data/copy.json
  node workspace.js verify /data/copy.json
  node workspace.js restore /data/copy.json /data/workspace
' <"$copy/snapshot.json"
```

Stop on any error. Confirm the owner in the report. Replace samlee with that username. Read the returned keyFile privately inside the recovered volume with `docker compose -p recovered7 run --rm -T web cat KEY_FILE_PATH`.

```sh
docker compose -p recovered7 run --rm -T web node server.js reset samlee
docker compose -p recovered7 up -d --wait
```

Use Forgot password in a fresh browser profile, then compare tasks, permissions and history. Re-enroll other accounts individually. To roll back, reconcile any later edits, stop recovered7 with down, and restart veritas7 using its original image and volume. Preserve both until reconciled.

Run `sh test/container.sh` from standalone with Node 24+, jq and a free port (default 17981) to rehearse creation, recreation, backup, restore, owner recovery and rollback on disposable 7.0 volumes. This drill does not convert a 6.4 database.
