#!/usr/bin/env bash
# Checks that a packaged Ponder.app is signed, built for the right Macs, and
# starts: the backend opens its database and a page loads in the webview. It
# runs with a temporary home folder, so real data and logs aren't touched.
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: $0 <path/to/Ponder.app>" >&2
  exit 2
fi
bundle=$1
binary="$bundle/Contents/MacOS/Ponder"
plist="$bundle/Contents/Info.plist"

fail() {
  echo "smoke-test-app: $*" >&2
  exit 1
}

codesign --verify --deep --strict "$bundle" || fail "the signature is not valid"

# macOS pins an ad-hoc signature when launch at login is turned on, so the login
# item would break at the next update. Only Developer ID builds may offer it.
agent="$bundle/Contents/Library/LaunchAgents/dev.ixianlabs.ponder.login.plist"
if codesign -dv "$bundle" 2>&1 | grep -q "^Signature=adhoc"; then
  [[ ! -e "$agent" ]] || fail "an ad-hoc signed build must not include the login agent"
else
  [[ -e "$agent" ]] || fail "the signed build is missing the login agent"
fi

archs=$(lipo -archs "$binary")
[[ "$archs" == "arm64" ]] || fail "built for '$archs', expected arm64"

# A binary that needs a newer macOS than the plist promises crashes at launch.
plist_min=$(plutil -extract LSMinimumSystemVersion raw -o - "$plist")
binary_min=$(vtool -show-build "$binary" | awk '$1 == "minos" { print $2 }')
[[ "$(cut -d. -f1,2 <<<"$plist_min")" == "$(cut -d. -f1,2 <<<"$binary_min")" ]] ||
  fail "the binary needs macOS $binary_min but Info.plist says $plist_min"

# A second copy hands over to the first and exits.
if pgrep -xq Ponder; then
  fail "Ponder is already running; quit it first"
fi

home=$(mktemp -d)
log="$home/Library/Logs/Ponder/ponder.log"
pid=
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf "$home"
}
trap cleanup EXIT

HOME="$home" CFFIXED_USER_HOME="$home" "$binary" >"$home/output" 2>&1 &
pid=$!

# The overlay page reports ready only once its scripts have run.
ready=
for _ in {1..120}; do
  if ! kill -0 "$pid" 2>/dev/null; then
    cat "$home/output" >&2
    fail "Ponder exited during startup"
  fi
  if grep -q "overlay page runtime ready" "$log" 2>/dev/null; then
    ready=1
    break
  fi
  sleep 0.5
done
# Catches a crash just after startup.
sleep 2

if [[ -z "$ready" ]] || ! kill -0 "$pid" 2>/dev/null || grep -q "startup failed" "$log"; then
  cat "$home/output" >&2
  fail "Ponder did not start properly"
fi
[[ -n $(find "$home/Library/Application Support" -name ponder.db -size +0 2>/dev/null) ]] ||
  fail "Ponder did not create its database"

echo "smoke-test-app: $("$binary" --version) starts on macOS $(sw_vers -productVersion)"
