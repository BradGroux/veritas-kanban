#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash script/build_and_run.sh --build
binary="$PWD/dist/VERITAS.app/Contents/MacOS/VeritasMac"
id="$(uuidgen)"
trap '"$binary" --verify-keychain "$id" cleanup' EXIT
for phase in remember replace disconnect empty; do
  "$binary" --verify-keychain "$id" "$phase"
  echo "Keychain restart check passed ($phase)"
done
