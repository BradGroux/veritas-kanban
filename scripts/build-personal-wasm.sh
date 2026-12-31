#!/bin/sh
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"

# Passing --target keeps the backend selection out of host binaries and build
# scripts. Preserve caller rustflags and allow an isolated matching sysroot.
separator=$(printf '\037')
flags=${CARGO_ENCODED_RUSTFLAGS-}
if [ -z "$flags" ] && [ -n "${CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS-}" ]; then
    flags=$(printf '%s' "$CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS" | tr ' ' "$separator")
fi
if [ -n "${VERITAS_WASM_SYSROOT-}" ]; then
    flags="${flags}${flags:+$separator}--sysroot=$VERITAS_WASM_SYSROOT"
fi
flags="${flags}${flags:+$separator}--cfg=getrandom_backend=\"custom\""
CARGO_ENCODED_RUSTFLAGS="$flags" exec cargo build --locked --release --target wasm32-unknown-unknown -p veritas-browser
