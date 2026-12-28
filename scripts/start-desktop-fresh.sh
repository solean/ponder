#!/usr/bin/env bash
# Runs the desktop app as a brand-new user would see it. Ponder gets a
# throwaway home folder, so it starts with an empty database and default
# settings and finds no Arena log. Your real data and config aren't touched.
#
#   scripts/start-desktop-fresh.sh                  # new temporary home each run
#   PONDER_FRESH_HOME=/tmp/ponder-new scripts/start-desktop-fresh.sh   # reuse one
#
# Quit any running copy of Ponder first: the second instance hands off to it.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v wails3 &>/dev/null; then
  echo "wails3 not found. Install it with:" >&2
  echo "  go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0" >&2
  echo "and ensure \$(go env GOPATH)/bin is on your PATH." >&2
  exit 1
fi

FRESH_HOME="${PONDER_FRESH_HOME:-$(mktemp -d -t ponder-fresh)}"
mkdir -p "$FRESH_HOME"
LOG_DIR="$FRESH_HOME/Library/Logs/Wizards Of The Coast/MTGA"

# Only the app should see the new home. Keep the toolchain's caches where they
# are, so Go and Bun don't download and rebuild everything.
export GOPATH="$(go env GOPATH)"
export GOCACHE="$(go env GOCACHE)"
export GOMODCACHE="$(go env GOMODCACHE)"
export BUN_INSTALL_CACHE_DIR="${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}"
unset PONDER_DB_PATH

cat <<EOF
Starting Ponder as a new user.
  Home:     $FRESH_HOME
  Arena log: $LOG_DIR/Player.log (doesn't exist yet)

To walk through the setup steps, in another terminal:
  mkdir -p "$LOG_DIR"
  printf 'DETAILED LOGS: DISABLED\n' > "$LOG_DIR/Player.log"   # Detailed Logs off
  printf 'DETAILED LOGS: ENABLED\n'  > "$LOG_DIR/Player.log"   # all set

EOF

cd "$REPO_ROOT"
HOME="$FRESH_HOME" exec wails3 dev "$@"
