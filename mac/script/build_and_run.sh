#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
app="$PWD/dist/VERITAS.app"
mode="${1:-run}"
export ESBUILD="$PWD/node_modules/.bin/esbuild"
[[ -x "$ESBUILD" ]] || npm ci --ignore-scripts
case "$mode" in
--release)
  revision="$(git rev-parse --verify HEAD)"
  [[ -z "$(git status --porcelain)" ]] || { echo "Release build requires a clean checkout." >&2; exit 1; }
  node script/store-pages.mjs --check
  mkdir -p dist
  output="$(mktemp -d "$PWD/dist/release.XXXXXXXX")"
  app="$output/VERITAS.app"
  for arch in arm64 x86_64; do
    triple="$arch-apple-macosx14.0"
    swift build -c release --triple "$triple"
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
  swift build
  bin="$(swift build --show-bin-path)/VeritasMac"
  ;;
*) exit 2 ;;
esac
exercise=script/rehearsal.js
if [[ "$mode" == --verify-projects ]]; then
  mkdir -p dist
  scratch="$(mktemp -d "$PWD/dist/projects.XXXXXXXX")"
  trap 'rm -rf "$scratch"' EXIT
  app="$scratch/VERITAS.app"
  exercise=script/project-restart.js
fi
mkdir -p "$app/Contents/"{MacOS,Resources}
install -m755 "$bin" "$app/Contents/MacOS/VeritasMac"
node script/assemble.mjs "$app/Contents/Resources/Personal.html"
cp "$exercise" "$app/Contents/Resources/Rehearsal.js"
mkdir -p "$app/Contents/Resources/Help"
cp ../docs/mac/{index.html,privacy.html,style.css} "$app/Contents/Resources/Help/"
cp ../standalone/LUCIDE-LICENSE "$app/Contents/Resources/"
cp Veritas.icns "$app/Contents/Resources/Veritas.icns"
cp Info.plist "$app/Contents/"
if [[ "$mode" == --release ]]; then
  [[ "$revision" == "$(git rev-parse HEAD)" && -z "$(git status --porcelain)" ]] ||
    { echo "Checkout changed during build." >&2; exit 1; }
  plutil -insert VeritasSourceRevision -string "$revision" "$app/Contents/Info.plist"
fi
codesign --sign - --options runtime --force --entitlements Veritas.entitlements "$app"
codesign --verify --strict "$app"
case "$mode" in
--verify) "$app/Contents/MacOS/VeritasMac" --verify; node script/server-smoke.mjs ;;
--verify-projects)
  unset VK_REHEARSAL_PORT VK_REHEARSAL_SESSION
  launch() {
    local expected="$1"
    shift
    "$app/Contents/MacOS/VeritasMac" --rehearse-release "$@" > "$scratch/result" || {
      tail -c 500 "$scratch/result"
      return 1
    }
    node -e '
      const rows = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse)
      require("assert").strictEqual(rows[0].state, process.argv[2])
      require("assert").strictEqual(rows.at(-1).done, true)
      console.log(rows[0].state)
    ' "$scratch/result" "$expected"
  }
  launch "Saved separate project views"
  launch "Restored last project and switched to Compact" --resume-rehearsal
  launch "Restored Home and preserved project overrides" --resume-rehearsal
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
--release) echo "$app" ;;
run) open "$app" ;;
*) exit 2 ;;
esac
