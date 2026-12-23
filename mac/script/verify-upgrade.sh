#!/bin/bash
# Rehearse a WebKit client upgrade without opening any persistent user store.
set -euo pipefail
cd "$(dirname "$0")/.."
previous="${1:?Supply a previous signed VERITAS 7 app by absolute path}"
[[ "$previous" == /*.app ]]
node --input-type=module - "$previous" <<'JS'
import { existsSync } from 'node:fs';
import { inspect } from './script/inspect-signed.mjs';
const app = process.argv[2];
const beta = existsSync(app + '/Contents/_MASReceipt/receipt');
const { build, commit } = inspect(app, beta);
console.log('Previous client', beta ? 'TestFlight' : 'Developer ID', build, commit);
JS
./script/build_and_run.sh --build
temp="$(mktemp -d "$PWD/dist/upgrade.XXXXXXXX")"
trap 'rm -rf "$temp"' EXIT
app="$temp/VERITAS.app"
ditto dist/VERITAS.app "$app"
old="$previous/Contents/Resources/Personal.html"
current="$app/Contents/Resources/Personal.html"
if cmp -s "$old" "$current"; then
  echo "Choose a different earlier client." >&2
  exit 1
fi
cp "$old" "$app/Contents/Resources/Previous.html"
codesign --force --sign - --options runtime --entitlements Veritas.entitlements "$app"
unset VK_VERIFY_PORT
"$app/Contents/MacOS/VeritasMac" --verify --previous-client
