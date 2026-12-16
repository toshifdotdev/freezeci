#!/usr/bin/env bash
# No checkout writes or project installation. Only the reviewed configuration
# and frozen resolution records enter each ephemeral workspace.
set -euo pipefail
umask 077
test "$GITHUB_WORKFLOW_REF" = 'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main'
test "$GITHUB_SHA" = "$FREEZECI_APPROVED_SHA"
test "$GITHUB_SHA" = "$(git rev-parse HEAD)"
test "$RUNNER_ENVIRONMENT" = github-hosted
case "$FREEZECI_M182_TIER" in locks|project|split|cohort) ;; *) exit 1 ;; esac
test "$GITHUB_RUN_ATTEMPT" = 1
[[ "$GITHUB_RUN_ID" =~ ^[0-9]+$ ]]
work="/tmp/freezeci-182-$GITHUB_RUN_ID"
test "$(realpath -e "$work")" = "$work"
test "$(cat "$work/.owned")" = "$GITHUB_SHA"
test "$(stat -c %u "$work")" = "$(id -u)"
test "$(stat -c %a "$work")" = 700
node_bin=$(realpath "$(command -v node)")
test "$("$node_bin" --version)" = v22.23.2
base="$(dirname "$node_bin"):/usr/bin:/bin"
cd "$work"
mkdir parser
curl -q --proto '=https' --silent --fail --max-time 45 --max-filesize 1048576 \
  --output yaml.tgz https://registry.npmjs.org/yaml/-/yaml-2.9.1.tgz
test "$(openssl dgst -sha512 -binary yaml.tgz | openssl base64 -A)" = '3NxN8+78OdzbT7C/WjGsyfPAtJaN3FNDsWxv7Y7mcDsT/oOmgW8BpyQQFFBnvZE3j9Y2Sdz1ULFLezL7Eb2yFw=='
tar -xzf yaml.tgz --strip-components=1 --no-same-owner --no-same-permissions -C parser
/usr/bin/env -i PATH="$base" HOME="$work/home" TMPDIR="$work/tmp" \
  "$node_bin" "$GITHUB_WORKSPACE/ci/m183-relay.mts" >relay.log 2>&1 &
relay=$!
stop_relay() {
  kill "$relay" 2>/dev/null || true
  wait "$relay" 2>/dev/null || true
  ! kill -0 "$relay" 2>/dev/null
}
trap stop_relay EXIT
for i in {1..50}; do
  if test -S registry.sock; then break; fi
  sleep 0.1
done
test -S registry.sock
rc=0
sudo -n /usr/bin/unshare --net --pid --fork --mount-proc --kill-child -- /bin/bash -euc '
  /usr/sbin/ip link set lo up
  routes=$(/usr/sbin/ip route show default)
  test -z "$routes"
  exec /usr/bin/setpriv --reuid="$1" --regid="$2" --clear-groups --no-new-privs \
    /usr/bin/env -i PATH="$3" HOME="$4/home" TMPDIR="$4/tmp" LANG=C.UTF-8 \
    "$5" "$6/ci/m183-locks.mts" "$7"
' bash "$(id -u)" "$(id -g)" "$base" "$work" "$node_bin" "$GITHUB_WORKSPACE" "$FREEZECI_M182_TIER" 2>private || rc=$?
stop_relay
trap - EXIT
echo 'M183 locks relay stopped'
if [[ "$rc" = 0 && "$FREEZECI_M182_TIER" = cohort ]]; then
  /usr/bin/env -i PATH="$base" HOME="$work/home" TMPDIR="$work/tmp" \
    "$node_bin" "$GITHUB_WORKSPACE/ci/m183-cohort.mts" 2>private-intake
fi
exit "$rc"
