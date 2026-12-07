# Private compatible dependency copy
Not an official upstream release; private=true, never publish. Exact npm source and integrity, original version, retained export paths and file fingerprints are in UPSTREAM.json. The original ISC license is retained verbatim in LICENSE.

## Compatible upstream security backport
GHSA-3g3m-2fjr-6pw4: backport upstream4682e8c9babee1b385202ede36389634e12076d7: return immediately after the aborted callback in all four walk entry points, CommonJS and ESM. Glob13's actual public minified entries are rebuilt from the patched sources with existing esbuild, not merely its unused raw walker. Existing export paths, CLI and types remain. Changed generated-source maps are omitted.

For GHSA-c6wh-w8c3-cv3g the walker passes its actual cwd to the upstream
`Ignore` implementation from the exact registry dependency `glob@14.0.6`.
The existing traversal API and entry points are retained; string and array
ignore patterns use the fixed matcher, custom ignore objects pass through.

## Audit coverage
Registry pnpm audit cannot assess linked source. Do not call the missing registry alert a fix. CI additionally verifies pinned source fingerprints, package wiring and behavioral regressions, and queries the upstream names/versions for new advisories. Only reviewed upstream advisories are recognized; any newly discovered advisory or source drift fails closed. No global audit-ignore IDs are added.

The scoped private package name must not rename the CLI: bin is explicitly {"glob":"./dist/esm/bin.mjs"}, instead of relying on npm deriving the command name from a string bin. This is separately regression-tested.
