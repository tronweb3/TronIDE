# TronIDE local security fork: http-cache-semantics

Source: npm `http-cache-semantics@4.2.0` (BSD-2-Clause; original LICENSE retained).
Local-only version: `4.2.1-tronide.0`, not an upstream release.

[GHSA-ch52-4w7c-c8xp / CVE-2026-93748](https://github.com/advisories/GHSA-ch52-4w7c-c8xp)
currently lists no patched upstream version. This fork prevents entries whose
freshness was zeroed for security from being reused via client max-stale,
stale-while-revalidate, or stale-if-error. Implicitly shared cookie responses
and Vary:* responses are not storable, including after deserialization;
revalidation cannot borrow their validators. No-cache/no-store/private and
proxy-revalidate constraints remain fail-closed. Explicit public stale caching,
ordinary fresh caching, and private-cache behavior retain upstream semantics.

Root pnpm overrides point to this visible workspace fork; no advisory is
ignored or security job disabled. Verification lives in
`apps/remix-ide/test/security-dependency-patches-test.js`. Replace this fork with
an official fixed release when available, preserving the negative and positive
cache-policy tests. This is a targeted dependency mitigation, not a full audit.
