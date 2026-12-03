#!/bin/bash
set -euo pipefail

rm -rf dist

npm run downloadsolc_assets

npx nx build remix-ide --configuration=production --with-deps

# Cloudflare Pages SPA fallback for deep links and browser refreshes.
echo '/* /index.html 200' > ./build/apps/remix-ide/_redirects
