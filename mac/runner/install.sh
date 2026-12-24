#!/bin/bash
# The user installs this action. Neither VERITAS distribution installs scripts.
set -euo pipefail
cd "$(dirname "$0")"
for tool in node npm; do
  command -v "$tool" >/dev/null || { echo "Install $tool before installing the VERITAS action." >&2; exit 1; }
done
# The runner uses the system Git. Its stub can exist before the tools do.
/usr/bin/git --version >/dev/null 2>&1 || {
  echo "Install the Xcode Command Line Tools with xcode-select --install and retry." >&2
  exit 1
}
node="$(command -v node)"
[[ "$node" == /* && "$node" != *[[:space:]]* ]] || {
  echo "Choose an absolute Node executable path without whitespace." >&2
  exit 1
}
"$node" -e 'if (+process.versions.node.split(".")[0]<24) { console.error("VERITAS requires Node 24 or newer."); process.exit(1); }
if (process.execPath.includes(":")) { console.error("Choose a Node installation outside paths containing a colon."); process.exit(1); }'
dest="$HOME/Library/Application Scripts/io.digitalmeld.veritas.mac"
mkdir -p "$dest"
umask 077
dir="$(mktemp -d "$dest/runner.XXXXXXXX")"
trap 'rm -rf -- "$dir"' EXIT
cp package.json package-lock.json run.mjs fixture.mjs providers.mjs "$dir/"
(cd "$dir"; npm ci --ignore-scripts --omit=optional --no-audit --no-fund)
# Only record the two explicit, non-secret OpenClaw settings.
"$node" --input-type=module - "$dir" "$node" <<'JS'
import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { openClawOptions } from './providers.mjs';
const dir = process.argv[2];
const {VERITAS_OPENCLAW_CODEX_STATE:state,VERITAS_OPENCLAW_CODEX_MODEL:model}=process.env;
openClawOptions('/work',state,model);
const settings = state ? {VERITAS_OPENCLAW_CODEX_STATE:state,VERITAS_OPENCLAW_CODEX_MODEL:model} : {};
writeFileSync(dir+'/action', [
  // Preserve the stable Homebrew symlink across upgrades.
  '#!'+process.argv[3],
  'Object.assign(process.env,'+JSON.stringify(settings)+');',
  'import("./'+basename(dir)+'/run.mjs").then(m=>m.main());',
  ''
].join('\n'));
JS
chmod 700 "$dir/action"
mv "$dir/action" "$dest/veritas-run"
trap - EXIT
echo "Installed the VERITAS task action in $dest"
