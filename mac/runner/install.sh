#!/bin/bash
# The user installs this action. Neither VERITAS distribution installs scripts.
set -euo pipefail
cd "$(dirname "$0")"
node="$(command -v node)"
[[ "$node" == /* && "$node" != *$'\n'* && "$node" != *" "* ]]
"$node" -e 'if (+process.versions.node.split(".")[0]<24) process.exit(1)'
dest="$HOME/Library/Application Scripts/io.digitalmeld.veritas.mac"
mkdir -p "$dest"
umask 077
dir="$(mktemp -d "$dest/runner.XXXXXXXX")"
cp package.json package-lock.json run.mjs fixture.mjs providers.mjs "$dir/"
(cd "$dir"; npm ci --ignore-scripts --omit=optional --no-audit --no-fund)
# Only record the two explicit, non-secret OpenClaw settings.
"$node" --input-type=module - "$dir" <<'JS'
import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { openClawOptions } from './providers.mjs';
const dir = process.argv[2];
const {VERITAS_OPENCLAW_CODEX_STATE:state,VERITAS_OPENCLAW_CODEX_MODEL:model}=process.env;
openClawOptions('/work',state,model);
const settings = state ? {VERITAS_OPENCLAW_CODEX_STATE:state,VERITAS_OPENCLAW_CODEX_MODEL:model} : {};
writeFileSync(dir+'/action', [
  '#!'+process.execPath,
  'Object.assign(process.env,'+JSON.stringify(settings)+');',
  'import("./'+basename(dir)+'/run.mjs").then(m=>m.main());',
  ''
].join('\n'));
JS
chmod 700 "$dir/action"
mv "$dir/action" "$dest/veritas-run"
echo "Installed the VERITAS task action in $dest"
