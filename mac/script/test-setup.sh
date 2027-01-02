#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
target="${CARGO_TARGET_DIR:-$PWD/target}"
[[ "$target" == /* ]] || target="$PWD/$target"
cargo build --locked --target-dir "$target" -p veritas-mac-bridge
cd mac
dir=$(mktemp -d)
trap 'rm -f "$dir/verify" && rmdir "$dir"' EXIT
swiftc -swift-version 6 -DVERITAS_RUST_CORE -I Sources/CVeritasCore \
  Sources/VeritasMac/{ActionPipes,AssignmentReview,CodingTask,RustPersonalCore}.swift \
  script/verify-setup.swift "$target/debug/libveritas_mac_bridge.a" -liconv -o "$dir/verify"
"$dir/verify"
