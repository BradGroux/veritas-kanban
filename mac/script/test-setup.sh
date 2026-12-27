#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
dir=$(mktemp -d)
trap 'rm -f "$dir/verify" && rmdir "$dir"' EXIT
swiftc -swift-version 6 Sources/VeritasMac/{ActionPipes,AssignmentReview,CodingTask}.swift script/verify-setup.swift -o "$dir/verify"
"$dir/verify"
