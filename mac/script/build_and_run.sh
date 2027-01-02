#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
node script/test-workspace-prompts.mjs
app="$PWD/dist/VERITAS.app"
mode="${1:-run}"
pair=false
if [[ "$mode" == --release-pair ]]; then
  pair=true
  mode=--release
fi
export ESBUILD="$PWD/node_modules/.bin/esbuild"
[[ -x "$ESBUILD" ]] || npm ci --ignore-scripts
repo="$(cd .. && pwd -P)"
rust_target_dir="${CARGO_TARGET_DIR:-$repo/target}"
[[ "$rust_target_dir" == /* ]] || rust_target_dir="$PWD/$rust_target_dir"

build_mac() {
  local arch="$1" profile="$2" target archive
  local -a cargo_flags swift_flags
  case "$arch" in
    arm64) target=aarch64-apple-darwin ;;
    x86_64) target=x86_64-apple-darwin ;;
    *) echo "Unsupported Mac architecture: $arch" >&2; exit 1 ;;
  esac
  cargo_flags=(--locked --target "$target" --target-dir "$rust_target_dir" -p veritas-mac-bridge)
  if [[ "$profile" == release ]]; then
    cargo_flags+=(--release)
  fi
  (
    cd "$repo"
    MACOSX_DEPLOYMENT_TARGET=14.0 cargo build "${cargo_flags[@]}"
  )
  archive="$rust_target_dir/$target/$profile/libveritas_mac_bridge.a"
  [[ -f "$archive" ]] || { echo "The native Personal Board archive is missing." >&2; exit 1; }
  swift_flags=(-Xswiftc -DVERITAS_RUST_CORE -Xlinker "$archive" -Xlinker -liconv)
  if [[ "$profile" == release ]]; then
    swift_flags+=(-c release --triple "$arch-apple-macosx14.0")
  fi
  swift build "${swift_flags[@]}"
}

case "$mode" in
--release)
  # Installed files belong to root. Keep staging private, but the app readable by every user.
  umask 022
  revision="$(git rev-parse --verify HEAD)"
  [[ -z "$(git status --porcelain)" ]] || { echo "Release build requires a clean checkout." >&2; exit 1; }
  node script/store-pages.mjs --check
  mkdir -p dist
  output="$(mktemp -d "$PWD/dist/release.XXXXXXXX")"
  app="$output/VERITAS.app"
  for arch in arm64 x86_64; do
    triple="$arch-apple-macosx14.0"
    build_mac "$arch" release
    cp "$(swift build -c release --triple "$triple" --show-bin-path)/VeritasMac" "$output/$arch"
  done
  bin="$output/VeritasMac"
  lipo -create "$output/arm64" "$output/x86_64" -output "$bin"
  case "$(lipo -archs "$bin")" in
    "x86_64 arm64"|"arm64 x86_64") ;;
    *) echo "Missing architecture" >&2; exit 1 ;;
  esac
  ;;
--verify|--verify-projects|--verify-task-link|--build|run)
  build_mac "$(uname -m)" debug
  bin="$(swift build --show-bin-path)/VeritasMac"
  ;;
*) exit 2 ;;
esac
if [[ "$mode" == --verify-projects ]]; then
  mkdir -p dist
  scratch="$(mktemp -d "$PWD/dist/projects.XXXXXXXX")"
  trap 'rm -rf "$scratch"' EXIT
  app="$scratch/VERITAS.app"
fi
mkdir -p "$app/Contents/"{MacOS,Resources}
install -m755 "$bin" "$app/Contents/MacOS/VeritasMac"
node script/assemble.mjs "$app/Contents/Resources/Personal.html"
cp script/store-gallery.js "$app/Contents/Resources/StoreGallery.js"
cp script/personal-checks.js "$app/Contents/Resources/PersonalChecks.js"
cp script/interaction-checks.js "$app/Contents/Resources/InteractionChecks.js"
cp script/rehearsal.js "$app/Contents/Resources/Rehearsal.js"
cp script/live-cloud.js "$app/Contents/Resources/LiveCloud.js"
cp script/team-recovery.js "$app/Contents/Resources/TeamRecovery.js"
cp script/project-restart.js "$app/Contents/Resources/ProjectRestart.js"
mkdir -p "$app/Contents/Resources/Help"
cp ../docs/mac/{index.html,privacy.html,style.css} "$app/Contents/Resources/Help/"
cp ../standalone/LUCIDE-LICENSE "$app/Contents/Resources/"
cp Veritas.icns "$app/Contents/Resources/Veritas.icns"
cp Info.plist "$app/Contents/"
if [[ "$mode" == --release ]]; then
  python3 -B ../packaging/native/mac-notices.py "$app/Contents/Resources/Notices"
  [[ "$revision" == "$(git rev-parse HEAD)" && -z "$(git status --porcelain)" ]] ||
    { echo "Checkout changed during build." >&2; exit 1; }
  chmod -R a+rX "$app"
  plutil -insert VeritasSourceRevision -string "$revision" "$app/Contents/Info.plist"
fi
codesign --sign - --options runtime --force --entitlements Veritas.entitlements "$app"
codesign --verify --strict "$app"
case "$mode" in
--verify) "$app/Contents/MacOS/VeritasMac" --verify; node script/server-smoke.mjs ;;
--verify-projects)
  node script/verify-projects.mjs debug "$app"
  ;;
--verify-task-link)
  # Address this bundle explicitly. Do not change the user's default URL handler.
  receipt="$(mktemp)"
  trap 'rm -f "$receipt"' EXIT
  open -W -n -a "$app" --stdout "$receipt" 'veritas://task/task_fixture?tab=work-products' --args --verify --verify-task-delivery
  cat "$receipt"
  grep -qF 'macOS delivered the task URL to the isolated board.' "$receipt"
  grep -qF 'Legacy task link opened Results in the selected workspace.' "$receipt"
  grep -qF 'Personal erase and isolation of other website data passed.' "$receipt"
  ;;
--build) ;;
--release)
  if $pair; then
    # Preserve both Mach-O UUIDs before channel-specific signing.
    store="$(mktemp -d "$PWD/dist/release.XXXXXXXX")/VERITAS.app"
    ditto "$app" "$store"
    diff -qr "$app" "$store"
    codesign --verify --strict --deep --all-architectures "$store"
    printf 'Direct: %s\nStore: %s\n' "$app" "$store"
  else
    echo "$app"
  fi
  ;;
run) open "$app" ;;
*) exit 2 ;;
esac
