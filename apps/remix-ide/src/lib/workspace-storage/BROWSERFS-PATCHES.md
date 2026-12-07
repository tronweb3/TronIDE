# Bundled BrowserFS compatibility patch

Asset: `apps/remix-ide/src/assets/js/browserfs.min.js`.

2026-11-05 / TRONIDE-250 #229: optional IndexedDB property access can throw SecurityError before the bundle exports BrowserFS. Guard only the existing native/prefixed API-selection expression and treat a denied getter as unavailable. Do not redefine the browser API, open a probe database at bundle initialization, or change storage/transaction algorithms. Existing license notices are retained verbatim.

Pre-patch SHA-256: `d88716bc7d6509708ddadf49064b3005cdd3ecaf6f9cb212a79c012252f316d1`.
Post-patch SHA-256: `1b632462e8951f5623898f38eefd751a043b7e6689e697cef82ee10a2f45af29`.

The native, prefixed, absent and denied cases execute this exact bundled asset in `workspace-startup-recovery-ui-test.js`; deployed browser coverage starts with the denied getter before the asset loads. The old explicit IndexedDB.isAvailable() method still opens its existing `__browserfs_test__` probe; the recovery UI does not invoke it to decide whether to offer Create empty storage.
