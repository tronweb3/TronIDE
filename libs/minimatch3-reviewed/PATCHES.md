# Private compatible dependency copy
Not an official upstream release; private=true, never publish. Exact npm source and integrity, original version, retained export paths and file fingerprints are in UPSTREAM.json. The original ISC license is retained verbatim in LICENSE.

## Reviewed non-applicability, not a claimed security fix
GHSA-g3hv-75wg-m249 was corrected upstream on 2026-11-04 to affect >=7.0.0 <11.0.1 (npm advisory id1244623, reviewed 2026-11-05). This confirms the existing scoped non-applicability assessment: the reported optimizationLevel>=2 firstPhasePreProcess algorithm was introduced in7.0; this3/5 source has neither phase. Exact-source absence and bounded representative public compilation are required regression evidence. This is a scoped non-applicability classification, not a claim that legacy minimatch is free of other vulnerabilities.
The only runtime adaptation accepts both callable and named brace-expansion exports, preserving the repository's current5.0.12 dependency override. Callable minimatch, makeRe, matchOne, RegExp pattern rows and defaults remain legacy-native; no minimatch11 engine substitution.

## Audit coverage
Registry pnpm audit cannot assess linked source. Do not call the missing registry alert a fix. CI additionally verifies pinned source fingerprints, package wiring and behavioral regressions, and queries the upstream names/versions for new advisories. Only reviewed upstream advisories are recognized; any newly discovered advisory or source drift fails closed. No global audit-ignore IDs are added.
