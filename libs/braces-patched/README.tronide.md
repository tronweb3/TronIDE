# TronIDE local security fork: braces

Source: npm `braces@3.0.3` (MIT; original LICENSE retained).
Local-only version: `3.0.4-tronide.0`, not an upstream release.

[GHSA-vfj7-8cjw-p6xm / CVE-2026-93687](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm)
currently lists no patched upstream version. This fork bounds parser nesting
and recursive compile, expand, and stringify AST traversal to 128 levels.
Caller-provided or cyclic ASTs cannot bypass the guard. Deep patterns now
throw a deterministic RangeError instead of exhausting the JS stack; normal
glob/range behavior is retained. The limit cannot be disabled by options.

Root pnpm overrides point to this visible workspace fork; no advisory is
ignored or security job disabled. Verification lives in
`apps/remix-ide/test/security-dependency-patches-test.js` and the production
build. Replace this fork with an official fixed version when one exists,
keeping the depth/cycle/normal-pattern regressions.
