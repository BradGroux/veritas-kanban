#!/bin/sh
# Run from standalone with an unused loopback port, Docker Compose and jq.
set -eu
umask 077
tmp=$(mktemp -d)
id=vkdrill$(node -p 'crypto.randomUUID().replaceAll("-","")')
export PORT=${VERITAS_PORT:-17981}
export VERITAS_PORT=$PORT VERITAS_LINK_SESSION="$tmp/session"
unset VERITAS_TEAM_HOST
compose() (
  cd "$tmp/context"
  if command -v docker-compose >/dev/null; then docker-compose -p "$id" "$@"
  else docker compose -p "$id" "$@"; fi
)
cleanup() {
  id=$source_id
  compose down -v --rmi local || true
  id=${source_id}restore
  compose down -v --rmi local || true
  rm -rf "$tmp"
}
source_id=$id
trap cleanup EXIT
# Exercise restrictive source permissions even when the host checkout is public.
mkdir "$tmp/context"
cp -R Dockerfile .dockerignore compose.yaml package.json package-lock.json ./*.js public "$tmp/context/"
chmod -R go-rwx "$tmp/context"
compose up -d --build --wait --wait-timeout 60
test "$(compose port web "$PORT")" = "127.0.0.1:$PORT"
test "$(compose exec -T web id -u)" != 0
compose exec -T web sh -ec '
  for file in package.json package-lock.json ./*.js public/*; do
    test -r "$file" && test ! -w "$file" || exit 1
  done
'
account='{"username":"samlee","name":"Sam Lee","password":"test passphrase 52"}'
echo "$account" | node vk.js api setup --stdin >/dev/null
version() {
  node vk.js list | jq -e --arg uuid "$(node -p 'crypto.randomUUID()')" '{workspace,revision,version,mutation:$uuid}'
}
version | jq '.project="Coding"' | node vk.js initialize >/dev/null
version | jq '.project=0 | .title="Review pagination"' | node vk.js create >/dev/null
checktask() {
  node vk.js show 1 | jq -e '.title=="Review pagination"' >/dev/null
}
compose up -d --force-recreate --wait --wait-timeout 60
checktask
compose exec -T web node workspace.js backup /data/drill.json >/dev/null
compose exec -T web node workspace.js verify /data/drill.json >/dev/null
compose exec -T web cat /data/drill.json >"$tmp/backup"
compose down
original=$id
id=${id}restore
compose build web
compose run --rm -T web sh -ec 'umask 077; cat >/data/copy.json; node workspace.js verify /data/copy.json; node workspace.js restore /data/copy.json /data/workspace' <"$tmp/backup" >/dev/null
compose run --rm -T web node server.js reset samlee >"$tmp/key"
compose run --rm -T web cat "$(jq -er .keyFile "$tmp/key")" >"$tmp/code"
compose up -d --wait --wait-timeout 60
export VERITAS_LINK_SESSION="$tmp/recovered"
echo "$account" | jq --rawfile code "$tmp/code" '.code=($code|rtrimstr("\n")) | .password="new fictional passphrase 42"' | node vk.js api recover --stdin >/dev/null
checktask
compose down -v
id=$original
export VERITAS_LINK_SESSION="$tmp/session"
compose up -d --wait --wait-timeout 60
checktask
echo "Container persistence, recovery and rollback passed."
