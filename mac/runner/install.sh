#!/bin/bash
# Optional Mac developer setup for VERITAS coding assignments.
# The user installs this action. Neither VERITAS distribution installs scripts.
#
# What this script does:
# - Checks for Node.js 24+, npm, and /usr/bin/git (Xcode Command Line Tools).
# - Copies the runner files and lockfile into ~/Library/Application Scripts/io.digitalmeld.veritas.mac/.
# - Installs the pinned SDK dependency with `npm ci --ignore-scripts --omit=optional`.
# - Writes the `veritas-run` launcher recording your Node path (no API keys or tokens are stored).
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
cp package.json package-lock.json run.mjs fixture.mjs providers.mjs checkout-tools.mjs confine.mjs "$dir/"
(cd "$dir"; npm ci --ignore-scripts --omit=optional --no-audit --no-fund)
# Only record the two explicit, non-secret OpenClaw settings.
"$node" --input-type=module - "$dir" "$node" <<'JS'
import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { launcher, repairSettings } from './installed.mjs';
import { openClawOptions } from './providers.mjs';
const dir = process.argv[2];
const options = repairSettings(dir+'/../veritas-run', process.env);
const {VERITAS_OPENCLAW_CODEX_STATE:state,VERITAS_OPENCLAW_CODEX_MODEL:model}=options;
openClawOptions('/work',state,model);
writeFileSync(dir+'/action', launcher(process.argv[3], basename(dir), options));
JS
chmod 700 "$dir/action"
mv "$dir/action" "$dest/veritas-run"
trap - EXIT
echo "Installed the VERITAS task action in $dest"
