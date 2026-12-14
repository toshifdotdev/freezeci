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
exec 3>&1
exec >"$work/docker-$1" 2>&1
export HOME="$work/home" TMPDIR="$work/tmp"
file=/etc/docker/daemon.json
backup="/run/freezeci-m182-$GITHUB_RUN_ID"
node=node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5
db=postgres@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73
empty() {
  local containers volumes networks
  containers=$(docker ps -aq) || return 1
  volumes=$(docker volume ls -q) || return 1
  networks=$(docker network ls -q --filter type=custom) || return 1
  test -z "$containers$volumes$networks"
}
images() { docker image ls -aq --no-trunc | LC_ALL=C sort -u; }
if [[ "$1" = prepare ]]; then
  empty
  images >"$work/original"
  sudo -n mkdir -m 700 "$backup"
  printf '%s' "$GITHUB_SHA" | sudo -n tee "$backup/owner" >/dev/null
  if ! docker info --format '{{json .DriverStatus}}' | grep -q io.containerd.snapshotter.v1; then
    sudo -n test ! -L "$file"
    if sudo -n test -f "$file"; then
      sudo -n cp -p "$file" "$backup/before"
      sudo -n cat "$backup/before"
    else
      echo '{}'
    fi | jq '.features["containerd-snapshotter"] = true' | sudo -n tee "$backup/new" >/dev/null
    sudo -n dockerd --validate --config-file="$backup/new"
    sudo -n install -m 0644 "$backup/new" "$file"
    sudo -n systemctl restart docker
  fi
  docker info --format '{{json .DriverStatus}}' | grep -q io.containerd.snapshotter.v1
  images >"$work/before"
  docker version
  docker compose version
  docker buildx version
  for ref in "$node" "$db"; do
    if ! docker image inspect "$ref"; then
      printf '%s\n' "$ref" >>"$work/pulls"
      docker pull --platform linux/amd64 "$ref"
    fi
    test "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$ref")" = linux/amd64
  done
  images >"$work/base"
  echo 'M182 images verified 2' >&3
elif [[ "$1" = verify ]]; then
  test "$(sudo -n cat "$backup/owner")" = "$GITHUB_SHA"
  failed=0
  empty || failed=1
  images >"$work/after"
  if [[ -f "$work/base" ]]; then cmp -s "$work/base" "$work/after" || failed=1; fi
  if [[ -f "$work/pulls" ]]; then
    while read -r ref; do
      [[ "$ref" = "$node" || "$ref" = "$db" ]] || exit 1
      if docker image inspect "$ref"; then docker image rm "$ref" || failed=1; fi
    done <"$work/pulls"
  fi
  if [[ -f "$work/before" ]]; then
    images >"$work/end"
    cmp -s "$work/before" "$work/end" || failed=1
  fi
  if sudo -n test -f "$backup/new"; then
    sudo -n cmp -s "$backup/new" "$file"
    if sudo -n test -f "$backup/before"; then
      sudo -n cp -p "$backup/before" "$file"
      sudo -n cmp -s "$backup/before" "$file"
      sudo -n unlink "$backup/before"
    else
      sudo -n unlink "$file"
    fi
    sudo -n systemctl restart docker
    sudo -n unlink "$backup/new"
  fi
  sudo -n unlink "$backup/owner"
  sudo -n rmdir "$backup"
  sudo -n test ! -e "$backup"
  empty
  images >"$work/restored"
  cmp -s "$work/original" "$work/restored"
  test "$failed" = 0
  echo 'M182 docker containers 0 volumes 0 networks 0 image delta 0' >&3
else
  exit 2
fi
