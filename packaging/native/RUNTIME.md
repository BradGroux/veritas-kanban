# VERITAS native server

This package includes the native server, command-line client and stdio worker in
one executable. It embeds the browser files, including the Personal WebAssembly
module, and links SQLite. The package contains the component versions and hashes
in `manifest.json`, the project license in `LICENSE`, and the distributed
notices in `notices/`.

If you unpacked the archive, run `./vk` from its directory in place of `vk`
in the commands below. In the container, use `/usr/local/bin/vk`.

Until 7.0 is released, use disposable data. Keep your existing standalone deployment
and backups intact. On a native host, start the app with
`vk serve --data /path/to/workspace`. The service binds
to host loopback. Set `PORT` to choose a port for both `vk serve` and `vk health`.

The Linux container uses a static musl executable and an empty base image.
It runs as UID and GID 10001. The source checkout’s
`packaging/native/compose.yaml` publishes the port on
host loopback, uses a named data volume, gives recovery commands temporary
storage and runs the health check with `vk health`. Keep the guest port and
published port equal. Keep untrusted containers off the VERITAS network.
The container accepts local HTTP requests and ignores forwarded identity. To
share a workspace, enroll a team and set `VERITAS_TEAM_HOST` to its private host
name. Members then connect through a private HTTPS proxy on the Docker host. See
`docs/v7/CONTAINERS.md` in the checkout for the complete steps.

The core service, built-in worker, health check and backup commands need no
Node.js, Python or shell. Optional features have separate prerequisites.

| Feature | Additional requirement |
| --- | --- |
| Browser UI and Personal mode | Supported browser |
| Native browser rehearsal | Local Chrome or Chromium |
| Local Studio recording and draft recovery | Chrome, FFmpeg with libx264 and ffprobe on the operator’s desktop |
| Reviewed Python worker | Separately installed Python runtime and approved local adapter |
| Local coding or model provider | Separately configured and approved provider |
| Private team access, native or container | Separately installed private HTTPS proxy, such as Tailscale Serve |

Use `vk operator backup FILE`, `vk operator verify FILE` and
`vk operator restore FILE NEW_DIRECTORY` for native snapshots. Point
`VERITAS_DATA` at the existing workspace when you create a backup on a native
host. The Compose service sets this path for you. Copy verified backups to
separate storage and rehearse restore into a new empty location. Keep the
original workspace and matching executable until the new install is verified.
The server saves the original database before an upgrade. An earlier version
can't open an upgraded workspace or a newer archive.

## Build a local package

Run the build commands at the root of a clean source checkout on a trusted
build host. To reproduce an archive, check out the `sourceRevision` from
its manifest first. Use Python 3.11 or newer, the Rust version in the
checkout’s `rust-toolchain.toml`, its standard
libraries for the selected target and `wasm32-unknown-unknown`, and a matching
C toolchain and linker. The Rust installation must include the standard library
copyright and license files in `share/doc/rust`. Stage the Cargo dependencies
before the offline build. Use a new output directory outside the checkout.

The packager keeps clean build outputs under `veritas-archives` in Cargo’s
target directory, separated by revision and compiler. This prevents a build
script from another checkout from bundling older browser files. Rehearsals
use a separate cache and cannot qualify as release packages.

The packager uses the same `scripts/build-personal-wasm.sh` as local browser
builds. If the matching WebAssembly standard library is installed separately,
set `VERITAS_WASM_SYSROOT` to its absolute sysroot. The script applies this
path and the browser backend selection only to the WebAssembly build.

```sh
cargo fetch --locked
stage=$(mktemp -d)
python3 packaging/native/package.py --target aarch64-unknown-linux-musl --output "$stage/build"
(cd "$stage/build" && shasum -a 256 -c ./*.sha256)
```

Choose `x86_64-unknown-linux-musl` for Intel or AMD Linux. For the host CLI on
Mac use `aarch64-apple-darwin` or `x86_64-apple-darwin`. These archives do
not package the desktop app. Follow `mac/README.md` in the checkout to build it separately.
Only Linux builds include an OCI context. Match the manifest to the reviewed
source revision and executable digest. Reject any package marked
`dirtyRehearsal` for distribution.
