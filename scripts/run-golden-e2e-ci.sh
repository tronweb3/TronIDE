#!/usr/bin/env bash

set -euo pipefail

# The development server compiles the IDE after its dependencies. A cold CI
# build can exceed the local 180-second readiness budget before serving HTTP.
# Keep a bounded CI allowance while honoring an explicitly configured timeout.
export E2E_READY_TIMEOUT_SECONDS="${E2E_READY_TIMEOUT_SECONDS:-900}"

pnpm install --frozen-lockfile
pnpm downloadsolc_assets

export CHROME_BIN="$(node -p "require('@playwright/test').chromium.executablePath()")"
"$CHROME_BIN" --version

pnpm lint:compiler-source
ALLOW_REMIX_IDE_ENTRY_MISMATCH=1 pnpm lint:remix-ide-entry
pnpm e2e:golden
