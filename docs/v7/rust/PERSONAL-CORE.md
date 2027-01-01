# Optional Personal WebAssembly rules

The native server can include the shared Rust rule module in the Personal browser shell. Settings transfers then use the same rules as the server. Board saves check task links locally before the existing IndexedDB transaction. The browser still manages account-free setup, drafts, storage, revision checks and recovery.

Personal also uses Rust for workflow simulation and work transfers. The editor displays a simulation only while the same preview is current. Work transfer sends the selected export, project and type lists, ordering and task relationships to the local rule. Existing task content stays in the browser. Review the mapped tasks and confirm before saving. A workspace, revision or version change invalidates the preview.

The server and Mac builds apply the same rules to three client files during packaging. They reject a changed or ambiguous insertion point. Shared workspaces continue using the team service and do not load the optional Personal module. A missing module or incompatible interface leaves the local JavaScript rules available. A rejected transfer still fails validation.

## Build the optional module

Use the `wasm32-unknown-unknown` standard library for the same Rust release as the native build.

```sh
scripts/build-personal-wasm.sh

VERITAS_PERSONAL_WASM="$PWD/target/wasm32-unknown-unknown/release/veritas_browser.wasm" \
  cargo build --locked -p veritas-cli
```

The build embeds the module and its JavaScript adapter. Set `VERITAS_WASM_SYSROOT` when using a matching standard library installed in a separate directory. The browser module has no host imports. Its supported rules receive values from the caller and do not generate IDs.

The service worker caches the complete Personal shell under one revision. Adding or changing the module changes the cache revision. The next complete install activates the new shell. An existing offline session can still open with its previous complete cache. On a Mac, the Personal WebView uses the same contract through its installed Rust message handler. Browsers without the optional module or WebAssembly use the existing local JavaScript rules.

Open `/personal/` on your local native server and bookmark it after **Ready to reopen offline** appears. An older `/?personal` bookmark moves to the new path when the local server is available. It keeps the same browser storage, query values and deep-link destination. The old bookmark can still open an earlier complete cache offline. The new worker keeps its cache separate and limits navigation to `/personal/`. The server restricts the page and worker to local installations without an enrolled team.

If an update stops, keep the Personal tab open. Reconnect, then choose **Settings → Access → Retry offline update**. Each open tab offers one retry using the existing Personal worker registration. If the control is unavailable or the retry fails, keep working from the previous copy. Save a personal backup and restore it in a separate profile when the corrected build is available. Keep the original profile until you verify the restored board.

## Verify a packaged build

```sh
node scripts/rust-reference/personal-core.mjs /path/to/optional/vk /path/to/ordinary/vk
```

The second binary is optional. Use a native build without the module to check that the default shell starts offline in the same browser profile. The script then opens the build with the module and checks that it keeps the board. It also checks desktop and phone-width layouts, local settings, graph rejection, recovery after module eviction, unsent drafts and separate browser profiles. It checks that neither the task title nor the draft left the browser over HTTP.


For an offline workflow and transfer check, run the following commands. Repeat each with `--webkit` for WebKit. The first check stops the server before simulation, transfer, review and reload. The second replaces the cached interface with an incompatible version, checks that the draft and history survive recovery, then restores the supported module.

```sh
node scripts/rust-reference/personal-rules.mjs /path/to/optional/vk
node scripts/rust-reference/personal-core-incompatibility.mjs /path/to/optional/vk
```

## Recover from loss of local storage

Run `node scripts/rust-reference/personal-storage-loss.mjs /path/to/vk` in Chrome and repeat with `--webkit`. The fixture disconnects two disposable profiles in turn. It downloads a full backup in a second tab and deletes the Personal IndexedDB database while keeping the cached app. The desktop case first aborts a save with a simulated quota error. The phone case removes storage before the next edit.

Check that keyboard focus reaches **Download my copy** and the partial copy includes the newer draft. The fresh board must reject that copy for restore. Restoring the full backup through Settings must recover the saved task, earlier draft and history under a new workspace ID. See [personal recovery](../../../standalone/README.md#recover-a-personal-board) for user instructions.

Playwright WebKit is a browser engine check. Installed Safari, assistive technology, operating system eviction and the two signed Mac distributions require their own evidence.
