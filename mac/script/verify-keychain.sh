#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash script/build_and_run.sh --build
node script/verify-keychain.mjs debug
