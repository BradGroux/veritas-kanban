#!/bin/bash
# Run against a fresh universal build. Never upload or publish implicitly.
set -euo pipefail
cd "$(dirname "$0")/.."
channel="${1:?Specify direct or store}"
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
store)
  : "${STORE_PROFILE:?Set distribution profile path}" "${STORE_APPLICATION:?Set distribution identity}" "${STORE_INSTALLER:?Set installer identity}"
  security cms -D -i "$STORE_PROFILE" > "$out/profile.plist"
  id="$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")"
  team="$(plutil -extract TeamIdentifier.0 raw "$out/profile.plist")"
  identifier="$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.application-identifier' "$out/profile.plist")"
  [[ "$identifier" == "$team.$id" ]] || { echo "Profile does not match app" >&2; exit 1; }
  cp Veritas.entitlements "$out/store.plist"
  /usr/libexec/PlistBuddy -c "Add :com.apple.application-identifier string $identifier" \
    -c "Add :com.apple.developer.team-identifier string $team" "$out/store.plist"
  cp "$STORE_PROFILE" "$app/Contents/embedded.provisionprofile"
  codesign --force --options runtime --entitlements "$out/store.plist" --sign "$STORE_APPLICATION" "$app"
  codesign --verify --strict "$app"
  productbuild --component "$app" /Applications --sign "$STORE_INSTALLER" "$out/VERITAS.pkg"
  pkgutil --check-signature "$out/VERITAS.pkg"
  ;;
*) exit 2 ;;
esac
