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
printf '#!%s\nimport("./%s/run.mjs").then(m=>m.main());\n' "$node" "${dir##*/}" >"$dir/action"
chmod 700 "$dir/action"
mv "$dir/action" "$dest/veritas-run"
echo "Installed the VERITAS task action in $dest"
