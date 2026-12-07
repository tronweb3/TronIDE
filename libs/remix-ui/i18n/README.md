# Interface localization

TronIDE 2.3.3 supports `en`, `zh-CN`, and `zh-TW`. English remains the default.
The header and Settings selectors share a browser-local `tronide.locale`
preference. Switching updates `html[lang]` and mounted/detached UI without a
reload, workspace write, wallet call, editor reset, or contract-instance reset.
Denied browser storage falls back to an in-memory preference.

English UI messages are stable catalog keys and the fallback for missing keys.
The two Chinese JSON catalogs are independently editable; no online translation
or runtime Simplified-to-Traditional conversion is used. Keep their keys and
named placeholders identical. All TronIDE-authored interface copy must be
covered, including legacy panels, provider help, option labels, progress and
recoverable errors. Technical identifiers and raw third-party data remain
unchanged; they are not interface copy. Independently built product pages are
subject to the same coverage requirement; keep their bundles lightweight rather
than loading the workbench just for translation. This is the acceptance scope,
not a claim that every existing page has already been verified.

- React: use `I18nText` for text and `I18nElement` with explicit `i18nAttrs` for
  titles/placeholders/accessible names. Both subscribe without remounting.
  Pass named attribute parameters as `i18nValues={{ provider: modelVendor }}`
  with a stable message such as `placeholder="Endpoint for {provider}"`.
  These localization-only props are not forwarded to the underlying control.
  Use `useLocale` and `t` when a component needs a translated string directly.
- Legacy yo-yo: import `html` as `yo`, insert `i18nText(message, values)` only
  for interface-owned text, and mark static attributes with `data-i18n-title`,
  `data-i18n-placeholder`, `data-i18n-aria-label`, or `data-i18n-alt`. The adapter
  preserves bindings across `yo.update` and does not scan arbitrary page text.
- Keep complete sentences together with named parameters. Never concatenate
  translated labels into an API field, file path, command, or source document.
- Do not localize user code, filenames, contract/function names, addresses,
  ABI values, compiler diagnostics, raw RPC output, or model-generated prose.
  Pass them as opaque substitution values if a translated sentence needs them.
- Service enums, model prompts, permission decisions, analytics event names,
  `data-id`, option `value`, and other protocol fields stay language-independent.
- Keep parameterized error descriptors until render so an existing error can
  switch languages without retrying a request. Do not translate credentials,
  endpoint identifiers, or upstream model names with interface catalog keys.

Verification: `pnpm test:i18n` and
`pnpm test:pw interface-language.spec.ts`, plus a production build.

For parameterized legacy statuses/toasts, keep `uiMessage(message, values)` until
`i18nText` or the toast renderer displays it. Wrap UI-owned substitution labels
with `uiMessage` as well; ordinary strings remain opaque user/technical data.
Descriptors are in-process UI values, not worker, model, RPC or persisted fields.
Standalone pages may `registerMessages` with page-local, statically authored
catalogs when they load. Keep those imports out of workbench entry points.

### Bundle boundaries

- `runtime.js` owns the single page-local language state, descriptors and
  subscriptions. It has no dictionary imports. DOM/React/error adapters use
  this entry so they cannot pull workbench copy into standalone pages.
- `index.js` remains the workbench-compatible entry: it registers common
  catalogs on the same runtime before startup UI renders. Its `createI18n`
  factory retains the common catalogs for isolated consumers/tests.
- Release Notes registers its complete page catalogs, including shared titles,
  without importing the workbench entry or the unused IDE plugin engine.
- AI-only component copy lives in `remix-code-reader/src/locales`. The existing
  lazy UI entry synchronously registers both languages before components mount.
  Shared labels, service diagnostics and loading/retry text stay common. Do not
  move a key if a workbench or service caller can need it before the AI UI loads.
- Approval-only copy loads with the first AI approval dialog. Both Chinese
  catalogs load together before the preview opens; cancellation or load failure
  never grants approval. Language switches do not fetch or reopen the dialog.
- Do not introduce language requests, remounts or online translation. Keep every
  existing key, translation and placeholder when moving catalogs. Run the
  production artifact budgets as well as language and lazy-load retry tests.

### Dynamic diagnostics and startup recovery

- Keep dynamic owned errors as `uiError(template, values)` from `i18n/messages`; their programmatic `Error.message` remains English. Render `uiErrorMessage(error)` locally, without guessing templates from upstream error strings.
- `joinUiMessages` joins authored descriptors without freezing their locale. Plain paths, contract names, RPC diagnostics and status enums remain data; protocol compatibility changes only its displayed labels.
- Worker search results retain their English `warnings` and carry additive diagnostic IDs/values for the panel. Only allowlisted IDs map to translated templates; unknown diagnostics are shown verbatim.
- Startup status keeps one display-only locale subscription behind the top-level frame guard. Cross-tab language changes update the retained message, Retry and ARIA text; they must not restart migration, reload the page or acquire a storage lock.
