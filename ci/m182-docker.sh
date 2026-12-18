#!/usr/bin/env bash
set -euo pipefail
umask 077
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$GITHUB_JOB" = check
test "$GITHUB_RUN_ATTEMPT" = 1
test "$FREEZECI_M182_TIER" = live
test "$GITHUB_SHA" = "$(git rev-parse HEAD)"
[[ "$GITHUB_RUN_ID" =~ ^[0-9]+$ ]]
work="/tmp/freezeci-182-$GITHUB_RUN_ID"
test "$(cat "$work/.owned")" = "$GITHUB_SHA"
test "$(stat -c %u "$work")" = "$(id -u)"
test -d "$work" && test ! -L "$work"
test "$1" = prepare || test "$1" = between || test "$1" = verify
exec 3>&1
exec >"$work/docker-$1" 2>&1
export HOME="$work/home" TMPDIR="$work/tmp"
file=/etc/docker/daemon.json
backup="/run/freezeci-m182-$GITHUB_RUN_ID"
node=node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5
db=postgres@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73
# Only fixed phase names, bounded counts and dispositions reach the job log.
phase=baseline
trap 'printf "M182 docker halted %s\n" "$phase" >&3' ERR
resources() {
  local containers volumes networks c v n
  containers=$(docker ps -aq) || return 1
  volumes=$(docker volume ls -q) || return 1
  networks=$(docker network ls -q --filter type=custom) || return 1
  c=$(grep -c . <<<"$containers" || true)
  v=$(grep -c . <<<"$volumes" || true)
  n=$(grep -c . <<<"$networks" || true)
  printf 'M182 docker %s containers %d volumes %d networks %d\n' "$phase" "$c" "$v" "$n" >&3
  test -z "$containers$volumes$networks"
}
inventory() {
  docker image ls -aq --no-trunc | LC_ALL=C sort -u >"$work/$1.ids" || return 1
  docker image ls -a --digests --no-trunc --format '{{.ID}} {{.Repository}} {{.Tag}} {{.Digest}}' |
    LC_ALL=C sort -u >"$work/$1.names" || return 1
}
compare() {
  local code=0 ids=0 names=0
  inventory "$2" || return 1
  cmp -s "$work/$1.ids" "$work/$2.ids" || ids=1
  cmp -s "$work/$1.names" "$work/$2.names" || names=1
  printf 'M182 docker %s id-drift %d reference-drift %d\n' "$phase" "$ids" "$names" >&3
  if (( ids || names )); then code=1; fi
  return "$code"
}
check() {
  phase=$1
  shift
  if "$@"; then
    printf 'M182 docker %s passed\n' "$phase" >&3
  else
    failed=1
    printf 'M182 docker %s failed\n' "$phase" >&3
  fi
}
# The pre-acquisition image inventory is a separate baseline from the one
# after pulling the two approved references. Never remove a preexisting ID.
new_id() {
  local id=$1
  [[ "$id" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  if grep -Fxq "$id" "$work/before.ids"; then return 1; else test "$?" -eq 1 || return 1; fi
  if grep -Fxq "$id" "$work/before.inspected"; then return 1; else test "$?" -eq 1 || return 1; fi
}
release() {
  local ref=$1 slot=$2 id current
  [[ -f "$work/$slot.state" && ! -L "$work/$slot.state" ]] || return 1
  read -r id <"$work/$slot.state" || return 1
  new_id "$id" || return 1
  current=$(docker image inspect --format '{{.Id}}' "$ref") || return 1
  test "$current" = "$id" || return 1
  # Remove just the exact acquired name. If the engine retains its now
  # unreferenced image, the additional ownership checks apply to that ID.
  docker image rm --no-prune "$ref" || return 1
  inventory "$slot-released" || return 1
  if grep -Fxq "$id" "$work/$slot-released.ids"; then
    new_id "$id" || return 1
    grep -Fxq "$id" "$work/$slot-acquired.ids" || return 1
    docker image inspect "$id" | jq -e --arg id "$id" \
      'length == 1 and .[0].Id == $id and (.[0].RepoTags | length) == 0 and (.[0].RepoDigests | length) == 0' || return 1
    docker image rm --no-prune "$id" || return 1
  else
    test "$?" -eq 1 || return 1
  fi
}
restore() {
  sudo -n test ! -L "$file" || return 1
  if sudo -n test -f "$backup/new"; then
    sudo -n cmp -s "$backup/new" "$file" || return 1
    if sudo -n test -f "$backup/before"; then
      sudo -n cp -p "$backup/before" "$file" || return 1
      sudo -n cmp -s "$backup/before" "$file" || return 1
    else
      sudo -n test -f "$backup/absent" || return 1
      sudo -n unlink "$file" || return 1
      sudo -n test ! -e "$file" || return 1
    fi
    sudo -n systemctl restart docker || return 1
  fi
  if sudo -n test -f "$backup/before"; then
    sudo -n cmp -s "$backup/before" "$file" || return 1
  else
    sudo -n test -f "$backup/absent" && sudo -n test ! -e "$file" || return 1
  fi
}
discard() {
  local item
  for item in before absent new inventory owner; do
    if sudo -n test -f "$backup/$item"; then sudo -n unlink "$backup/$item" || return 1; fi
  done
  sudo -n rmdir "$backup" && sudo -n test ! -e "$backup"
}
if [[ "$1" = prepare ]]; then
  resources
  inventory original
  sudo -n mkdir -m 700 "$backup"
  printf '%s' "$GITHUB_SHA" | sudo -n tee "$backup/owner" >/dev/null
  phase=daemon
  sudo -n test ! -L "$file"
  if sudo -n test -f "$file"; then
    sudo -n cp -p "$file" "$backup/before"
  else
    sudo -n test ! -e "$file"
    sudo -n touch "$backup/absent"
  fi
  driver=$(docker info --format '{{json .DriverStatus}}')
  if [[ "$driver" != *io.containerd.snapshotter.v1* ]]; then
    if sudo -n test -f "$backup/before"; then
      sudo -n cat "$backup/before"
    else
      echo '{}'
    fi | jq '.features["containerd-snapshotter"] = true' | sudo -n tee "$backup/new" >/dev/null
    sudo -n dockerd --validate --config-file="$backup/new"
    sudo -n install -m 0644 "$backup/new" "$file"
    sudo -n systemctl restart docker
  fi
  docker info --format '{{json .DriverStatus}}' | grep -q io.containerd.snapshotter.v1
  inventory before
  : >"$work/before.inspected"
  while read -r prior; do
    [[ "$prior" =~ ^sha256:[0-9a-f]{64}$ ]]
    previous=$(docker image inspect --format '{{.Id}}' "$prior")
    [[ "$previous" =~ ^sha256:[0-9a-f]{64}$ ]]
    printf '%s\n' "$previous" >>"$work/before.inspected"
  done <"$work/before.ids"
  docker version
  docker compose version
  docker buildx version
  for slot in node db; do
    phase="acquire-$slot"
    ref=$node
    if [[ "$slot" = db ]]; then ref=$db; fi
    if docker image inspect "$ref"; then
      echo present >"$work/$slot.kept"
    else
      # An unsuccessful inspect alone is not proof of absence.
      docker image ls --digests --no-trunc --format '{{.Digest}}' -a >"$work/$slot-prior"
      if grep -Fxq "${ref#*@}" "$work/$slot-prior"; then exit 1; else test "$?" -eq 1 || exit 1; fi
      docker pull --platform linux/amd64 "$ref"
      docker image inspect --format '{{.Id}}' "$ref" >"$work/$slot.state"
      new_id "$(cat "$work/$slot.state")"
    fi
    test "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$ref")" = linux/amd64
    inventory "$slot-acquired"
  done
  inventory base
  # Bind the acquisition manifest before any workload receives Docker access.
  for slot in node db; do
    if [[ -f "$work/$slot.kept" ]]; then echo kept >"$work/$slot.state"
    else test -s "$work/$slot.state"; fi
  done
  sha256sum "$work"/{original,before,base,node-acquired,db-acquired}.{ids,names} \
    "$work/before.inspected" "$work"/{node,db}.state | sudo -n tee "$backup/inventory" >/dev/null
  echo 'M182 images verified 2' >&3
elif [[ "$1" = between ]]; then
  phase=between
  test "$(sudo -n cat "$backup/owner")" = "$GITHUB_SHA"
  sudo -n cat "$backup/inventory" | sha256sum -c --status
  resources
  compare base between
  echo 'M182 docker between passed' >&3
else
  phase=ownership
  test "$(sudo -n cat "$backup/owner")" = "$GITHUB_SHA"
  failed=0
  check after-live resources
  if sudo -n cat "$backup/inventory" | sha256sum -c --status; then
    echo 'M182 docker manifest passed' >&3
    check live-images compare base after
    for slot in node db; do
      ref=$node
      if [[ "$slot" = db ]]; then ref=$db; fi
      if [[ "$(cat "$work/$slot.state")" = kept ]]; then
        check "keep-$slot" docker image inspect "$ref"
      else
        check "release-$slot" release "$ref" "$slot"
      fi
    done
    check pre-pull compare before end
  else
    failed=1
    echo 'M182 docker manifest failed' >&3
  fi
  phase=daemon-restore
  if restore; then
    echo 'M182 docker daemon-restore passed' >&3
    check backup-removed discard
  else
    failed=1
    echo 'M182 docker daemon-restore failed' >&3
  fi
  check service-health docker info
  check final-resources resources
  check original-images compare original restored
  phase=summary
  test "$failed" = 0
  echo 'M182 docker containers 0 volumes 0 networks 0 image delta 0' >&3
fi
