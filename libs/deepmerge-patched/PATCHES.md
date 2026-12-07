# Private deepmerge 4.3.1 security fork

Not an official upstream release; never publish this private workspace package.
Upstream: https://github.com/TehShrike/deepmerge/tree/v4.3.1
Source: published npm deepmerge@4.3.1 `dist/cjs.js`, SHA-256 `2e5160f84a1141bd927264afe4d15766f1e6cf07daef182b37ff53fea121de7d`.
MIT copyright and license remain verbatim in license.txt; index.d.ts is unchanged.
Bundled is-mergeable-object code is the same MIT-licensed code shipped inside that npm artifact.

## GHSA-gcqx-w48m-w2h4 / CVE-2026-93753
https://github.com/advisories/GHSA-gcqx-w48m-w2h4
https://github.com/TehShrike/deepmerge/issues/273

The advisory is disputed upstream; the null/primitive placeholder, null-prototype target and own __proto__ cases are independently reproduced by our tests. We do not suppress the alert or claim an official patched release exists.

- Both target-copy and source-merge loops drop the string `__proto__` before reading its value, at every default recursive merge/clone.
- All destination writes define enumerable, configurable, writable own data properties, so inherited setters cannot intercept writes.
- Original inherited/non-enumerable property guard remains. Other own `constructor` / `prototype` data, symbols, special values and public options are preserved, rather than introducing an unrelated key denylist.
- Other algorithm bodies only receive repository style formatting. The existing option mutation and trusted custom array/merge callback contracts remain; clone:false is not a sanitizer for arbitrary already-poisoned referenced input objects.

Global root pnpm override links all consumers to this package. Audit cannot establish safety of linked private code: the dedicated security regression, upstream compatibility suite, exact installed Jest integration and genuine mutation kills are required evidence in addition to registry audit success.

Checks selected by CI: apps/remix-ide/test/security-dependency-merge-test.js and scripts/check-qa-regression-mutations.cjs. Golden ordinary corpus derives from the unmodified npm artifact, with separate clone:true/false outputs; it is a bounded deterministic corpus, not a fast-check claim. Local release verification also executes upstream v4.3.1's complete JavaScript and TypeScript tests using this fork.
