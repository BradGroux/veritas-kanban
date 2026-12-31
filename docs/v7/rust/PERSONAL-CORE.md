# Optional Personal WebAssembly rules

The native server can include the shared Rust rule module in the Personal browser shell. Settings transfers then use the same rules as the server. Board saves check task links locally before the existing IndexedDB transaction. The browser still manages account-free setup, drafts, storage, revision checks and recovery.

The current Personal client uses the shared module for settings transfer and validation of task relationships. Other Personal flows continue to use their established JavaScript rules. The v1 rule contract also exposes workflow simulation and work transfer to local clients.

## Build the optional module

Use the `wasm32-unknown-unknown` standard library for the same Rust release as the native build.

```sh
scripts/build-personal-wasm.sh

VERITAS_PERSONAL_WASM="$PWD/target/wasm32-unknown-unknown/release/veritas_browser.wasm" \
  cargo build --locked -p veritas-cli
```

The build embeds the module and its JavaScript adapter. Set `VERITAS_WASM_SYSROOT` when using a matching standard library installed in a separate directory. The browser module has no host imports. Its supported rules receive values from the caller and do not generate IDs.

The service worker caches the complete Personal shell under one revision. Adding or changing the module changes the cache revision. The next complete install activates the new shell. An existing offline session can still open with its previous complete cache. On a Mac, the Personal WebView uses the same contract through its installed Rust message handler. Browsers without the optional module or WebAssembly use the existing local JavaScript rules.

## Verify a packaged build

```sh
node scripts/rust-reference/personal-core.mjs /path/to/optional/vk /path/to/ordinary/vk
```

The second binary is optional. Supplying it exercises a browser cache upgrade in place. The script uses disposable Chrome profiles and compares desktop and phone-width layouts, the local settings reply, graph rejection, a cold offline restart, draft recovery and isolation between profiles. It checks that neither the task title nor the draft left the browser over HTTP.
