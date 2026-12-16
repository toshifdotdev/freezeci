#!/usr/bin/env bash
# Only a verified, originally empty hosted checkout is eligible.
set -euo pipefail
test "$RUNNER_ENVIRONMENT" = github-hosted
case "$GITHUB_WORKFLOW_REF" in
  'toshifdotdev/freezeci/.github/workflows/m1-8-2.yml@refs/heads/main') workflow=.github/workflows/m1-8-2.yml ;;
  'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main') workflow=.github/workflows/m1-8-3.yml ;;
  *) exit 1 ;;
esac
test "$GITHUB_SHA" = "$FREEZECI_APPROVED_SHA"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(pwd -P)" = "$GITHUB_WORKSPACE"
[[ "$GITHUB_RUN_ID" =~ ^[0-9]+$ ]]
work="/tmp/freezeci-182-$GITHUB_RUN_ID"
if [[ -d "$work" && ! -L "$work" ]]; then
  test "$(cat "$work/.owned")" = "$GITHUB_SHA"
  test "$(stat -c %u "$work")" = "$(id -u)"
  test "$(stat -c %a "$work")" = 700
  rm -rf --one-file-system -- "$work"
  # Never traverse a link or an unowned checkout path. Leave unexpected paths alone.
  for root in . apps/cli frontend frontend/apps/local-ui frontend/packages/contracts frontend/packages/ui apps/local-api tools/schema examples/checkout examples/reservation \
    packages/{config,contracts,core,engine,local,runtime,sdk,storage-local,trust}; do
    test "$(realpath -e "$root")" = "$(realpath -s "$root")"
    for leaf in node_modules dist tsconfig.tsbuildinfo; do
      path="$root/$leaf"
      [[ -e "$path" && ! -L "$path" ]] || continue
      tracked=$(git ls-files -- "$path")
      test -z "$tracked"
      git check-ignore -q -- "$path"
      rm -rf --one-file-system -- "$path"
    done
  done
  for path in .m18 frontend/apps/local-ui/{.next,out,next-env.d.ts} apps/local-api/{assets.json,host.mjs,NOTICES.txt}; do
    [[ -e "$path" && ! -L "$path" ]] || continue
    tracked=$(git ls-files -- "$path")
    test -z "$tracked"
    git check-ignore -q -- "$path"
    rm -rf --one-file-system -- "$path"
  done
fi
test ! -e "$work"
test ! -L "$work"
git diff --quiet HEAD
status=$(git status --porcelain=v1 --ignored)
test -z "$status"
echo 'M182 residue absent checkout clean'
