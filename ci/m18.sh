#!/usr/bin/env bash
# Disposable hosted runner only. Never stream command output into public logs.
set -euo pipefail
umask 077
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "${GITHUB_RUN_ATTEMPT:-}" = 1
test "${GITHUB_JOB:-}" = check
test "${GITHUB_WORKFLOW_REF:-}" = 'toshifdotdev/freezeci/.github/workflows/m1-8.yml@refs/heads/main'
test "$GITHUB_SHA" = "$FREEZECI_APPROVED_SHA"
test "$(git rev-parse HEAD)" = "$FREEZECI_APPROVED_SHA"
work=$(mktemp -d "$RUNNER_TEMP/m18.XXXXXXXX")
trap 'rm -rf -- "$work"; test ! -e "$work"' EXIT
export XDG_DATA_HOME="$work/data" XDG_RUNTIME_DIR="$work/run"
mkdir -m 700 "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME"
check() {
  local label=$1
  shift
  if ! "$@" >"$work/output" 2>&1; then
    # Emit only known labels, tracked source coordinates and numeric codes.
    # Never forward arbitrary command output, assertion messages or test input.
    node --input-type=module - "$work/output" <<'NODE' || true
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const files = new Set(execFileSync('git',['ls-files'],{encoding:'utf8'}).split('\n'));
const lines = readFileSync(process.argv[2],'utf8').slice(-512000).split('\n');
const notes = new Set();
let current;
for (const line of lines) {
  if (/^M18 phase (consumer-(install|types|runtime)|intake-(closure|direct|runtimes)|browser-(navigation|shell|palette|dialog|recovery|axe)|live-(capture|restore|study|cleanup))$/.test(line)) notes.add(line);
  if (/^M18 axe (?:color-contrast|aria-[a-z-]{1,40}|label|link-name|button-name|target-size|nested-interactive|bypass|tabindex|role-img-alt)$/.test(line)) notes.add(line);
  if (/^M18 (?:status \d{3} (?:document|stylesheet|script|image|font|xhr|fetch|other)|issue (?:socket attempted|service worker|unexpected page|worker|script error|browser error|asset aborted|forbidden request|upgrade|asset failed)|request (?:foreign|query|rsc|icon|unknown)|policy (?:style|script|connect|img|font|worker)-src(?:-attr|-elem)? (?:inline|eval|other)|view \d{3,4}|initial \d{1,4} \d{1,9}|resources \d{1,9} \d{1,9} \d{1,9})$/.test(line)) notes.add(line);
  if (line.startsWith(process.cwd()+'/')) current = line.slice(process.cwd().length+1);
  const rule = line.match(/^\s+(\d{1,6}):\d+\s+(?:error|warning)\s+.+?\s+([a-z@/-]{2,70})\s*$/);
  if (rule && files.has(current)) notes.add('lint '+current+' '+rule[1]+' '+rule[2]);
  const ts = line.match(/^([a-zA-Z0-9._/-]+)\((\d{1,6}),\d+\): error (TS\d{3,6})/);
  if (ts && files.has(ts[1])) notes.add(ts[3]+' '+ts[1]+' '+ts[2]);
  const fmt = line.match(/^\[warn\] ([a-zA-Z0-9._/-]+)$/);
  if (fmt && files.has(fmt[1])) notes.add('format '+fmt[1]);
  for (const match of line.matchAll(/(?:^|\/)((?:scripts|tests|apps|packages)\/[a-zA-Z0-9._/-]+\.tsx?):(\d{1,6}):\d+/g)) {
    if (files.has(match[1])) notes.add('frame '+match[1]+' '+match[2]);
  }
  if (/\bTS\d{3,6}\b/.test(line)) notes.add(line.match(/\bTS\d{3,6}\b/)[0]);
}
for(const value of [...notes].slice(-25)) if(/^[a-zA-Z0-9 ./_@-]{1,180}$/.test(value)) console.log('M18 diagnostic '+value);
NODE
    if [[ "$label" == tests && -f "$work/suites.json" ]]; then
      jq -r '.testResults[] | select(.status == "failed") | .name | split("/tests/") | last' "$work/suites.json" 2>/dev/null |
        grep -E '^[a-zA-Z0-9_./-]{1,100}\.test\.ts$' | head -n 10 | while read -r file; do
          git ls-files --error-unmatch -- "tests/$file" >/dev/null 2>&1 && echo "M18 diagnostic suite tests/$file"
        done || true
    fi
    printf 'M18 failed %s\n' "$label"
    return 1
  fi
  printf 'M18 complete %s\n' "$label"
}
with_keyring() {
  dbus-run-session -- bash -euo pipefail -c '
    openssl rand -hex 32 | gnome-keyring-daemon --unlock --components=secrets >/dev/null
    exec pnpm "$@"
  ' bash "$@"
}
offline() {
  # Only the namespace setup is privileged. No repository program runs as root.
  sudo -n /usr/bin/unshare --net -- /bin/bash -euc '
    /usr/sbin/ip link set lo up
    routes=$(/usr/sbin/ip route show default)
    test -z "$routes"
    exec /usr/bin/setpriv --reuid="$1" --regid="$2" --clear-groups --no-new-privs \
      /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$3" \
      RUNNER_ENVIRONMENT=github-hosted GITHUB_SHA="$4" "$5" "$6"
  ' bash "$(id -u)" "$(id -g)" "$HOME" "$GITHUB_SHA" "$(command -v node)" "$1"
}
case "${1:-}" in
  fast)
    check build pnpm build
    # Report independent static failures together. Every stage remains mandatory.
    failed=0
    check types pnpm typecheck || failed=1
    check lint pnpm lint || failed=1
    check formatting pnpm format:check || failed=1
    check graph pnpm m18:graph || failed=1
    check contracts pnpm m18:contracts || failed=1
    exit "$failed"
    ;;
  suite)
    failed=0
    if check tests with_keyring test --reporter=json --outputFile="$work/suites.json"; then
    # Count each mandatory file independently. Never publish raw assertion data.
    jq -e '
      .success == true and (.numTotalTests == .numPassedTests) and
      ([.testResults[] | select(.name | contains("/tests/m18/")) |
        {file:(.name | split("/") | last), count:(.assertionResults | length),
         ok:(.assertionResults | all(.status == "passed"))}] | sort_by(.file)) ==
      [{"file":"assets.test.ts","count":3,"ok":true},
       {"file":"contracts.test.ts","count":3,"ok":true},
       {"file":"history.test.ts","count":4,"ok":true},
       {"file":"workflow.test.ts","count":2,"ok":true}]
    ' "$work/suites.json" >/dev/null 2>&1
    jq -r '"M18 tests passed " + (.numPassedTests | tostring) + " suites " + (.numPassedTestSuites | tostring)' "$work/suites.json" | grep -Ex 'M18 tests passed [0-9]+ suites [0-9]+'
    else
      failed=1
    fi
    check consumer pnpm m18:pack || failed=1
    exit "$failed"
    ;;
  browser)
    check export offline scripts/m18/export.ts
    check browser offline tests/browser/m18.ts
    grep -Ex 'M18 browser [0-9]+ [0-9]+ gzip [0-9]+ raw [0-9]+ transfer [0-9]+ css [0-9]+ fonts [0-9]+ lazy [0-9]+' "$work/output" >"$work/counts"
    test "$(wc -l <"$work/counts")" -eq 4
    for view in '1440 900' '768 1024' '390 844' '320 844'; do
      test "$(grep -Fc "M18 browser $view gzip " "$work/counts")" -eq 1
    done
    cat "$work/counts"
    ;;
  live)
    test "${FREEZECI_M18_LIVE:-}" = true
    if ! check live with_keyring m18:integration; then
      # Map only the copied consumer and a bounded line number. Do not print its path.
      if git ls-files --error-unmatch -- tests/integration/m18.ts >/dev/null 2>&1; then
        sed -nE 's|^.*/freezeci-consumer-[a-zA-Z0-9]{6}/live\.ts:([0-9]{1,6}):[0-9]+.*$|M18 diagnostic frame tests/integration/m18.ts \1|p' "$work/output" | head -n 4 || true
      fi
      exit 1
    fi
    for profile in checkout reservation; do
      test "$(grep -Fxc "M18 verified $profile" "$work/output")" -eq 1
      printf 'M18 verified %s\n' "$profile"
    done
    ;;
  *) exit 2 ;;
esac
