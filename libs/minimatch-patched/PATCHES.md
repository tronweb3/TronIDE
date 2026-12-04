# Private compatible dependency copy
Not an official upstream release; private=true, never publish. Exact npm source and integrity, original version, retained export paths and file fingerprints are in UPSTREAM.json. The original ISC license is retained verbatim in LICENSE.md.

## Compatible upstream security backport
GHSA-g3hv-75wg-m249: backport upstream77a0f5c4b80bdc641c3c930a1d9edf5ad2db57f8: cap new globparts at braceExpandMax (default100000), skip quadratic dedup above1000. Both CommonJS and ESM retain the original10.2.4 algorithm/APIs. Changed generated-source maps are omitted rather than shipping misleading mappings.

The 10.2.4 CommonJS and ESM builds also carry the literal escaping and brace expansion changes from [upstream commit 784603e](https://github.com/isaacs/minimatch/commit/784603e09641970d2ba2caf8c73a95d1015cc67d) for GHSA-c859-jr93-m5j4. The public escape and unescape helpers and the matcher use the same encoding.

## Audit coverage
Registry pnpm audit cannot assess linked source. Do not call the missing registry alert a fix. CI additionally verifies pinned source fingerprints, package wiring and behavioral regressions, and queries the upstream names/versions for new advisories. Only reviewed upstream advisories are recognized; any newly discovered advisory or source drift fails closed. No global audit-ignore IDs are added.

## Advisory metadata re-review (2026-11-05)
The publisher corrected GHSA-g3hv-75wg-m249 on 2026-11-04 to affect >=7.0.0 <11.0.1; npm assigned id1244623. This10.2.4 copy remains within the range and retains the same upstream77a0f5c backport. No runtime, license, source fingerprint or dependency resolution changed. The strict gate continues to reject metadata drift and new advisories. Sources: https://github.com/advisories/GHSA-g3hv-75wg-m249 and https://github.com/isaacs/minimatch/commit/77a0f5c4b80bdc641c3c930a1d9edf5ad2db57f8 .
