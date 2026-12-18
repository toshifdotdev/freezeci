#!/usr/bin/env bash
# Execute only on the dedicated disposable runner. Do not print raw child output.
set -euo pipefail
umask 077
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$GITHUB_JOB" = check
test "$GITHUB_RUN_ATTEMPT" = 1
test "$GITHUB_REPOSITORY_ID" = 1494777878
test "$GITHUB_ACTOR_ID" = 222249489
test "$GITHUB_EVENT_NAME" = workflow_dispatch
test "$GITHUB_REF" = refs/heads/main
case "$GITHUB_WORKFLOW_REF" in
  'toshifdotdev/freezeci/.github/workflows/m1-8-2.yml@refs/heads/main') workflow=.github/workflows/m1-8-2.yml ;;
  'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main') workflow=.github/workflows/m1-8-3.yml ;;
  *) exit 1 ;;
esac
test "$GITHUB_SHA" = "$FREEZECI_APPROVED_SHA"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(sha256sum "$workflow" | cut -d' ' -f1)" = "$REVIEW_DIGEST"
test "$(sha256sum pnpm-lock.yaml | cut -d' ' -f1)" = "$FREEZECI_APPROVED_LOCK"
test "$FREEZECI_APPROVED_LOCK" = 6bfaf2c01df02575fd302462d53256c323c7a1ce4a95fd2e2fd1fffcc6904ae5
test "$(stat -c %s pnpm-lock.yaml)" = 107574
test "$FREEZECI_UI_LOCK" = a21dffb173dc0cc62b050198a3d13650f0b762a24dbf867b798938baca3ee14d
test "$(sha256sum frontend/pnpm-lock.yaml | cut -d' ' -f1)" = "$FREEZECI_UI_LOCK"
test "$(stat -c %s frontend/pnpm-lock.yaml)" = 111308
[[ "$GITHUB_RUN_ID" =~ ^[0-9]+$ ]]
work="/tmp/freezeci-182-$GITHUB_RUN_ID"
test -d "$work" && test ! -L "$work"
test "$(cat "$work/.owned")" = "$GITHUB_SHA"
test "$(stat -c %u "$work")" = "$(id -u)"
test "$(stat -c %a "$work")" = 700
export HOME="$work/home" RUNNER_TEMP="$work/tmp" TMPDIR="$work/tmp" XDG_DATA_HOME="$work/data" XDG_RUNTIME_DIR="$work/run"
export PLAYWRIGHT_BROWSERS_PATH="$work/browsers" NEXT_TELEMETRY_DISABLED=1
export npm_config_ignore_scripts=true npm_config_offline=true
unset GITHUB_STEP_SUMMARY

test "$(node --version)" = v22.23.2
test "$(pnpm --version)" = 10.34.10
log="$work/log"
check() {
  local label=$1 rc=0 start=$SECONDS
  shift
  printf 'M182 begin %s\n' "$label"
  "$@" >"$log" 2>&1 || rc=$?
  node ci/m182-report.mts "$label" "$rc" 2>"$work/reporter-error" || { rc=1; echo "M182 incomplete $label"; }
  printf 'M182 exit %s %s seconds %s\n' "$label" "$rc" "$((SECONDS-start))"
  return "$rc"
}
check_discovery() {
  check discovery pnpm test tests/m182/{client,contracts,dashboard,discovery,dispatch,foundation,http,interaction,metadata,terminal,welcome,workflow}.test.ts --reporter=json --outputFile="$work/discovery.json"
}
keyring() {
  # Each stage uses a fresh random unlock password. Never point a new
  # daemon at another stage's login keyring or control socket.
  local root
  root=$(mktemp -d "$work/keys-XXXXXX") || return 1
  mkdir -m 700 "$root/home" "$root/data" "$root/run" || return 1
  HOME="$root/home" XDG_DATA_HOME="$root/data" XDG_RUNTIME_DIR="$root/run" \
    dbus-run-session -- bash -euo pipefail -c '
    openssl rand -hex 32 | gnome-keyring-daemon --unlock --components=secrets >/dev/null
    exec "$@"
  ' bash "$@"
}
case "$1" in
  acquire)
    unset npm_config_offline
    for side in . frontend; do
      store="$work/store-core"
      if [[ "$side" = frontend ]]; then store="$work/store-ui"; fi
      flags=(--store-dir="$store" --config.ignore-pnpmfile=true --config.auto-install-peers=false --config.manage-package-manager-versions=false --config.verify-store-integrity=true --config.package-import-method=copy)
      check graph-lock pnpm --dir "$side" install --frozen-lockfile --lockfile-only --ignore-scripts --strict-peer-dependencies "${flags[@]}"
      git diff --exit-code --quiet -- pnpm-lock.yaml frontend/pnpm-lock.yaml
      check installed pnpm --dir "$side" install --frozen-lockfile --ignore-scripts --strict-peer-dependencies "${flags[@]}"
      git diff --exit-code --quiet -- pnpm-lock.yaml frontend/pnpm-lock.yaml
    done
    check advisory node ci/m182-audit.mts
    ;;
  fast)
    routes=$(/usr/sbin/ip route show default)
    test -z "$routes"
    check inventory pnpm m18:intake
    if [[ "$workflow" = .github/workflows/m1-8-3.yml ]]; then
      check baseline node ci/m183-baseline.mts
    fi
    check build pnpm build
    failed=0
    check types pnpm typecheck || failed=1
    check lint pnpm lint || failed=1
    check format pnpm format:check || failed=1
    check graph pnpm m18:graph || failed=1
    check contract pnpm m18:contracts || failed=1
    test "$failed" = 0
    check export pnpm m18:export
    check pack pnpm m182:pack
    if [[ "$workflow" = .github/workflows/m1-8-3.yml && "$FREEZECI_M182_TIER" = fast ]]; then
      check_discovery
    fi
    ;;
  nested)
    test "$workflow" = .github/workflows/m1-8-3.yml
    routes=$(/usr/sbin/ip route show default)
    test -z "$routes"
    check nested node ci/m183-nested.mts
    ;;
  styles)
    test "$workflow" = .github/workflows/m1-8-3.yml
    test "$FREEZECI_M182_TIER" = styles
    routes=$(/usr/sbin/ip route show default)
    test -z "$routes"
    check notices node ci/m183-notices.mts
    check styles node ci/m183-styles.mts
    ;;
  suite)
    routes=$(/usr/sbin/ip route show default)
    test -z "$routes"
    failed=0
    check tests keyring pnpm test --reporter=json --outputFile="$work/suites.json" || failed=1
    check consumer pnpm m182:consumer || failed=1
    test "$failed" = 0
    check companion node ci/m182-companion.mts
    check ports node ci/m182-ports.mts
    check mutation node ci/m182-mutation.mts
    ;;
  browser)
    routes=$(/usr/sbin/ip route show default)
    test -z "$routes"
    if [[ "$FREEZECI_M182_TIER" = journey ]]; then
      # Development only. Run the focused cases and shipped browser flows.
      # No qualification credit for gallery or instrumented coverage.
      test "$workflow" = .github/workflows/m1-8-3.yml
      check_discovery
    else
      [[ "$FREEZECI_M182_TIER" = browser || "$FREEZECI_M182_TIER" = live ]]
    fi
    check compatibility pnpm m18:browser
    check paired pnpm m182:browser
    if [[ "$workflow" = .github/workflows/m1-8-3.yml && "$FREEZECI_M182_TIER" != journey ]]; then
      check gallery node ci/m183-styles.mts --gallery
      # Full suites exercise this same bundle during aggregate coverage.
      if [[ "$FREEZECI_M182_TIER" = browser && ! -e "$work/suites.json" ]]; then
        check controls node ci/m182-coverage.mts --controls
      fi
    fi
    ;;
  live|live-native)
    test "$FREEZECI_M182_TIER" = live
    test "$FREEZECI_M182_LIVE" = true
    test -S /var/run/docker.sock
    if [[ "$1" = live ]]; then
      check live keyring pnpm m182:integration
    else
      test "$workflow" = .github/workflows/m1-8-3.yml
    fi
    # The earlier workflow has only one combined stage.
    if [[ "$1" = live-native || "$workflow" = .github/workflows/m1-8-2.yml ]]; then
      check native keyring node ci/m182-coverage.mts --native
    fi
    ;;
  coverage)
    routes=$(/usr/sbin/ip route show default)
    test -z "$routes"
    check coverage keyring node ci/m182-coverage.mts
    ;;
  *) exit 2 ;;
esac
git diff --quiet HEAD
