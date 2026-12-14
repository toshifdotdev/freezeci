#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "$RUNNER_ENVIRONMENT" == github-hosted && "$GITHUB_SHA" == "$FREEZECI_APPROVED_SHA" ]]
[[ "$GITHUB_WORKFLOW_REF" == toshifdotdev/freezeci/.github/workflows/m1-9a.yml@refs/heads/main ]]
[[ -z "$(git status --porcelain --untracked-files=no)" ]]
scratch=$(mktemp -d /tmp/fz19.XXXXXXXX)
trap 'if [[ "$scratch" == /tmp/fz19.* && -O "$scratch" && ! -L "$scratch" ]]; then rm -rf -- "$scratch"; fi' EXIT
export XDG_DATA_HOME="$scratch/recipient-keys" XDG_RUNTIME_DIR="$scratch/recipient-runtime"
mkdir -m 700 "$XDG_DATA_HOME" "$XDG_RUNTIME_DIR"
openssl rand -hex 32 | gnome-keyring-daemon --unlock --components=secrets >/dev/null
node tests/integration/m19.ts prepare "$scratch"
mkdir -m 700 "$scratch/sender"
XDG_DATA_HOME="$scratch/sender/keys" XDG_RUNTIME_DIR="$scratch/sender/runtime" dbus-run-session -- bash -eo pipefail -c '
  mkdir -m 700 "$XDG_DATA_HOME" "$XDG_RUNTIME_DIR"
  openssl rand -hex 32 | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  node tests/integration/m19.ts produce "$1"
' bash "$scratch"
test -z "$(docker ps -aq)"
test -z "$(docker volume ls -q)"
test -z "$(docker network ls -q --filter type=custom)"
# The only inputs are encrypted files and a separately prepared, private expected fingerprint/digest list.
for path in "$scratch/sender/vault.exchange/"*.freezeci; do
  [[ -O "$path" && -f "$path" && ! -L "$path" ]]
  cp --no-clobber -- "$path" "$scratch/receiver.exchange/"
done
[[ -O "$scratch/sender" && ! -L "$scratch/sender" ]]
rm -rf -- "$scratch/sender"
test ! -e "$scratch/sender"
sudo bash -euo pipefail -s -- "$USER" "$scratch" "$(command -v node)" "$DBUS_SESSION_BUS_ADDRESS" "$XDG_DATA_HOME" "$XDG_RUNTIME_DIR" <<'INNER'
umask 022
root=$(mktemp -d /var/tmp/fz19.XXXXXXXX)
chmod 711 "$root"
echo '{"features":{"containerd-snapshotter":true}}' > "$root/config.json"
dockerd --host "unix://$root/engine.sock" --config-file "$root/config.json" --data-root "$root/images" --exec-root "$root/runtime" --pidfile "$root/engine.pid" --bridge=none --iptables=false --ip6tables=false --containerd-namespace=fz19 --containerd-plugins-namespace=fz19plugins > "$root/engine.log" 2>&1 &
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
echo 'M19 stage fresh store database base only'
unshare --mount --propagation private -- bash -euo pipefail -s -- "$@" "$root/engine.sock" <<'CHILD'
mount --bind "$7" /var/run/docker.sock
unset DOCKER_HOST
umask 077
sudo -H -u "$1" env DBUS_SESSION_BUS_ADDRESS="$4" XDG_DATA_HOME="$5" XDG_RUNTIME_DIR="$6" RUNNER_ENVIRONMENT=github-hosted "$3" tests/integration/m19.ts receive "$2"
CHILD
test -z "$(docker ps -aq)"
test -z "$(docker volume ls -q)"
test -z "$(docker network ls -q --filter type=custom)"
INNER
