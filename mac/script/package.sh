#!/bin/bash
# Run against a fresh universal build. Never upload or publish implicitly.
set -euo pipefail
cd "$(dirname "$0")/.."
channel="${1:?Specify direct or store}"
app="${2:?Supply the full path from build_and_run.sh --release}"
[[ "$app" == "$PWD"/dist/release.*/VERITAS.app && -d "$app" ]]
# An explicit request keeps the default Store workflow unchanged.
timestamp=
if (( $# > 2 )); then
  [[ $# == 3 && "$channel" == store && "$3" == --timestamp ]] ||
    { echo "Only store accepts an optional --timestamp." >&2; exit 2; }
  timestamp=--timestamp
fi
out="$(dirname "$app")"
[[ ! -e "$out/submission.zip" && ! -e "$out/VERITAS.pkg" && ! -e "$app/Contents/embedded.provisionprofile" ]] ||
  { echo "Use a fresh release build for each channel." >&2; exit 1; }
codesign --verify --strict "$app"
# The signature, updated plist and embedded profile must also be readable after installation.
umask 022
check_readable() {
  local blocked
  blocked=$(find "$app" \( -type d ! -perm -005 \) -o \( -type f ! -perm -004 \))
  [[ -z "$blocked" ]] || { echo "App contains files other accounts cannot read." >&2; exit 1; }
}
check_readable
case "$channel" in
direct|store) plutil -insert VeritasChannel -string "$channel" "$app/Contents/Info.plist" ;;
esac
case "$channel" in
direct)
  codesign --force --options runtime --timestamp --entitlements Veritas.entitlements \
    --sign "${DEVELOPER_ID:?Set Developer ID Application identity}" "$app"
  codesign --verify --strict -R '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$app"
  check_readable
  ditto -c -k --keepParent "$app" "$out/submission.zip"
  ;;
store)
  : "${STORE_PROFILE:?Set distribution profile path}" "${STORE_APPLICATION:?Set distribution identity}" "${STORE_INSTALLER:?Set installer identity}"
  case "$STORE_APPLICATION" in
    "Apple Distribution: "*|"3rd Party Mac Developer Application: "*) ;;
    *) echo "Expected a Mac App Store application signing identity" >&2; exit 1 ;;
  esac
  [[ "$STORE_INSTALLER" == "3rd Party Mac Developer Installer: "* ]] ||
    { echo "Expected a Mac App Store installer identity" >&2; exit 1; }
  security cms -D -i "$STORE_PROFILE" > "$out/profile.plist"
  id="$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")"
  team="$(plutil -extract TeamIdentifier.0 raw "$out/profile.plist")"
  identifier="$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.application-identifier' "$out/profile.plist")"
  [[ "$identifier" == "$team.$id" ]] || { echo "Profile does not match app" >&2; exit 1; }
  if plutil -extract ProvisionedDevices xml1 -o - "$out/profile.plist" >/dev/null 2>&1 ||
    [[ "$(plutil -extract ProvisionsAllDevices raw "$out/profile.plist" 2>/dev/null || true)" == true ]]; then
    echo "Expected a Store distribution profile" >&2
    exit 1
  fi
  [[ "$STORE_APPLICATION" == *"($team)" && "$STORE_INSTALLER" == *"($team)" ]] ||
    { echo "Signing team mismatch" >&2; exit 1; }
  plutil -replace LSApplicationCategoryType -string public.app-category.productivity "$app/Contents/Info.plist"
  cp Veritas.entitlements "$out/store.plist"
  /usr/libexec/PlistBuddy -c "Add :com.apple.application-identifier string $identifier" \
    -c "Add :com.apple.developer.team-identifier string $team" "$out/store.plist"
  # Apple 91109. Copy the signed CMS bytes without Finder download metadata.
  embedded="$app/Contents/embedded.provisionprofile"
  (umask 022; cat "$STORE_PROFILE" > "$embedded")
  cmp "$STORE_PROFILE" "$embedded"
  attributes=$(xattr -r "$app")
  if [[ "$attributes" == *": com.apple.quarantine"* ]]; then
    echo "Store staging contains download metadata (91109)" >&2
    exit 1
  fi
  codesign --force --options runtime ${timestamp:+"$timestamp"} --entitlements "$out/store.plist" --sign "$STORE_APPLICATION" "$app"
  codesign --verify --strict "$app"
  check_readable
  if [[ -n "$timestamp" ]]; then
    for arch in arm64 x86_64; do
      LC_ALL=C codesign -dvvv --arch "$arch" "$app" 2>&1 | grep '^Timestamp=.'
    done
  fi
  productbuild ${timestamp:+"$timestamp"} --component "$app" /Applications --sign "$STORE_INSTALLER" "$out/VERITAS.pkg"
  signature=$(LC_ALL=C pkgutil --check-signature "$out/VERITAS.pkg")
  printf '%s\n' "$signature"
  if [[ -n "$timestamp" ]]; then
    grep -F 'Signed with a trusted timestamp on:' <<< "$signature"
  fi
  ;;
*) exit 2 ;;
esac
