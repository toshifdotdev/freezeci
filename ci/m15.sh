#!/usr/bin/env bash
# This script is only for the approved ephemeral Actions VM.
set -euo pipefail
[[ "$RUNNER_ENVIRONMENT" == github-hosted && "$GITHUB_SHA" == "$FREEZECI_APPROVED_SHA" ]]
[[ "$GITHUB_WORKFLOW_REF" == toshifdotdev/freezeci/.github/workflows/m1-[567].yml@refs/heads/main || "$GITHUB_WORKFLOW_REF" == toshifdotdev/freezeci/.github/workflows/m1-9a.yml@refs/heads/main ]]
[[ -z "$(git status --porcelain --untracked-files=no)" ]]
openssl rand -hex 32 | gnome-keyring-daemon --unlock --components=secrets >/dev/null
scratch=$(mktemp -d)
finish() {
  git restore --source="$FREEZECI_APPROVED_SHA" --worktree -- examples/checkout/src/live.ts examples/reservation/src/live.ts
  if [[ "$scratch" == /tmp/tmp.* && -O "$scratch" && ! -L "$scratch" ]]; then rm -rf -- "$scratch"; fi
}
trap finish EXIT
node tests/integration/m15.ts produce "$scratch"
# Remove both tracked application entry points and any compiled variants only here.
for project in checkout reservation; do
  unlink "examples/$project/src/live.ts"
  find "examples/$project/dist" -maxdepth 1 -type f -name 'live.*' -delete
done
sudo bash -euo pipefail -s -- "$USER" "$scratch" "$(command -v node)" "$DBUS_SESSION_BUS_ADDRESS" "$XDG_DATA_HOME" "$XDG_RUNTIME_DIR" <<'INNER'
umask 022
root=$(mktemp -d /var/tmp/fz15.XXXXXXXX)
chmod 711 "$root"
echo '{"features":{"containerd-snapshotter":true}}' > "$root/config.json"
dockerd --host "unix://$root/engine.sock" --config-file "$root/config.json" --data-root "$root/images" --exec-root "$root/runtime" --pidfile "$root/engine.pid" --bridge=none --iptables=false --ip6tables=false --containerd-namespace=fz15 --containerd-plugins-namespace=fz15plugins > "$root/engine.log" 2>&1 &
engine=$!
trap 'kill -TERM "$engine" 2>/dev/null || true; wait "$engine" || true' EXIT
for attempt in {1..40}; do
  if docker --host "unix://$root/engine.sock" info &>/dev/null; then break; fi
  sleep 1
done
export DOCKER_HOST="unix://$root/engine.sock"
test "$(docker info --format '{{.DockerRootDir}}')" = "$root/images"
test -z "$(docker image ls -aq)"
test -z "$(docker ps -aq)"
test -z "$(docker volume ls -q)"
docker pull --platform linux/amd64 postgres@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73 >/dev/null
docker run --rm --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,nodev,size=1m --network none --user postgres --read-only --cap-drop ALL --security-opt=no-new-privileges:true --entrypoint /bin/sh postgres@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73 -ec 'test -x /bin/sh; command -v pg_restore;command -v tail'
test -z "$(docker volume ls -q)"
echo 'M15 fresh isolated Docker store, database base only'
unshare --mount --propagation private -- bash -euo pipefail -s -- "$@" "$root/engine.sock" <<'CHILD'
mount --bind "$7" /var/run/docker.sock
unset DOCKER_HOST
umask 077
sudo -H -u "$1" env DBUS_SESSION_BUS_ADDRESS="$4" XDG_DATA_HOME="$5" XDG_RUNTIME_DIR="$6" "$3" tests/integration/m15.ts restore "$2"
CHILD
INNER
