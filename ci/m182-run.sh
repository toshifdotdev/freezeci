#!/usr/bin/env bash
# A fresh private process group per stage. Never forward tokens, Actions
# service handles, shell startup hooks or the caller's registry settings.
set -euo pipefail
umask 077
[[ "$GITHUB_RUN_ID" =~ ^[0-9]+$ && "$RUNNER_ENVIRONMENT" = github-hosted ]]
work="/tmp/freezeci-182-$GITHUB_RUN_ID"
test "$GITHUB_SHA" = "$(cat "$work/.owned")"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(pwd -P)" = "$GITHUB_WORKSPACE"
node=$(realpath "$(command -v node)")
test "$("$node" --version)" = v22.23.2
stage=$1
vars=(PATH="$work/tools:$(dirname "$node"):/usr/bin:/bin" LANG=C.UTF-8 CI=true)
for key in RUNNER_ENVIRONMENT GITHUB_ACTIONS GITHUB_ACTOR GITHUB_ACTOR_ID GITHUB_REPOSITORY GITHUB_REPOSITORY_ID \
  GITHUB_JOB GITHUB_RUN_ID GITHUB_RUN_ATTEMPT GITHUB_SHA GITHUB_EVENT_NAME GITHUB_WORKFLOW_REF GITHUB_WORKSPACE \
  GITHUB_REF FREEZECI_APPROVED_SHA FREEZECI_APPROVED_LOCK REVIEW_DIGEST FREEZECI_M182_TIER; do
  vars+=("$key=${!key:?}")
done
if [[ "${FREEZECI_M183_SPLIT:-false}" = true ]]; then
  test "$GITHUB_WORKFLOW_REF" = 'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main'
  test "$FREEZECI_M182_TIER" = live
  vars+=(FREEZECI_M183_SPLIT=true)
fi
drop=(/usr/bin/setpriv --reuid="$(id -u)" --regid="$(id -g)" --no-new-privs)
case "$stage" in
  acquire) exec /usr/bin/env -i "${vars[@]}" /bin/bash ci/m182.sh acquire ;;
  fast|browser|suite|coverage|styles|split|rollback)
    net=(-p PrivateNetwork=yes)
    drop+=(--clear-groups)
    ;;
  live)
    test "$FREEZECI_M182_TIER" = live
    test "$FREEZECI_M182_LIVE" = true
    # Synthetic services on the host's loopback, plus the local Docker socket.
    net=(-p IPAddressDeny=any -p IPAddressAllow=localhost)
    vars+=(FREEZECI_M182_LIVE=true)
    drop+=(--init-groups)
    ;;
  *) exit 2 ;;
esac
case "$stage" in
  fast) limit=320 ;;
  suite) limit=380 ;;
  browser) limit=260 ;;
  live) limit=680 ;;
  coverage) limit=200 ;;
  styles) limit=1500 ;;
  split) limit=800 ;;
  rollback) limit=215 ;;
esac
unit="freezeci-m182-$GITHUB_RUN_ID-$stage.service"
guard=()
if [[ "$stage" = live ]]; then
  # Verify both cgroup filters are actually attached before admitting the
  # unprivileged job. No probe traffic or external endpoint is necessary.
  guard=(/bin/bash -p -euo pipefail -c '
    tools=(/usr/lib/linux-tools/*/bpftool)
    test -x "${tools[0]}"
    group=$(cut -d: -f3 /proc/self/cgroup)
    test "$group" = "/system.slice/$1"
    report=$("${tools[0]}" cgroup show "/sys/fs/cgroup$group")
    grep -qw ingress <<<"$report" || grep -q inet_ingress <<<"$report"
    grep -qw egress <<<"$report" || grep -q inet_egress <<<"$report"
    echo "M182 live local network enforced"
    shift
    exec "$@"
  ' bash "$unit")
fi
rc=0
sudo -n systemd-run --expand-environment=no --quiet --pipe --wait --collect --unit="$unit" \
  --working-directory="$GITHUB_WORKSPACE" -p KillMode=control-group -p TimeoutStopSec=10s \
  -p RuntimeMaxSec="${limit}s" -p UMask=0077 "${net[@]}" "${guard[@]}" "${drop[@]}" \
  /usr/bin/env -i "${vars[@]}" /bin/bash ci/m182.sh "$stage" 2>"$work/launcher-error" || rc=$?
state=$(systemctl list-units --full --no-legend --no-pager "$unit")
if [[ -n "$state" ]]; then
  sudo -n systemctl stop "$unit"
  exit 1
fi
if [[ "$rc" != 0 ]]; then
  echo "M182 stage $stage failed $rc"
  grep -Eo 'Failed to start transient service|Failed to connect to bus|Operation not permitted|Failed to set unit properties|unrecognized option|Permission denied' "$work/launcher-error" | head -n 2 || true
fi
exit "$rc"
