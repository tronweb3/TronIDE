#!/usr/bin/env bash

set -euo pipefail
base_url="${1:-https://test.tronide.allsandlab.com}"
base_url="${base_url%/}"

# HEAD only: never fetch old sourcesContent or follow a redirect to it.
# The first three checks passed while real numeric chunks remained exposed.
# Include the discovered files and case/encoding/path/compression partitions.
map_paths=(
  main.js.map runtime.js.map vendor.js.map
  277.js.map 656.js.map 898.js.map
  277.js%2emap 277.js.MAP
  assets/qa206-probe.js.map assets/qa206-probe.js.map.gz
  assets/qa206-probe.js.MAP.BR assets/qa206-probe.js.map/child
)
for asset in "${map_paths[@]}"; do
  status=$(curl -q --silent --show-error --head --output /dev/null \
    --connect-timeout 10 --max-time 20 --proto '=http,https' \
    --write-out '%{http_code}' "${base_url}/${asset}")
  if [[ "$status" != 404 ]]; then
    echo "Source-map exposure gate failed: ${asset} returned ${status}, expected 404 (HEAD only)." >&2
    exit 1
  fi
  echo "Source-map HEAD check passed: ${asset}=404"
done

# An unavailable/misrouted site returning 404 for everything is not success.
for asset in index.html main.js ver.txt; do
  status=$(curl -q --silent --show-error --head --output /dev/null \
    --connect-timeout 10 --max-time 20 --proto '=http,https' \
    --write-out '%{http_code}' "${base_url}/${asset}")
  if [[ "$status" != 200 ]]; then
    echo "Source-map gate positive control failed: ${asset} returned ${status}, expected 200." >&2
    exit 1
  fi
  echo "Normal asset HEAD check passed: ${asset}=200"
done
