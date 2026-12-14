#!/usr/bin/env bash
set -euo pipefail
umask 077
# Called through dbus-run-session. Only enrollment can read the private pipe.
[[ $RUNNER_ENVIRONMENT == github-hosted && -z ${M19B_KEY+x} ]]
root=$(mktemp -d /tmp/fz19b.XXXXXXXX </dev/null)
trap 'if [[ "$root" == /tmp/fz19b.???????? && -O "$root" && ! -L "$root" ]]; then rm -rf -- "$root"; test ! -e "$root"; fi' EXIT
export XDG_RUNTIME_DIR="$root/run" XDG_DATA_HOME="$root/keys"
mkdir -m 700 "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" </dev/null
openssl rand -hex 32 </dev/null | gnome-keyring-daemon --unlock --components=secrets >/dev/null
if [[ "$1" == receive ]]; then
  node tests/integration/m19b-enroll.ts
  echo 'M19B enrolled'
fi
node tests/integration/m19b.ts "$1" </dev/null | grep '^M19B '
