#!/bin/sh
# Runs Playwright under Node. Without Node on the PATH, `bun run` substitutes
# Bun for it, and Playwright fails there with a confusing module error.
cd "$(dirname "$0")/.." || exit 1
cli=node_modules/@playwright/test/cli.js

if node -e 'process.exit(process.versions.bun ? 1 : 0)' 2>/dev/null; then
  exec node "$cli" test "$@"
fi
# fnm adds Node to the PATH only in shells that have loaded it.
if command -v fnm >/dev/null && fnm exec --using=default node -v >/dev/null 2>&1; then
  exec fnm exec --using=default node "$cli" test "$@"
fi
echo "The browser tests need Node.js, and there is no 'node' on the PATH." >&2
exit 1
