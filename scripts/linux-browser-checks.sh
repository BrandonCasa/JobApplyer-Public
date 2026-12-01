#!/usr/bin/env bash
set -euo pipefail
export JOBAPPLYER_TEST_CHROME="$PWD/.tools/browser/chrome-linux64/chrome"
export JOBAPPLYER_TECTONIC="$PWD/.tools/tectonic"
export XDG_CURRENT_DESKTOP=GNOME
export XDG_RUNTIME_DIR="$(mktemp -d)"
trap 'rm -rf "$XDG_RUNTIME_DIR"' EXIT
chmod 700 "$XDG_RUNTIME_DIR"
dbus-run-session -- bash -euo pipefail -c '
  printf "%s" "disposable-test-keyring" | gnome-keyring-daemon --unlock --components=secrets
  printf "%s" "fixture-secret" | secret-tool store --label=JobApplyer-preflight application jobapplyer-preflight
  test "$(secret-tool lookup application jobapplyer-preflight)" = "fixture-secret"
  secret-tool clear application jobapplyer-preflight
  xvfb-run -a node scripts/verify.mjs browser
'
