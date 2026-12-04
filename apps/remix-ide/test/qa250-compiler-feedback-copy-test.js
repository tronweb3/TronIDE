/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js')
const source = fs.readFileSync(native, 'utf8')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')).replace('jsx: ts.JsxEmit.React }', 'jsx: ts.JsxEmit.React, esModuleInterop: true }') + '\nmodule.exports = { loadSource };', native)
const { loadSource } = harness.exports
const rootPath = path.resolve(__dirname, '../../..')
const load = (relative, stubs) => loadSource(path.join(rootPath, relative), stubs)
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
global.IS_REACT_ACT_ENVIRONMENT = true
const React = require('react')
const { createRoot } = require('react-dom/client')
const { act } = React
const i18n = require('../../../libs/remix-ui/i18n')
const i18nReact = load('libs/remix-ui/i18n/react.tsx')
const reducer = load('libs/remix-ui/solidity-compiler/src/lib/reducers/compiler.ts')
const retry = load('libs/remix-ui/solidity-compiler/src/lib/compiler-source-retry.ts')
const original = 'soljson-v0.8.6+commit.0e36fba0.js'
const newer = 'soljson-v0.8.24+commit.e11b9ed9.js'
const builds = [{ path: original, version: '0.8.6', longVersion: '0.8.6+commit.0e36fba0' }, { path: newer, version: '0.8.24', longVersion: '0.8.24+commit.e11b9ed9' }]
async function setup (locale, requested = original) {
  i18n.setLocale(locale)
  let resolveCatalog, rejectCatalog, dispatch
  const response = new Promise((resolve, reject) => { resolveCatalog = resolve; rejectCatalog = reject })
  const messages = []; const loads = []; const updates = []; const params = { version: requested }
  const { CompilerContainer } = load('libs/remix-ui/solidity-compiler/src/lib/compiler-container.tsx', {
    '../../../i18n/react': i18nReact,
    '../../../../../apps/remix-ide/src/lib/helper': { checkSpecialChars: () => false, extractNameFromKey: x => x },
    '@remix-project/remix-solidity': {
      canUseWorker: () => true,
      baseURLTron: 'https://compiler.invalid/',
      tronCompilerSourceProvider: { versionListURL: 'https://compiler.invalid/list.json', timeoutMs: 15000, retries: 0 },
      urlFromVersion: v => v === 'builtin' ? 'https://qa.invalid/assets/js/soljson.js' : 'https://compiler.invalid/' + v,
      pathToURL: {},
      pathToIntegrity: {},
      maybeMockCompilerSourceURL: x => x,
      assertAllowedCompilerURL: () => {},
      normalizeRuns: () => 200,
      parseOptimizeParam: () => null,
      normalizeEvmVersion: () => null,
      BUILTIN_SOLC_VERSION: '0.8.20'
    },
    './reducers/compiler': reducer,
    './actions/compiler': { listenToEvents: () => listener => { dispatch = listener }, resetEditorMode: () => () => {} },
    axios: { get: () => response },
    './css/style.css': {},
    './compiler-source-retry': retry
  })
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host)
  await act(async () => root.render(React.createElement(CompilerContainer, {
    editor: {},
    config: { get: () => '', set: () => {} },
    queryParams: { get: () => ({ ...params }), update: values => { updates.push(values); Object.assign(params, values) } },
    compileTabLogic: { compiler: { state: {}, loadVersion: (worker, url) => loads.push({ worker, url }) }, setLanguage: () => {} },
    tooltip: message => messages.push(message),
    modal: () => {},
    compiledFileName: '',
    updateCurrentVersion: () => {},
    setHardHatCompilation: () => {},
    onHideWarningsChange: () => {}
  })))
  return {
    host,
    params,
    loads,
    messages,
    updates,
    text: () => messages.map(m => i18n.t(m)),
    failBinary: async () => { await act(async () => dispatch({ type: 'SET_COMPILER_MODE', payload: { mode: 'compilerLoadFailed', args: [new Error('synthetic binary unavailable'), loads.at(-1).url] } })) },
    hash: async value => { if (value !== undefined) params.version = value; await act(async () => window.dispatchEvent(new window.HashChangeEvent('hashchange'))) },
    settle: async failure => { await act(async () => failure ? rejectCatalog(Object.assign(new Error('synthetic unavailable catalog'), { code: 'ETIMEDOUT' })) : resolveCatalog({ data: { builds } })) },
    close: async () => { await act(async () => root.unmount()); host.remove(); i18n.setLocale('en') }
  }
}
const fallback = { en: 'Compiler versions are unavailable. Using built-in compiler (0.8.20).', 'zh-CN': '无法获取编译器版本。正在使用内置编译器（0.8.20）。', 'zh-TW': '無法取得編譯器版本。正在使用內建編譯器（0.8.20）。' }
const unknown = { en: 'Compiler 9.9.9 is unavailable. Using built-in compiler (0.8.20).', 'zh-CN': '编译器 9.9.9 不可用。正在使用 内置编译器（0.8.20）。', 'zh-TW': '編譯器 9.9.9 無法使用。正在使用 內建編譯器（0.8.20）。' }
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test('QA250 binary fallback retains equivalent hash requests until explicit retry ' + locale, async () => {
    const f = await setup(locale)
    try {
      await f.settle(false); await f.failBinary()
      assert.equal(f.host.querySelector('#versionSelector').value, 'builtin')
      const loads = f.loads.length; const notices = f.messages.length
      for (const equivalent of [original, encodeURIComponent(original), '0.8.6']) { await f.hash(equivalent); assert.equal(f.loads.length, loads, equivalent); assert.equal(f.messages.length, notices, equivalent) }
      const retry = f.host.querySelector('[data-id="compilerRetryRequestedVersion"]'); assert.ok(retry)
      await act(async () => retry.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
      assert.equal(f.loads.length, loads + 1); assert.equal(f.host.querySelector('#versionSelector').value, original)
      assert.equal(f.host.querySelector('[data-id="compilerBuiltinFallbackNotice"]'), null)
    } finally { await f.close() }
  })
  test('QA250 catalog completion uses the latest pending hash request ' + locale, async () => {
    const f = await setup(locale)
    try { await f.hash('0.8.24'); assert.deepEqual(f.text(), []); await f.settle(false); assert.equal(f.host.querySelector('#versionSelector').value, newer); assert.equal(f.loads.at(-1).url, 'https://compiler.invalid/' + newer) } finally { await f.close() }
  })

  test('QA250 pending catalog hash changes do not invent an active compiler ' + locale, async () => {
    const f = await setup(locale)
    try { await f.hash(); assert.deepEqual(f.text(), []); assert.deepEqual(f.loads, []); await f.settle(true); assert.deepEqual(f.text(), [fallback[locale]]); assert.equal(f.params.version, original); assert.match(f.loads.at(-1).url, /assets\/js\/soljson.js$/) } finally { await f.close() }
  })
  test('QA250 settled fallback ignores unchanged request but explains a new unavailable version ' + locale, async () => {
    const f = await setup(locale)
    try { await f.settle(true); await f.hash(); assert.deepEqual(f.text(), [fallback[locale]]); const loads = f.loads.length; await f.hash('9.9.9'); assert.equal(f.text().at(-1), unknown[locale]); assert.equal(f.loads.length, loads); assert.equal(f.host.querySelector('#versionSelector').value, 'builtin') } finally { await f.close() }
  })
  test('QA250 successful manifest still applies a later known hash and ignores sentinel hashes ' + locale, async () => {
    const f = await setup(locale)
    try { await f.settle(false); assert.equal(f.host.querySelector('#versionSelector').value, original); assert.deepEqual(f.text(), []); await f.hash('0.8.24'); assert.equal(f.host.querySelector('#versionSelector').value, newer); assert.equal(f.loads.at(-1).url, 'https://compiler.invalid/' + newer); const loads = f.loads.length; for (const sentinel of ['', 'null', 'undefined']) await f.hash(sentinel); assert.equal(f.loads.length, loads); assert.deepEqual(f.text(), []) } finally { await f.close() }
  })
  for (const requested of [original, '']) {
    test('QA250 fallback sentence uses locale punctuation and preserves compiler identity ' + locale + ' ' + (requested ? 'requested' : 'default'), async () => {
      const f = await setup(locale, requested)
      try {
        await f.settle(true)
        const notice = f.host.querySelector('[data-id="compilerBuiltinFallbackNotice"]')
        if (!requested) { assert.equal(notice, null); assert.deepEqual(f.text(), [fallback[locale]]); assert.equal(f.host.querySelector('#versionSelector').value, 'builtin'); return }
        const expected = requested
          ? { en: '). Compilations now use 0.8.20.', 'zh-CN': '）。当前编译使用 0.8.20。', 'zh-TW': '）。目前編譯使用 0.8.20。' }[locale]
          : { en: 'TronIDE is using the built-in compiler (0.8.20).', 'zh-CN': 'TronIDE 正在使用内置编译器（0.8.20）。', 'zh-TW': 'TronIDE 正在使用內建編譯器（0.8.20）。' }[locale]
        assert.ok(notice.textContent.includes(expected), notice.textContent)
        assert.match(notice.textContent, /TRON\/TVM/)
        assert.equal(!!notice.querySelector('[data-id="compilerRetryRequestedVersion"]'), !!requested)
        assert.equal(f.host.querySelector('#versionSelector').value, 'builtin')
        assert.equal(f.params.version, requested || 'builtin')
      } finally { await f.close() }
    })
  }
}
const terms = {
  Activate: '啟用',
  'Active Modules': '已啟用模組',
  'Always use JavaScript VM (Tron) at load': '啟動時始終使用 JavaScript VM（Tron）',
  'Check transactions details and start debugging.': '查看交易詳情並啟動偵錯。',
  'Enable Hardhat Compilation': '啟用 Hardhat 編譯',
  'Enable Slither Analysis': '啟用 Slither 分析',
  'Enable optimization': '啟用最佳化',
  'If you are just looking for the remixd command, here it is:': '啟動 remixd 的命令如下：',
  'Inactive Modules': '未啟用模組',
  'Not required to start': '啟動時不需要',
  ON: '已啟用',
  'Source verification plugin not activated or not available.': '原始碼驗證外掛未啟用或不可用。',
  'Starts only when selected': '僅在選中後啟動',
  'Using compilation result from Solidity module': '使用 Solidity 模組的編譯結果',
  'is not active.': '未啟用。'
}
for (const [key, expected] of Object.entries(terms)) {
  test('QA250 Traditional Chinese UI term ' + key, () => {
    const translator = i18n.createI18n(); translator.setLocale('zh-TW'); assert.equal(translator.t(key), expected); translator.setLocale('en'); assert.equal(translator.t(key), key)
  })
}
