#!/bin/bash
# Run against a fresh universal build. Never upload or publish implicitly.
set -euo pipefail
cd "$(dirname "$0")/.."
channel="${1:?Specify direct}"
app="${2:?Supply the full path from build_and_run.sh --release}"
[[ "$app" == "$PWD"/dist/release.*/VERITAS.app && -d "$app" ]]
out="$(dirname "$app")"
codesign --verify --strict "$app"
case "$channel" in
direct)
  codesign --force --options runtime --timestamp --entitlements Veritas.entitlements \
    --sign "${DEVELOPER_ID:?Set Developer ID Application identity}" "$app"
  codesign --verify --strict -R '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$app"
  ditto -c -k --keepParent "$app" "$out/submission.zip"
  ;;
*) exit 2 ;;
esac
