/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
const test = require('node:test')
const assert = require('node:assert/strict')
const { createI18n, STORAGE_KEY, locales } = require('../../../libs/remix-ui/i18n')
const cn = require('../../../libs/remix-ui/i18n/locales/zh-CN.json')
const tw = require('../../../libs/remix-ui/i18n/locales/zh-TW.json')

function environment (saved) {
  const data = new Map(saved ? [[STORAGE_KEY, saved]] : [])
  return { data, document: { documentElement: { lang: '' } }, read: key => data.get(key), write: (key, value) => data.set(key, value) }
}
test('defaults to English and preserves unmapped text byte-for-byte', () => {
  const env = environment()
  const i18n = createI18n(env)
  assert.equal(i18n.getLocale(), 'en')
  assert.equal(env.document.documentElement.lang, 'en')
  for (const value of ['Compiler', 'contracts/中文.sol', 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE', 'CompilerError: stack too deep', '__proto__', 'constructor']) assert.equal(i18n.t(value), value)
})
test('switches both Chinese locales, synchronizes html lang, and persists the selection', () => {
  const env = environment()
  const i18n = createI18n(env)
  for (const [code, expected] of [['zh-CN', '设置'], ['zh-TW', '設定'], ['en', 'Settings']]) {
    assert.equal(i18n.setLocale(code), true)
    assert.equal(i18n.t('Settings'), expected)
    assert.equal(env.document.documentElement.lang, code)
    assert.equal(env.data.get(STORAGE_KEY), code)
    assert.equal(createI18n(env).getLocale(), code)
  }
})
test('rejects invalid locale choices and corrupt saved preferences', () => {
  for (const saved of ['zh', 'ja', '__proto__', '<script>', 'null']) {
    const env = environment(saved)
    const i18n = createI18n(env)
    assert.equal(i18n.getLocale(), 'en')
    assert.equal(i18n.setLocale(saved), false)
    assert.equal(i18n.t('Settings'), 'Settings')
  }
})
test('storage denial is non-fatal and allows session-only switching', () => {
  const i18n = createI18n({ read () { throw new Error('denied') }, write () { throw new Error('quota') } })
  assert.equal(i18n.setLocale('zh-TW'), true)
  assert.equal(i18n.t('Settings'), '設定')
})
test('loads safely with partial browser shims used by legacy Node tests', () => {
  assert.doesNotThrow(() => createI18n({ document: {} }).setLocale('zh-CN'))
  const { execFileSync } = require('node:child_process')
  const modulePath = require.resolve('../../../libs/remix-ui/i18n')
  assert.doesNotThrow(() => execFileSync(process.execPath, ['-e', `global.window = {}; require(${JSON.stringify(modulePath)})`]))
})
test('notifies once per actual change and supports unsubscribing without remounts', () => {
  const i18n = createI18n(environment())
  let count = 0
  const unsubscribe = i18n.subscribe(() => count++)
  i18n.setLocale('zh-CN')
  i18n.setLocale('zh-CN')
  assert.equal(count, 1)
  unsubscribe()
  i18n.setLocale('zh-TW')
  assert.equal(count, 1)
})
test('storage events can update the UI without writing back or looping', () => {
  const env = environment('en')
  const i18n = createI18n(env)
  i18n.setLocale('zh-TW', false)
  assert.equal(i18n.getLocale(), 'zh-TW')
  assert.equal(env.data.get(STORAGE_KEY), 'en')
})
test('named substitutions preserve user content rather than translating or evaluating it', () => {
  const i18n = createI18n(environment('zh-CN'))
  const name = 'Settings <img src=x onerror=alert(1)> $& {name} 中文.sol'
  assert.equal(i18n.t('Maintained by {name}', { name }), `由 ${name} 维护`)
  assert.equal(i18n.t('{count} files', { count: 0 }), '0 个文件')
  assert.equal(i18n.t('{count} files'), '{count} 个文件')
})
test('catalogs have equal keys, nonempty translations, and identical placeholder contracts', () => {
  assert.deepEqual(Object.keys(cn), Object.keys(tw))
  assert.equal(locales.length, 3)
  const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
  for (const key of Object.keys(cn)) {
    for (const catalog of [cn, tw]) {
      assert.ok(typeof catalog[key] === 'string' && catalog[key].trim(), key)
      assert.deepEqual(placeholders(catalog[key]), placeholders(key), key)
    }
  }
})

// Exercise the actual entry-point function without booting the workbench. A
// deterministic clock catches expiry resets that a loose browser timeout misses.
function storageNotice (overrides = {}) {
  const source = require('node:fs').readFileSync(require.resolve('../src/main.js'), 'utf8')
  const start = source.indexOf('function installRuntimeStorageStatus (')
  const end = source.indexOf('\nasync function startWorkbench', start)
  assert.ok(start >= 0 && end > start)
  const i18n = createI18n(environment())
  const nodes = []
  const document = {
    getElementById: id => nodes.find(node => node.id === id),
    createElement () {
      const node = { dataset: {}, hidden: false, disabled: false, textContent: '', listeners: {}, setAttribute () {}, append () {}, addEventListener (event, listener) { this.listeners[event] = listener } }
      nodes.push(node)
      return node
    },
    body: { appendChild () {} }
  }
  let serial = 0
  const timers = new Map()
  const window = {
    clearTimeout: id => timers.delete(id),
    setTimeout: (callback, delay) => { const id = ++serial; timers.set(id, { callback, delay }); return id }
  }
  const calls = { retry: 0, persist: 0, subscribe: 0 }
  let notify
  let state = 'idle'
  const service = {
    mode: 'indexeddb-mirror',
    subscribe (listener) { calls.subscribe++; notify = listener },
    getStatus: () => ({ state }),
    isPersistentStorage: () => true,
    retry: async () => { calls.retry++ },
    requestPersistentStorage: async () => { calls.persist++; return true },
    ...overrides
  }
  const install = require('node:vm').runInNewContext(`(${source.slice(start, end)})`, {
    document,
    window,
    require (name) {
      if (name === './lib/git-error-messages') return require('../src/lib/git-error-messages')
      assert.equal(name, '../../../libs/remix-ui/i18n'); return i18n
    }
  })
  install(service)
  return {
    i18n,
    timers,
    calls,
    nodes,
    container: nodes[0],
    message: nodes[1],
    retry: nodes[2],
    protect: nodes[3],
    emit (next, error) { state = next; notify({ state, error }) },
    reinstall: () => install(service)
  }
}

test('runtime notice language changes preserve the original expiry and never revive hidden UI', async () => {
  const ui = storageNotice()
  await Promise.resolve()
  ui.reinstall()
  assert.equal(ui.nodes.length, 4)
  assert.equal(ui.calls.subscribe, 1)
  ui.emit('saving')
  ui.i18n.setLocale('zh-CN')
  assert.equal(ui.message.textContent, '正在保存到本地…')
  assert.equal(ui.container.dataset.state, 'saving')
  ui.emit('idle')
  assert.equal(ui.message.textContent, '已保存到本地。')
  const originalTimers = [...ui.timers]
  assert.equal(originalTimers.length, 1)
  assert.equal(originalTimers[0][1].delay, 1800)
  ui.i18n.setLocale('zh-TW')
  assert.equal(ui.message.textContent, '已儲存至本機。')
  assert.equal(ui.container.hidden, false)
  assert.deepEqual([...ui.timers], originalTimers, 'the same callback and deadline survive translation')
  originalTimers[0][1].callback()
  ui.i18n.setLocale('en')
  assert.equal(ui.message.textContent, 'Saved locally.')
  assert.equal(ui.container.hidden, true)
  assert.equal(ui.calls.retry, 0)
  assert.equal(ui.calls.persist, 0)
})

test('translation preserves failed and pending retry state without starting a recovery', async () => {
  let rejectRetry
  const ui = storageNotice({ retry: () => { ui.calls.retry++; return new Promise((resolve, reject) => { rejectRetry = reject }) } })
  await Promise.resolve()
  ui.emit('failed')
  ui.i18n.setLocale('zh-TW')
  assert.equal(ui.retry.textContent, '重試本機儲存')
  assert.equal(ui.retry.hidden, false)
  assert.equal(ui.container.dataset.state, 'failed')
  assert.equal(ui.calls.retry, 0)
  const clicked = ui.retry.listeners.click()
  ui.i18n.setLocale('zh-CN')
  assert.equal(ui.message.textContent, '正在重试本地保存…')
  assert.equal(ui.retry.disabled, true)
  assert.equal(ui.retry.hidden, true)
  assert.equal(ui.calls.retry, 1)
  rejectRetry(new Error('synthetic failed retry'))
  await clicked
  assert.equal(ui.message.textContent, '本地保存失败。为保护您的文件，已暂停编辑。')
  assert.equal(ui.container.dataset.state, 'failed')
  assert.equal(ui.retry.disabled, false)
  assert.equal(ui.retry.hidden, false)
})

test('storage protection stays gesture-only across locales and preserves result notice expiry', async (t) => {
  for (const outcome of [true, false, 'error']) {
    await t.test(String(outcome), async () => {
      let complete
      const ui = storageNotice({
        isPersistentStorage: () => false,
        requestPersistentStorage: () => { ui.calls.persist++; return new Promise((resolve, reject) => { complete = () => outcome === 'error' ? reject(new Error('synthetic permission denial')) : resolve(outcome) }) }
      })
      await Promise.resolve()
      const infoTimers = [...ui.timers]
      ui.i18n.setLocale('zh-CN')
      assert.equal(ui.message.textContent, '工作区保存在此浏览器中。')
      assert.equal(ui.protect.textContent, '保护本地工作区')
      assert.equal(ui.protect.hidden, false)
      assert.equal(ui.calls.persist, 0)
      assert.deepEqual([...ui.timers], infoTimers)
      const clicked = ui.protect.listeners.click()
      ui.i18n.setLocale('zh-TW')
      assert.equal(ui.protect.textContent, '保護本機工作區')
      assert.equal(ui.protect.disabled, true)
      assert.equal(ui.calls.persist, 1)
      complete()
      await clicked
      assert.equal(ui.protect.disabled, false)
      assert.equal(ui.message.textContent, outcome === true ? '已啟用瀏覽器儲存保護。' : '未獲准啟用儲存保護。請定期匯出重要工作區。')
      assert.equal(ui.container.dataset.state, outcome === true ? 'saved' : 'warning')
      const resultTimers = [...ui.timers]
      assert.equal(resultTimers[0][1].delay, 6000)
      ui.i18n.setLocale('en')
      assert.deepEqual([...ui.timers], resultTimers)
      assert.equal(ui.calls.persist, 1)
    })
  }
})

test('late storage protection results cannot replace active saves or hide failed-save recovery', async (t) => {
  for (const state of ['saving', 'failed']) {
    for (const outcome of [true, false, 'error']) {
      for (const locale of ['en', 'zh-CN', 'zh-TW']) {
        await t.test(`${state}/${outcome}/${locale}`, async () => {
          let complete
          const ui = storageNotice({
            isPersistentStorage: () => false,
            requestPersistentStorage: () => {
              ui.calls.persist++
              return new Promise((resolve, reject) => {
                complete = () => outcome === 'error' ? reject(new Error('synthetic permission denial')) : resolve(outcome)
              })
            }
          })
          await Promise.resolve()
          const clicked = ui.protect.listeners.click()
          ui.emit('saving')
          if (state === 'failed') ui.emit('failed')
          ui.i18n.setLocale(locale)
          const message = ui.message.textContent
          const timers = [...ui.timers]

          complete()
          await clicked

          assert.equal(ui.container.dataset.state, state)
          assert.equal(ui.message.textContent, message)
          assert.equal(ui.container.hidden, false)
          assert.equal(ui.retry.hidden, state !== 'failed')
          assert.equal(ui.protect.hidden, true)
          assert.equal(ui.protect.disabled, false)
          assert.deepEqual([...ui.timers], timers, 'no permission-result expiry can hide the current save notice')
          assert.equal(ui.calls.persist, 1)
          assert.equal(ui.calls.retry, 0)

          ui.i18n.setLocale(locale === 'en' ? 'zh-CN' : 'en')
          assert.equal(ui.container.dataset.state, state)
          assert.equal(ui.retry.hidden, state !== 'failed')
          assert.equal(ui.container.hidden, false)

          // The real recovery/save lifecycle still owns its success notice.
          ui.emit('saving')
          ui.emit('idle')
          assert.equal(ui.container.dataset.state, 'saved')
          assert.equal([...ui.timers.values()][0].delay, 1800)
        })
      }
    }
  }
})

test('all AI settings help, option and status messages have complete Chinese catalogs', () => {
  const ai = {
    'zh-CN': require('../../../libs/remix-code-reader/src/locales/zh-CN.json'),
    'zh-TW': require('../../../libs/remix-code-reader/src/locales/zh-TW.json')
  }
  const messages = [
    'Anthropic-compatible (recommended)',
    'OpenAI-compatible',
    'Current file',
    'Uses no context',
    'Uses the current file in the editor as context',
    'Use a Bank of AI key entered for the official endpoint to load live models.',
    'Enter a Bank of AI key for the official endpoint to load the live list.',
    'Uses a safe fallback until you load the live list.',
    'Live model discovery is disabled for custom gateways; fallback models remain available.',
    '{count} models loaded in memory.',
    '{model} · via Bank of AI',
    'Unable to load Bank of AI models. Check your connection and try again.',
    'Tool durations: <1s {under1s} · 1–5s {from1to5s} · 5–30s {from5to30s} · 30s+ {over30s}'
  ]
  for (const catalog of [{ ...cn, ...ai['zh-CN'] }, { ...tw, ...ai['zh-TW'] }]) {
    for (const message of messages) {
      assert.ok(Object.hasOwn(catalog, message), message)
      assert.notEqual(catalog[message], message)
    }
  }
  const i18n = createI18n(environment('zh-CN'))
  i18n.registerMessages(ai)
  const model = 'Settings <img src=x> {count}'
  assert.equal(i18n.t('{model} · via Bank of AI', { model }), `${model} · 通过 Bank of AI`)
  assert.equal(i18n.t('{count} models loaded in memory.', { count: 0 }), '已加载 0 个模型到内存。')
})

test('model discovery failures retain translatable descriptors and diagnostic parameters', async () => {
  const { fetchBankOfAIModels } = await import('../../../libs/remix-code-reader/src/services/aiModelDiscovery.js')
  const cases = [
    [{ apiKey: '' }, 'Enter a Bank of AI API key before loading models.', {}],
    [{ baseUrl: 'https://gateway.example/v1' }, 'Live Bank of AI models are unavailable for a custom gateway.', {}],
    [{ fetchImpl: null }, 'Model loading is unavailable in this browser.', {}],
    [{ fetchImpl: async () => ({ ok: false, status: 429 }) }, 'Unable to load Bank of AI models (HTTP {status}).', { status: 429 }],
    [{ endpointType: 'openai', fetchImpl: async () => ({ ok: true, json: async () => ({ data: [] }) }) }, 'Bank of AI returned no {endpointType}-compatible models.', { endpointType: 'openai' }],
    [{ fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError('synthetic malformed response') } }) }, 'Bank of AI returned no {endpointType}-compatible models.', { endpointType: 'anthropic' }]
  ]
  for (const [options, message, values] of cases) {
    await assert.rejects(() => fetchBankOfAIModels({
      apiKey: 'locale-test-not-a-real-credential',
      fetchImpl: async () => { throw new Error('unexpected request') },
      ...options
    }), error => {
      assert.deepEqual(error.displayMessage, { message, values })
      for (const locale of ['en', 'zh-CN', 'zh-TW']) {
        const i18n = createI18n(environment(locale))
        if (locale === 'en') assert.equal(i18n.t(message, values), error.message)
        else {
          const catalog = locale === 'zh-CN' ? cn : tw
          assert.ok(Object.hasOwn(catalog, message), message)
          assert.notEqual(i18n.t(message, values), error.message)
        }
      }
      return true
    })
  }
})

test('UI descriptors translate nested UI values but preserve opaque input across switches', () => {
  const { uiMessage, isUiMessage } = require('../../../libs/remix-ui/i18n')
  const i18n = createI18n(environment('zh-CN'))
  const value = uiMessage('Compiler {requested} is unavailable. Using {selected}.', {
    requested: 'Settings <img> {version}', selected: uiMessage('built-in compiler ({version})', { version: '0.8.20' })
  })
  assert.equal(isUiMessage(value), true)
  assert.equal(i18n.t(value), '编译器 Settings <img> {version} 不可用。正在使用 内置编译器（0.8.20）。')
  i18n.setLocale('zh-TW')
  assert.equal(i18n.t(value), '編譯器 Settings <img> {version} 無法使用。正在使用 內建編譯器（0.8.20）。')
  i18n.setLocale('en')
  assert.equal(i18n.t(value), 'Compiler Settings <img> {version} is unavailable. Using built-in compiler (0.8.20).')
  const upstream = { message: 'Settings', values: {} }
  assert.equal(isUiMessage(upstream), false)
  assert.equal(i18n.t(upstream), upstream)
})

test('standalone release catalogs cover every authored release field without loading the workbench', () => {
  const fs = require('node:fs')
  const source = fs.readFileSync(require.resolve('../src/app/ui/release-notes/release-notes.js'), 'utf8')
  const releases = require('node:vm').runInNewContext(source.slice(source.indexOf('const RELEASES = ') + 17, source.indexOf('\n\n// This renderer')))
  const keys = new Set()
  for (const release of releases) {
    for (const field of ['date', 'tag', 'summary']) if (release[field]) keys.add(release[field])
    for (const area of release.areas) { keys.add(area.title); area.items.forEach(item => keys.add(item)) }
    for (const media of release.media) for (const field of ['title', 'description', 'alt']) keys.add(media[field])
  }
  const standalone = Object.fromEntries(['zh-CN', 'zh-TW'].map(locale => [locale, require(`../src/app/ui/release-notes/locales/${locale}.json`)]))
  assert.deepEqual(Object.keys(standalone['zh-CN']), Object.keys(standalone['zh-TW']))
  const i18n = createI18n(environment())
  const isolatedWorkbench = createI18n(environment('zh-CN'))
  let updates = 0
  i18n.subscribe(() => updates++)
  i18n.registerMessages(standalone)
  assert.equal(updates, 1)
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    for (const key of keys) {
      assert.ok(standalone[locale][key], `${locale}: ${key}`)
      assert.notEqual(i18n.t(key), key, `${locale}: ${key}`)
    }
    for (const [key, value] of Object.entries(standalone[locale])) {
      const slots = text => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
      assert.deepEqual(slots(value), slots(key), key)
    }
  }
  assert.equal(isolatedWorkbench.t('July 2026'), 'July 2026', 'loading the page does not contaminate other i18n instances')
  i18n.setLocale('en')
  assert.equal(i18n.t('July 2026'), 'July 2026')
})

test('debugger and transaction history labels do not fall back to English in either Chinese locale', () => {
  const i18n = createI18n(environment())
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    for (const message of ['Start debugging', 'Stop debugging', 'Function Stack', 'Solidity Locals', 'Solidity State', 'Step details', 'Copy Function Stack', 'Execution step', '[Completely Loaded]', '[Partially Loaded]', 'Success', 'Failed', 'Earlier VM sessions', 'Copy transaction hash', 'Copy value', 'Gas used (VM simulation)', 'No matching transactions or logs.', 'Technical details']) {
      assert.notEqual(i18n.t(message), message, `${locale}: ${message}`)
    }
  }
})

test('current verification, directory, snapshot, and DApp recovery messages exist in both Chinese locales', () => {
  const keys = [
    'Compile and select the deployed main contract, then choose its network before comparing runtime bytecode.',
    'Saved VM snapshots could not be read. Check browser storage and refresh.',
    'Generate the DApp again, or check the saved project before previewing or downloading.',
    'Generate a DApp project first, or choose an existing project directory.',
    'Missing project file: {path}.', 'Choose a directory, not a file.', 'Toggle terminal'
  ]
  for (const catalog of [cn, tw]) for (const key of keys) {
    assert.ok(catalog[key], key)
    assert.notEqual(catalog[key], key)
  }
})

test('opaque constructor replay guidance is localized without changing the canonical error', () => {
  const message = 'Raw constructor arguments cannot be safely replayed. Use typed arguments instead.'
  const i18n = createI18n(environment())
  for (const [locale, expected] of [['zh-CN', '原始构造参数无法安全回放。请按参数类型输入后重新录制。'], ['zh-TW', '原始建構參數無法安全重播。請依參數型別輸入後重新錄製。']]) {
    i18n.setLocale(locale)
    assert.equal(i18n.t(message), expected)
  }
  i18n.setLocale('en')
  assert.equal(i18n.t(message), message)
})


test('QA250 quota cause remains visible and localized without discarding retry state', () => {
  const ui = storageNotice()
  ui.emit('failed', { name: 'QuotaExceededError', message: 'Synthetic limit' })
  assert.match(ui.message.textContent, /storage is full/)
  assert.equal(ui.retry.hidden, false)
  ui.i18n.setLocale('zh-CN')
  assert.match(ui.message.textContent, /空间已满/)
  assert.equal(ui.container.dataset.state, 'failed')
})
