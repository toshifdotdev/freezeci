#!/usr/bin/env bash
# Entry point for an isolated environment-secret step. No external process before exec.
set +x
set -euo pipefail
umask 077
ulimit -c 0
[[ $GITHUB_JOB == receive || $GITHUB_JOB == rehearse ]]
[[ $M19B_KEY =~ ^AGE-SECRET-KEY-1[A-Z0-9]{58}$ ]]
private=$M19B_KEY
unset M19B_KEY
exec 2>/dev/null
exec dbus-run-session -- bash ci/m19b-session.sh receive < <(builtin printf '%s\n' "$private")
