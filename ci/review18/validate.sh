#!/usr/bin/env bash
set -euo pipefail
umask 077
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$GITHUB_RUN_ATTEMPT" = 1
test "$GITHUB_JOB" = validate
test "$GITHUB_WORKFLOW_REF" = 'toshifdotdev/freezeci/.github/workflows/m1-8-review.yml@refs/heads/main'
[[ "$GITHUB_RUN_ID" =~ ^[0-9]+$ ]]
test "$(node -v)" = v22.23.2
base="$RUNNER_TEMP/preview-$GITHUB_RUN_ID"
verify_parents() {
  cd "$GITHUB_WORKSPACE/candidate"
  test "$(pwd -P)" = "$GITHUB_WORKSPACE/candidate"
  for parent in ci apps apps/local-ui "$RUNNER_TEMP"; do
    test -d "$parent"
    test ! -L "$parent"
  done
}
owned=(ci/review18 apps/local-ui/out apps/local-ui/.next "$base")
verify_absent() {
  for item in "${owned[@]}"; do
    test ! -e "$item"
    test ! -L "$item"
  done
}
config=
cleanup() {
  if [[ -n "$config" ]]; then
    sudo -n unlink "$config"
    test ! -e "$config"
  fi
  verify_parents
  rm -rf -- "${owned[@]}"
  verify_absent
}
verify_parents
verify_absent
mkdir -m 700 "$base"
trap cleanup EXIT
trap 'exit 130' INT TERM
tools="$base/tools"
mkdir "$tools" "$base/home" "$base/tmp"
export TMPDIR="$base/tmp" HOME="$base/home" XDG_CACHE_HOME="$base/home/.cache"
export PLAYWRIGHT_BROWSERS_PATH="$base/browsers"
curl -q --proto '=https' --silent --fail --max-time 90 --max-filesize 4913888 \
  --output "$tools/pnpm.tgz" https://registry.npmjs.org/pnpm/-/pnpm-10.34.10.tgz
test "$(stat -c %s "$tools/pnpm.tgz")" = 4913888
printf '%s  %s\n' d3f54fd81d194586d220d5aeb3989e627aa3cd0ad8a26162bae2a4a6e0a4178d5e99056d8d33f63034b0633da942c7f59f843baba3716a9837a826c9aaa01e4a "$tools/pnpm.tgz" | sha512sum -c --status
tar --no-same-owner --no-same-permissions -xzf "$tools/pnpm.tgz" -C "$tools"
chmod 700 "$tools/package/bin/pnpm.cjs"
ln -s "$tools/package/bin/pnpm.cjs" "$tools/pnpm"
export PATH="$tools:$PATH"
test "$(pnpm --version)" = 10.34.10
test "$(sha256sum pnpm-lock.yaml | cut -d' ' -f1)" = "$FREEZECI_APPROVED_LOCK"

check() {
  local label=$1
  shift
  if ! "$@" >"$base/check" 2>&1; then
    grep -Eo 'TS[0-9]{3,6}|ERR_PNPM_[A-Z_]{1,60}|ci/review18/[a-z]+\.mts([:(][0-9]{1,4})?' "$base/check" | head -n 12 || true
    echo "review failed $label"
    return 1
  fi
  echo "review complete $label"
}
check lock pnpm install --frozen-lockfile --strict-peer-dependencies --ignore-scripts --lockfile-only
git diff --quiet -- pnpm-lock.yaml
check install pnpm install --frozen-lockfile --strict-peer-dependencies --ignore-scripts
check intake pnpm m18:intake
grep -Ex 'M18 (dependency inventory [0-9a-f]{64}|installed [0-9]+ licensed [0-9]+ notices [0-9]+)' "$base/check"
config=$(sudo -n mktemp /etc/apt/apt.conf.d/99freezeciXXXXXX)
printf '%s\n' 'Dir::Etc::sourcelist "/etc/apt/sources.list.d/ubuntu.sources";' 'Dir::Etc::sourceparts "-";' 'Acquire::Retries "3";' | sudo -n tee "$config" >/dev/null
check packages sudo -n apt-get -qq update
check age sudo -n apt-get install -y --no-install-recommends age
check prerequisites pnpm exec playwright install-deps chromium
sudo -n unlink "$config"
test ! -e "$config"
config=
check chromium pnpm exec playwright install chromium --only-shell
check build pnpm build
mkdir ci/review18
for file in checks.mts packet.mts scenes.mts validate.mts viewer.mts tsconfig.json; do
  src="$GITHUB_WORKSPACE/tooling/ci/review18/$file"
  test -f "$src"
  test ! -L "$src"
  cp -- "$src" ci/review18/
  cmp -s "$src" "ci/review18/$file"
done
check types pnpm exec tsc -p ci/review18/tsconfig.json
check lint pnpm exec eslint ci/review18/*.mts --max-warnings=0
check format pnpm exec prettier --check ci/review18

# Give the unprivileged child only loopback, a disposable HOME and explicitly
# selected public metadata. The producer cannot publish or request a recipient.
status=0
sudo -n /usr/bin/unshare --net -- /bin/bash -euc '
  /usr/sbin/ip link set lo up
  test -z "$(/usr/sbin/ip route show default)"
  exec /usr/bin/setpriv --reuid="$1" --regid="$2" --clear-groups --no-new-privs \
    /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$3/home" TMPDIR="$3/tmp" \
    RUNNER_ENVIRONMENT=github-hosted GITHUB_SHA="$4" GITHUB_JOB=validate GITHUB_RUN_ID="$5" \
    PLAYWRIGHT_BROWSERS_PATH="$3/browsers" "$6" ci/review18/validate.mts
' bash "$(id -u)" "$(id -g)" "$base" "$GITHUB_SHA" "$GITHUB_RUN_ID" "$(command -v node)" >"$base/result" 2>&1 || status=$?
grep -Ex 'review (issue (popup|socket|request|worker|page|transport|policy|mime|unbound|resource|console|duplicate|response|bytes|unreadable)|phase (export|scenes|packet)|viewport (1440|768|390|320)|scenario (delay|fail-once)|frames [0-9]+ routes [0-9]+|sidecars [0-9]+|bytes [0-9]+ sealed [0-9]+|validation complete)' "$base/result" || true
if test "$status" != 0; then
  grep -Eo 'ci/review18/[a-z]+\.mts:[0-9]{1,4}|Error: png (header|bounds|crc|ihdr|size|format|stream|filter|chunk|eof)|TimeoutError|ERR_[A-Z_]{1,40}' "$base/result" | head -n 8 || true
  exit 1
fi
test "$(grep -Fxc 'review validation complete' "$base/result")" -eq 1
test "$(grep -Ec '^review frames 60 routes [1-9][0-9]*$' "$base/result")" -eq 1
