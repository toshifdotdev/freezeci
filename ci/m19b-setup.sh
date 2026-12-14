#!/usr/bin/env bash
set -euo pipefail
[[ $GITHUB_SHA == "$FREEZECI_APPROVED_SHA" && $GITHUB_WORKFLOW_SHA == "$GITHUB_SHA" && $GITHUB_RUN_ATTEMPT == 1 ]]
[[ $GITHUB_WORKFLOW_REF == toshifdotdev/freezeci/.github/workflows/m1-9b.yml@refs/heads/main ]]
[[ $RUNNER_ENVIRONMENT == github-hosted && $GITHUB_ACTOR_ID == 222249489 && $GITHUB_TRIGGERING_ACTOR == toshifdotdev ]]
[[ $GITHUB_EVENT_NAME == workflow_dispatch && $GITHUB_REF == refs/heads/main && $GITHUB_REPOSITORY_ID == 1494777878 ]]
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" && -z $(git status --porcelain) ]]
[[ ! -e node_modules && ! -e "$RUNNER_TEMP/fz19b-wire" && ! -e "$RUNNER_TEMP/fz19b-base" ]]
if [[ $GITHUB_JOB != rehearse ]]; then
  [[ $EXPERIMENT =~ ^x[a-f0-9]{24}$ && $PUBLIC_RECIPIENT =~ ^age1[0-9a-z]{58}$ && $RECIPIENT_PIN =~ ^[a-f0-9]{64}$ ]]
  [[ $(printf %s "$PUBLIC_RECIPIENT" | sha256sum | cut -d' ' -f1) == "$RECIPIENT_PIN" ]]
  [[ "$APPROVED_SCOPE" == "$GITHUB_SHA/$EXPERIMENT/$RECIPIENT_PIN/$GITHUB_JOB" ]]
fi
unset GITHUB_STEP_SUMMARY
npm install --prefix "$RUNNER_TEMP/m1-tools" --ignore-scripts --no-fund --no-audit pnpm@10.34.10
export PATH="$RUNNER_TEMP/m1-tools/node_modules/.bin:$PATH"
echo "$RUNNER_TEMP/m1-tools/node_modules/.bin" >> "$GITHUB_PATH"
pnpm install --frozen-lockfile
if [[ $GITHUB_JOB == receive ]]; then pnpm exec tsc -b; else pnpm build; fi
test "$RUNNER_ENVIRONMENT" = github-hosted
test -s /etc/apt/sources.list.d/ubuntu.sources
# The keyring and browser libraries only need the signed Ubuntu archives.
# Also scope the nested apt calls made by Playwright on this disposable VM.
config=$(sudo mktemp /etc/apt/apt.conf.d/99freezeciXXXXXX)
trap 'sudo unlink "$config"' EXIT
printf '%s\n' 'Dir::Etc::sourcelist "/etc/apt/sources.list.d/ubuntu.sources";' 'Dir::Etc::sourceparts "-";' 'Acquire::Retries "3";' | sudo tee "$config" >/dev/null
sudo apt-get -qq update
sudo apt-get install -y --no-install-recommends age libsecret-tools gnome-keyring dbus-x11
/usr/bin/age --version

if [[ $GITHUB_JOB != receive ]]; then
  pnpm exec playwright install-deps chromium
  pnpm exec playwright install chromium --only-shell
fi
test "$RUNNER_ENVIRONMENT" = github-hosted
if ! docker info --format '{{json .DriverStatus}}' | grep -q io.containerd.snapshotter.v1; then
  file=/etc/docker/daemon.json
  if sudo test -f "$file"; then sudo cat "$file"; else echo '{}'; fi |
    jq '.features["containerd-snapshotter"] = true' > "$RUNNER_TEMP/daemon.json"
  sudo dockerd --validate --config-file="$RUNNER_TEMP/daemon.json"
  sudo install -m 0644 "$RUNNER_TEMP/daemon.json" "$file"
  sudo systemctl restart docker
fi
docker info --format '{{json .DriverStatus}}' | grep io.containerd.snapshotter.v1
docker version --format '{{.Server.Os}}/{{.Server.Arch}} {{.Server.Version}}'
docker compose version
docker buildx version
if [[ $GITHUB_JOB != receive ]]; then docker pull --platform linux/amd64 node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5; fi
docker pull --platform linux/amd64 postgres@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73
test -z "$(docker ps -aq)"
test -z "$(docker volume ls -q)"
test -z "$(docker network ls -q --filter type=custom)"
docker image ls -aq --no-trunc > "$RUNNER_TEMP/fz19b-base"
if [[ $GITHUB_JOB == receive ]]; then
  test -z "$(find /tmp -maxdepth 1 -name 'fz19b.*' -print -quit)"
  mkdir -m 700 "$RUNNER_TEMP/fz19b-wire"
fi
git diff --exit-code
echo 'M19B verified clean workspace no shared cache volumes containers or networks'
