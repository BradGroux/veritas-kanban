#!/bin/bash
# User-initiated, separate from the coding action and app bundle.
set -euo pipefail
cd "$(dirname "$0")"
node="$(command -v node)"
[[ "$node" == /* && "$node" != *[[:space:]]* ]] || exit 1
umask 077
dest="$HOME/Library/Application Scripts/io.digitalmeld.veritas.mac"
mkdir -p "$dest"
dir="$(mktemp -d "$dest/pi.XXXXXXXX")"
trap 'rm -rf -- "$dir"' EXIT
cp pi-review.mjs ../../standalone/{pi,pi-turn,pi-local}.js ../../standalone/package{,-lock}.json "$dir/"
(cd "$dir"; npm ci --ignore-scripts --omit=dev --no-audit --no-fund)
"$node" --input-type=module - "$dir" "$node" <<'JS'
import {writeFileSync} from "node:fs";
import {basename} from "node:path";
import {pathToFileURL} from "node:url";
import {randomUUID} from "node:crypto";
const dir=process.argv[2];
try{
  const {setup}=await import(pathToFileURL(dir+"/pi-review.mjs"));
  const entry=process.env.VERITAS_PI_CLI||"/opt/homebrew/opt/pi-coding-agent/libexec/bin/pi";
  const options=JSON.parse(process.env.VERITAS_PI_REVIEW);
  await setup(entry,options);
  writeFileSync(dir+"/action",[
    "#!"+process.argv[3],
    'import("./'+basename(dir)+'/pi-review.mjs").then(m=>m.main(...'+JSON.stringify([entry,options,randomUUID()])+'));',
    ''
  ].join('\n'),{mode:0o700});
}catch{
  console.error("Check Pi 1.10.0 or 1.12.0, the model configuration and .agents/skills in the detached checkout.");
  process.exit(1);
}
JS
mv "$dir/action" "$dest/veritas-pi"
trap - EXIT
echo "Open Settings → AI providers → Check Pi to use task reviews."
