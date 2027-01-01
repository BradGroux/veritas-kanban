#!/usr/bin/env bash
# Only ciphertext may enter the public artifact directory.
set -euo pipefail
umask 077
cd "${RUNNER_TEMP:?}"
if [[ $(uname) == Darwin ]]; then
  export PATH="$(brew --prefix openssl@3)/bin:$PATH"
fi
case "$1" in
  prepare)
    printf '%s' "${PUBLIC_CERTIFICATE:?}" | openssl base64 -A -d |
      openssl x509 -inform DER -out recipient.pem
    openssl x509 -in recipient.pem -checkend 21600 -noout
    openssl cms -encrypt -aes-256-gcm -binary -outform DER -in /dev/null -out /dev/null recipient.pem
    mkdir evidence
    ;;
  finish)
    test -f recipient.pem && test -d evidence || exit 1
    tar -czf - -C evidence . |
      openssl cms -encrypt -aes-256-gcm -binary -outform DER -out sealed.tmp recipient.pem
    mv sealed.tmp "${GITHUB_WORKSPACE:?}/evidence.cms"
    ;;
  *) exit 2 ;;
esac
