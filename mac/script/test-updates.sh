#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
swiftc Sources/VeritasMac/UpdateCheck.swift Tests/UpdateTests.swift -o "$tmp/updates"
"$tmp/updates"
