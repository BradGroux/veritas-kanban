# Run a local VERITAS 7 server with Compose

Use the native image for a local preview with disposable data. Keep the existing image and volume together for rollback. This recipe needs Docker with Compose v2 and an image built for your Linux architecture. See the [native package instructions](../../packaging/native/RUNTIME.md) and [release hold](rust/README.md).

[Choose the source version](../../README.md#choose-the-source-version). From the repository root, build the staging directory with the matching Rust target, wasm32-unknown-unknown target, Python 3.11 or newer and Linux musl compiler configured. This example uses ARM64. For Linux x86-64, use `x86_64-unknown-linux-musl` and `linux/amd64`.

```sh
umask 077
stage=$(mktemp -d)
cargo fetch --locked
python3 packaging/native/package.py --target aarch64-unknown-linux-musl --output "$stage/package"
docker build --platform linux/arm64 -t vk-native:local "$stage/package/oci-context"
```

Run this on a trusted Docker host in a new project. Keep untrusted containers off its network. Never mount the 6.4 volume here.

```sh
export VERITAS_NATIVE_IMAGE=vk-native:local
export VERITAS_PORT=7030
docker compose -f packaging/native/compose.yaml -p veritas7 up -d --wait
docker compose -f packaging/native/compose.yaml -p veritas7 ps
docker compose -f packaging/native/compose.yaml -p veritas7 port veritas "$VERITAS_PORT"
```

Confirm the binding is 127.0.0.1. Open the reported address and create a test owner. Save the recovery key privately. If the port is busy, choose an unused port before the first visit. Use the same address and browser profile when reopening a Personal Board. The native health check tests availability. Sign in and save a task to check the application.

This recipe serves a local workspace. Set up a private team proxy on a [separate native host](../TEAM-BROWSER.md#set-up-one-team-server). If the container is healthy but the Mac cannot connect, check `docker context show`, the published port and the URL from the Mac. Preserve the project and its volume while diagnosing connection problems.

## Restart and copy

The named volume holds `/data/workspace`. Stop with `docker compose -f packaging/native/compose.yaml -p veritas7 down` and restart with the same project, image and port. Leave the volume in place. Back up Personal Boards from the browser or Mac app.

Use the matching native `vk` on the host to check the copied archive. The commands below create a private directory and use its unique name for the archive in the volume. They stop at the first error.

```sh
(
  set -e
  umask 077
  copy=$(mktemp -d "${TMPDIR:-/tmp}/vk-backup.XXXXXXXXXX")
  archive="/data/${copy##*/}.vk"
  docker compose -f packaging/native/compose.yaml -p veritas7 exec -T veritas /usr/local/bin/vk operator backup "$archive"
  docker compose -f packaging/native/compose.yaml -p veritas7 exec -T veritas /usr/local/bin/vk operator verify "$archive"
  docker compose -f packaging/native/compose.yaml -p veritas7 cp "veritas:$archive" "$copy/preview.vk"
  vk operator verify "$copy/preview.vk"
  printf 'Verified host copy %s\nVolume archive %s\n' "$copy/preview.vk" "$archive"
)
```

Use only the path printed after both checks succeed. Keep an encrypted off-host copy. The original archive remains on the private volume. Include these archives in your storage and retention plan.

## Restore and roll back

Use [native restore and account recovery](rust/NATIVE.md#compare-an-existing-server-archive) with a new directory. The [container verification fixture](../../packaging/native/verify-container.py) restores to a separate path on a disposable volume, resets the owner and opens the recovered copy under a separate container. Keep the original image and volume. Before switching back, reconcile writes made on the recovered copy, stop that service and restart the original with its matching image and volume.

The native image has no shell. Run `vk` directly through Compose. Use the separate [6.4 migration runbook](../MIGRATION.md) before importing a reviewed export.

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
