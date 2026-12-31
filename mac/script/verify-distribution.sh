#!/bin/bash
# Compare signed deliverables with the app used for native evidence.
set -euo pipefail
app="${1:?Missing app}"
zip="${2:?Missing direct download}"
pkg="${3:?Missing Store package}"
revision="${4:?Missing capture commit}"
version="${5:?Missing version}"
[[ "$revision" =~ ^[a-f0-9]{40}$ ]]
team=RLBHD62MPW
id=io.digitalmeld.veritas.mac
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
check_bundle() {
  local bundle="$1" identity="$2" plist="$1/Contents/Info.plist" binary="$1/Contents/MacOS/VeritasMac"
  local expectedChannel=direct
  if [[ "$identity" == "3rd Party Mac Developer Application" ]]; then expectedChannel=store; fi
  [[ "$(plutil -extract VeritasChannel raw "$plist")" == "$expectedChannel" ]]
  codesign --verify --strict --deep --all-architectures "$bundle"
  codesign -dvv "$bundle" 2>&1 | grep -Fx "Authority=$identity: Digital Meld, Inc. ($team)"
  [[ "$(plutil -extract CFBundleIdentifier raw "$plist")" == "$id" ]]
  [[ "$(plutil -extract CFBundleShortVersionString raw "$plist")" == "$version" ]]
  [[ "$(plutil -extract VeritasSourceRevision raw "$plist")" == "$revision" ]] ||
    { echo "App build revision mismatch" >&2; exit 1; }
  local notices="$bundle/Contents/Resources/Notices"
  [[ -s "$notices/VERITAS-LICENSE" && -s "$notices/Rust/COPYRIGHT-library.html" ]]
  [[ "$(plutil -extract revision raw "$notices/rust-build.json")" == "$revision" ]]
  [[ "$(plutil -extract inventorySha256 raw "$notices/rust-build.json")" == \
    "$(shasum -a 256 "$notices/cargo-dependencies.json" | awk '{print $1}')" ]]
  case "$(lipo -archs "$binary")" in
    "arm64 x86_64"|"x86_64 arm64") ;;
    *) echo "Expected universal Mac binary" >&2; exit 1 ;;
  esac
  for arch in arm64 x86_64; do
    codesign -d --arch "$arch" --entitlements - --xml "$bundle" > "$work/entitlements.plist"
    for key in app-sandbox network.client files.user-selected.read-write; do
      [[ "$(/usr/libexec/PlistBuddy -c "Print :com.apple.security.$key" "$work/entitlements.plist")" == true ]]
    done
    if [[ "$identity" == "3rd Party Mac Developer Application" ]]; then
      [[ "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.application-identifier' "$work/entitlements.plist")" == "$team.$id" ]]
    fi
  done
}
check_bundle "$app" "Developer ID Application"
ditto -x -k "$zip" "$work/direct"
direct="$work/direct/VERITAS.app"
diff -qr "$app" "$direct"
xcrun stapler validate "$direct"
spctl -a -vv -t execute "$direct"
pkgutil --check-signature "$pkg" | grep -F "1. 3rd Party Mac Developer Installer: Digital Meld, Inc. ($team)"
pkgutil --expand-full "$pkg" "$work/store"
store="$work/store/$id.pkg/Payload/VERITAS.app"
attributes=$(xattr -r "$store")
if [[ "$attributes" == *": com.apple.quarantine"* ]]; then
  echo "Store payload contains download metadata (91109)" >&2
  exit 1
fi
# The installer writes root-owned files. Test other-user permission bits,
# not access by the signing user (Transporter 90255).
unreadable=$(find "$store" \( -type d ! -perm -005 \) -o \( -type f ! -perm -004 \))
if [[ -n "$unreadable" ]] ||
  [[ -z "$(find "$store/Contents/MacOS/VeritasMac" -perm -005)" ]]; then
  echo "Store payload inaccessible to standard users (90255) $unreadable" >&2
  exit 1
fi
check_bundle "$store" "3rd Party Mac Developer Application"
security cms -D -i "$store/Contents/embedded.provisionprofile" > "$work/profile.plist"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.application-identifier' "$work/profile.plist")" == "$team.$id" ]]
[[ "$(plutil -extract CFBundleVersion raw "$store/Contents/Info.plist")" == "$(plutil -extract CFBundleVersion raw "$app/Contents/Info.plist")" ]]
diff -qr "$app/Contents/Resources" "$store/Contents/Resources"
# Different channel signatures change the binary bytes. Compare both Mach-O UUIDs.
for channel in direct store; do
  xcrun dwarfdump --uuid "${!channel}/Contents/MacOS/VeritasMac" | awk '/^UUID:/ {print $2,$3}' | sort > "$work/$channel.ids"
  [[ "$(wc -l < "$work/$channel.ids")" -eq 2 ]]
done
cmp "$work/direct.ids" "$work/store.ids"
shasum -a 256 "$zip" "$pkg"
