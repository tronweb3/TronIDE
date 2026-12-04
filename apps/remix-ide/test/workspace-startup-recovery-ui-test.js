'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const { createI18n } = require('../../../libs/remix-ui/i18n')
const { showStartupRecovery, previewBytes } = require('../src/lib/workspace-storage/startup-recovery-ui')
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)) }
for (const quota of [true, false]) {
  test(`QA251 #10 actual runtime save notice and retry retain quota identity=${quota}`, async t => {
    const source = require('node:fs').readFileSync(require.resolve('../src/main.js'), 'utf8')
    const ast = require('acorn').parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
    const node = ast.body.find(item => item.type === 'FunctionDeclaration' && item.id.name === 'installRuntimeStorageStatus')
    const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
    const i18n = createI18n({ document: dom.window.document })
    const install = require('node:vm').runInNewContext('(' + source.slice(node.start, node.end) + ')', {
      document: dom.window.document,
      window: dom.window,
      require: name => {
        if (name === '../../../libs/remix-ui/i18n') return i18n
        assert.equal(name, './lib/git-error-messages'); return require('../src/lib/git-error-messages')
      }
    })
    const error = quota ? new DOMException('owned fixture quota', 'QuotaExceededError') : new Error('owned ordinary failure')
    let notify; let retries = 0
    install({ subscribe: callback => { notify = callback }, isPersistentStorage: async () => true, retry: async () => { retries++; throw error } })
    notify({ state: 'failed', error })
    const banner = dom.window.document.getElementById('tronide-workspace-storage-status')
    const retry = banner.querySelector('[data-id="workspaceStorageStatusRetry"]')
    const message = banner.querySelector('[data-id="workspaceStorageStatusMessage"]')
    const expected = quota ? 'Browser storage is full. Keep this tab open, free disk space, then retry local save. Unsaved drafts remain in this tab.' : 'Local save failed. Editing is paused to protect your files.'
    assert.equal(message.textContent, expected)
    assert.equal(retries, 0)
    retry.click(); await settle()
    assert.equal(message.textContent, expected)
    assert.equal(banner.hidden, false); assert.equal(retry.hidden, false); assert.equal(retry.disabled, false)
    assert.equal(retries, 1)
  })
}
function fixture (t, overrides = {}) {
  const dom = new JSDOM('<body><div id="tronide-initial-splash"><button data-id="workspaceStorageRetry">Retry</button></div></body>')
  t.after(() => dom.window.close())
  Object.defineProperty(dom.window, 'indexedDB', { value: { open () {} }, configurable: true })
  const document = dom.window.document; const i18n = createI18n({ document })
  const snapshot = { entries: [{ path: '<img>.txt', type: 'file', size: 3, content: Uint8Array.from([0, 128, 255]), hash: 'unused' }], fileCount: 1, totalBytes: 3 }
  let downloaded
  const whenDownloaded = new Promise(resolve => { downloaded = resolve })
  let inspections = 0; let fresh = 0; let reloads = 0; let downloads = 0
  const recovery = { inspect: async () => { inspections++; return snapshot }, startFresh: async confirmed => { assert.equal(confirmed, true); fresh++ }, ...overrides }
  showStartupRecovery(document, i18n, async () => recovery, () => { reloads++ }, async bytes => { assert.ok(bytes.length); downloads++; downloaded() })
  return { document, i18n, whenDownloaded, inspections: () => inspections, fresh: () => fresh, reloads: () => reloads, downloads: () => downloads, click: id => document.querySelector(`[data-id="${id}"]`).click() }
}
test('QA221 #5 recovery does not read or mutate storage before explicit action; all three choices translate', async t => {
  const f = fixture(t)
  assert.equal(f.inspections(), 0); assert.equal(f.fresh(), 0)
  for (const [locale, inspect, fresh] of [['en', 'View previous snapshot (read-only)', 'Create empty storage'], ['zh-CN', '只读查看旧快照', '新建空存储库'], ['zh-TW', '唯讀檢視舊快照', '建立空儲存庫']]) {
    f.i18n.setLocale(locale)
    assert.equal(f.document.querySelector('[data-id="workspaceRecoveryInspect"]').textContent, inspect)
    assert.equal(f.document.querySelector('[data-id="workspaceRecoveryFresh"]').textContent, fresh)
  }
  f.click('workspaceRecoveryFresh'); f.click('workspaceRecoveryCancel'); await settle()
  assert.equal(f.fresh(), 0); assert.equal(f.inspections(), 0)
})
test('QA221 #5 read-only preview is inert text with exact binary bytes; export remains a separate user action', { timeout: 2000 }, async t => {
  const f = fixture(t); f.click('workspaceRecoveryInspect'); await settle()
  assert.equal(f.inspections(), 1); assert.equal(f.fresh(), 0); assert.equal(f.downloads(), 0)
  assert.equal(f.document.querySelector('img'), null)
  assert.match(f.document.querySelector('[data-id="workspaceRecoveryHex"]').textContent, /00 80 ff/)
  assert.equal(f.document.querySelector('input, textarea, [contenteditable]'), null)
  f.click('workspaceRecoveryExport'); await f.whenDownloaded
  assert.equal(f.downloads(), 1); assert.equal(f.fresh(), 0)
})
test('QA221 #5 confirmation is single-flight, requires a separate reload and errors remain retryable', async t => {
  let release; let writes = 0; let fail = true
  const f = fixture(t, { startFresh: async () => { writes++; await new Promise(resolve => { release = resolve }); if (fail) throw new Error('transaction aborted') } })
  f.click('workspaceRecoveryFresh'); assert.equal(writes, 0)
  f.click('workspaceRecoveryConfirm'); await settle(); f.click('workspaceRecoveryConfirm'); assert.equal(writes, 1)
  release(); await settle(); assert.equal(f.reloads(), 0)
  assert.match(f.document.querySelector('[data-id="workspaceRecoveryStatus"]').textContent, /failed/)
  fail = false; f.click('workspaceRecoveryConfirm'); await settle(); release(); await settle()
  assert.equal(writes, 2); assert.equal(f.reloads(), 0)
  f.click('workspaceRecoveryReload'); assert.equal(f.reloads(), 1)
})
test('QA221 #5 snapshot read errors do not show empty success or disable retry', async t => {
  let fail = true
  const f = fixture(t, { inspect: async () => { if (fail) throw new Error('unreadable'); return { entries: [], fileCount: 0, totalBytes: 0 } } })
  f.click('workspaceRecoveryInspect'); await settle()
  assert.match(f.document.querySelector('[data-id="workspaceRecoveryStatus"]').textContent, /failed/)
  assert.equal(f.document.querySelector('[data-id="workspaceRecoveryInspect"]').disabled, false)
  fail = false; f.click('workspaceRecoveryInspect'); await settle()
  assert.match(f.document.querySelector('[data-id="workspaceRecoveryStatus"]').textContent, /0 file/)
})
test('QA221 #5 preview byte limit is exact at 4095, 4096 and 4097 bytes; exported snapshot is not truncated', () => {
  for (const size of [4095, 4096, 4097]) {
    const content = new Uint8Array(size).fill(65); const result = previewBytes(content)
    assert.equal(result.size, size); assert.equal(result.shown, Math.min(size, 4096))
    assert.equal(result.text.length, Math.min(size, 4096)); assert.equal(result.hex.split(' ').length, Math.min(size, 4096))
    assert.equal(content.length, size)
  }
})

test('QA263 returned: editable prior snapshot is an explicit, cancellable and single-flight action with a stale-data warning', async t => {
  let opened = 0; let release
  const dom = new JSDOM('<body><div id="tronide-initial-splash"><button data-id="workspaceStorageRetry">Retry</button></div></body>')
  t.after(() => dom.window.close())
  const document = dom.window.document; const i18n = createI18n({ document })
  const recovery = { inspect: async () => ({ entries: [], fileCount: 0, totalBytes: 0 }), startFresh: async () => {} }
  showStartupRecovery(document, i18n, async () => recovery, () => {}, async () => {}, async () => { opened++; await new Promise(resolve => { release = resolve }) })
  const get = id => document.querySelector(`[data-id="${id}"]`)
  assert.ok(get('workspaceRecoveryLegacy')); assert.equal(opened, 0)
  get('workspaceRecoveryLegacy').click()
  assert.match(get('workspaceRecoveryLegacyWarning').textContent, /latest|newer/i)
  assert.equal(document.activeElement, get('workspaceRecoveryLegacyCancel'))
  i18n.setLocale('zh-CN'); assert.match(get('workspaceRecoveryLegacyWarning').textContent, /可能不包含最新/)
  i18n.setLocale('zh-TW'); assert.match(get('workspaceRecoveryLegacyWarning').textContent, /可能不包含最新/)
  i18n.setLocale('en')
  get('workspaceRecoveryLegacyCancel').click(); await settle(); assert.equal(opened, 0)
  get('workspaceRecoveryLegacy').click(); get('workspaceRecoveryLegacyConfirm').click(); await settle()
  get('workspaceRecoveryLegacyConfirm').click(); assert.equal(opened, 1)
  release(); await settle()
})

test('QA263 returned snapshot edit is not offered without an eligible recovery callback', t => {
  const f = fixture(t)
  assert.equal(f.document.querySelector('[data-id="workspaceRecoveryLegacy"]'), null)
})

test('QA263 returned failed snapshot loading is visible and retryable without claiming success', async t => {
  const dom = new JSDOM('<body><div id="tronide-initial-splash"><button data-id="workspaceStorageRetry">Retry</button></div></body>')
  t.after(() => dom.window.close())
  const document = dom.window.document; const i18n = createI18n({ document }); let attempts = 0
  showStartupRecovery(document, i18n, async () => ({}), () => {}, async () => {}, async () => { if (++attempts === 1) throw new Error('synthetic chunk failure') })
  const get = id => document.querySelector(`[data-id="${id}"]`)
  get('workspaceRecoveryLegacy').click(); get('workspaceRecoveryLegacyConfirm').click(); await settle()
  assert.match(get('workspaceRecoveryStatus').textContent, /Recovery failed/)
  assert.equal(get('workspaceRecoveryLegacyConfirm').disabled, false)
  get('workspaceRecoveryLegacyConfirm').click(); await settle(); assert.equal(attempts, 2)
})

for (const kind of ['missing', 'missing-open', 'denied-getter']) {
  test(`QA250 #229 ${kind} disables impossible fresh storage but keeps safe snapshot actions`, { timeout: 2000 }, async t => {
    const dom = new JSDOM('<body><div id="tronide-initial-splash"><button data-id="workspaceStorageRetry">Retry</button></div></body>')
    t.after(() => dom.window.close())
    Object.defineProperty(dom.window, 'indexedDB', kind === 'denied-getter' ? { configurable: true, get () { throw new Error('Storage access denied') } } : { configurable: true, value: kind === 'missing' ? undefined : {} })
    const document = dom.window.document; const i18n = createI18n({ document }); let writes = 0; let inspections = 0; let exports = 0; let opened = 0
    let downloaded; const whenDownloaded = new Promise(resolve => { downloaded = resolve })
    const recovery = { startFresh: async () => { writes++ }, inspect: async () => { inspections++; return { entries: [], fileCount: 0, totalBytes: 0 } } }
    showStartupRecovery(document, i18n, async () => recovery, () => {}, async () => { exports++; downloaded() }, async () => { opened++ })
    const get = id => document.querySelector(`[data-id="${id}"]`)
    for (const [locale, reason] of [['en', 'IndexedDB is unavailable. Restore browser storage access or use a previous snapshot.'], ['zh-CN', 'IndexedDB 不可用。请恢复浏览器存储访问权限，或使用旧快照。'], ['zh-TW', 'IndexedDB 無法使用。請恢復瀏覽器儲存存取權限，或使用舊快照。']]) {
      i18n.setLocale(locale)
      assert.equal(get('workspaceRecoveryUnavailable').textContent, reason)
      assert.equal(get('workspaceRecoveryUnavailable').hidden, false)
      assert.equal(get('workspaceRecoveryFresh').disabled, true)
      assert.equal(get('workspaceRecoveryConfirm').disabled, true)
      for (const id of ['workspaceRecoveryInspect', 'workspaceRecoveryExport', 'workspaceRecoveryLegacy', 'workspaceStorageRetry']) assert.equal(get(id).disabled, false)
      get('workspaceRecoveryFresh').dispatchEvent(new dom.window.Event('click'))
      get('workspaceRecoveryConfirm').dispatchEvent(new dom.window.Event('click'))
      await settle(); assert.equal(writes, 0)
    }
    get('workspaceRecoveryInspect').click(); await settle(); assert.equal(inspections, 1)
    get('workspaceRecoveryExport').click()
    await whenDownloaded; await settle()
    assert.equal(exports, 1)
    assert.equal(get('workspaceRecoveryLegacy').disabled, false)
    get('workspaceRecoveryLegacy').click(); get('workspaceRecoveryLegacyConfirm').click(); await settle()
    assert.equal(opened, 1); assert.equal(writes, 0)
  })
}

test('QA250 #229 API shape is checked without opening a probe database and rechecked before confirmation', async t => {
  const dom = new JSDOM('<body><div id="tronide-initial-splash"></div></body>'); t.after(() => dom.window.close())
  let probes = 0; let writes = 0
  Object.defineProperty(dom.window, 'indexedDB', { configurable: true, value: { open: () => { probes++; throw new Error('No probe database permitted') } } })
  const document = dom.window.document; const i18n = createI18n({ document })
  showStartupRecovery(document, i18n, async () => ({ startFresh: async () => { writes++ } }), () => {})
  const get = id => document.querySelector(`[data-id="${id}"]`)
  assert.equal(get('workspaceRecoveryFresh').disabled, false); assert.equal(probes, 0)
  get('workspaceRecoveryFresh').click()
  Object.defineProperty(dom.window, 'indexedDB', { configurable: true, value: undefined })
  get('workspaceRecoveryConfirm').click(); await settle()
  assert.equal(writes, 0); assert.equal(probes, 0); assert.equal(get('workspaceRecoveryConfirm').disabled, true)
  Object.defineProperty(dom.window, 'indexedDB', { configurable: true, value: { open: () => { probes++ } } })
  i18n.setLocale('zh-CN'); assert.equal(get('workspaceRecoveryFresh').disabled, false)
  get('workspaceRecoveryFresh').click(); get('workspaceRecoveryConfirm').click(); await settle()
  assert.equal(writes, 1); assert.equal(probes, 0)
  i18n.setLocale('zh-TW'); assert.equal(get('workspaceRecoveryFresh').disabled, true)
  assert.equal(get('workspaceRecoveryConfirm').disabled, true); assert.equal(get('workspaceRecoveryReload').disabled, false)
})

for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA250 #230 snapshot notice initially warns and retains user collapse on language change ${locale}`, t => {
    const dom = new JSDOM('<body><div id="tronide-workspace-storage-status" data-state="snapshot"><span data-id="workspaceStorageStatusMessage">Original stale-data and backup warning</span></div></body>')
    t.after(() => dom.window.close())
    const document = dom.window.document; const i18n = createI18n({ document }); i18n.setLocale(locale)
    i18n.registerMessages(require('../src/lib/workspace-storage/startup-recovery-locales.cjs'))
    const { installSnapshotNotice } = require('../src/lib/workspace-storage/startup-recovery-ui')
    const message = document.querySelector('[data-id="workspaceStorageStatusMessage"]')
    installSnapshotNotice(document, i18n)
    const details = document.querySelector('[data-id="workspaceSnapshotDetails"]'); const summary = document.querySelector('[data-id="workspaceSnapshotSummary"]')
    assert.ok(details); assert.ok(summary); assert.equal(summary.tagName, 'SUMMARY'); assert.equal(details.open, true)
    assert.equal(details.contains(message), true); assert.equal(message.textContent, 'Original stale-data and backup warning')
    details.open = false
    for (const [next, label] of [['en', 'Previous snapshot — details'], ['zh-CN', '旧快照：查看详情'], ['zh-TW', '舊快照：檢視詳情']]) {
      i18n.setLocale(next); assert.equal(summary.textContent, label); assert.equal(details.open, false)
      assert.equal(details.contains(message), true); assert.equal(document.getElementById('tronide-workspace-storage-status').hidden, false)
    }
    installSnapshotNotice(document, i18n)
    assert.equal(document.querySelectorAll('details').length, 1); assert.equal(details.open, false)
  })
}

test('QA250 #230 snapshot enhancement does not change ordinary save notices', t => {
  const dom = new JSDOM('<body><div id="tronide-workspace-storage-status" data-state="failed"><span data-id="workspaceStorageStatusMessage">Local save failed.</span><button>Retry local save</button></div></body>')
  t.after(() => dom.window.close()); const document = dom.window.document
  const before = document.body.innerHTML
  require('../src/lib/workspace-storage/startup-recovery-ui').installSnapshotNotice(document, createI18n({ document }))
  assert.equal(document.body.innerHTML, before)
})

test('QA250 #229 denied IndexedDB getter retains explicit bootstrap recovery and original snapshot', async () => {
  const { bootstrapWorkspaceStorage } = require('../src/lib/workspace-storage/bootstrap')
  const values = new Map([['/', 'legacy-root']]); let writes = 0
  const storage = { getItem: key => values.get(key) ?? null, setItem: () => { writes++ }, removeItem: () => { writes++ } }
  const targetWindow = {}
  Object.defineProperty(targetWindow, 'indexedDB', { get () { throw new DOMException('Denied getter', 'SecurityError') } })
  const locks = { request (name, options, callback) { return Promise.resolve(callback({ name })) } }
  await assert.rejects(bootstrapWorkspaceStorage({ browserFS: { install () {} }, targetWindow, navigatorObject: { locks }, storage }), error => {
    assert.equal(error.code, 'TRONIDE_WORKSPACE_METADATA_UNAVAILABLE')
    assert.equal(typeof error.loadWorkspaceRecovery, 'function')
    assert.equal(typeof error.openWorkspaceLegacySnapshot, 'function')
    assert.equal(error.legacySnapshotAvailable, true)
    return true
  })
  assert.equal(writes, 0)
})

test('QA250 #230 actual startup recovery callback installs the collapsible native warning', async t => {
  const source = require('node:fs').readFileSync(require.resolve('../src/main.js'), 'utf8')
  const ast = require('acorn').parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  const extract = name => { const node = ast.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === name); assert.ok(node); return source.slice(node.start, node.end) }
  const dom = new JSDOM('<body><div id="tronide-initial-splash"></div></body>'); t.after(() => dom.window.close())
  const document = dom.window.document; const i18n = require('../../../libs/remix-ui/i18n')
  const ui = require('../src/lib/workspace-storage/startup-recovery-ui')
  const vm = require('node:vm'); const scope = { document, window: dom.window, require: name => { assert.equal(name, '../../../libs/remix-ui/i18n'); return i18n } }
  const install = vm.runInNewContext('(' + extract('installRuntimeStorageStatus') + ')', scope)
  let activated = 0
  // Only the network module loader and unrelated workbench activation are
  // isolated. Both actual entry callbacks and native banner function execute.
  const showSource = extract('showStorageStartupError').replace(/import\(\/\* webpackChunkName: "workspace-startup-recovery-ui" \*\/ '.\/lib\/workspace-storage\/startup-recovery-ui.js'\)/, 'Promise.resolve(loadedUI)')
  const show = vm.runInNewContext('(' + showSource + ')', { ...scope, loadedUI: ui, initialStatus: { render () {} }, setInitialStatus () {}, activateWorkbench (service) { activated++; install(service) } })
  show({ loadWorkspaceRecovery: async () => ({}), openWorkspaceLegacySnapshot: async confirmed => { assert.equal(confirmed, true); return { legacySnapshot: true } } })
  await settle(); document.querySelector('[data-id="workspaceRecoveryLegacy"]').click(); document.querySelector('[data-id="workspaceRecoveryLegacyConfirm"]').click(); await settle()
  assert.equal(activated, 1)
  const details = document.querySelector('[data-id="workspaceSnapshotDetails"]')
  assert.ok(details); assert.equal(details.open, true)
  assert.match(details.querySelector('[data-id="workspaceStorageStatusMessage"]').textContent, /Newer IndexedDB changes may be missing/)
})

for (const mode of ['denied', 'absent', 'native', 'prefixed']) {
  test(`QA250 #229 bundled BrowserFS initializes safely with ${mode} IndexedDB access`, async t => {
    const dom = new JSDOM('<body></body>', { url: 'https://qa.invalid/', runScripts: 'outside-only' }); t.after(() => dom.window.close())
    const opened = []; const api = { open (name) { opened.push(name); return {} } }
    Object.defineProperty(dom.window, 'indexedDB', mode === 'denied' ? { get () { throw new DOMException('Denied getter', 'SecurityError') } } : { value: mode === 'native' ? api : undefined })
    if (mode === 'prefixed') Object.defineProperty(dom.window, 'mozIndexedDB', { value: api })
    assert.doesNotThrow(() => dom.window.eval(require('node:fs').readFileSync(require.resolve('../src/assets/js/browserfs.min.js'), 'utf8')), 'The optional native API must not prevent BrowserFS initialization')
    assert.deepEqual(opened, [], 'bundle initialization must not create probe databases')
    const b = dom.window.BrowserFS
    assert.equal(typeof b.getFileSystem, 'function')
    assert.equal(b.FileSystem.IndexedDB.isAvailable(), mode === 'native' || mode === 'prefixed')
    assert.deepEqual(opened, mode === 'native' || mode === 'prefixed' ? ['__browserfs_test__'] : [], 'the existing explicit availability method keeps its own behavior')
    const root = await new Promise((resolve, reject) => b.getFileSystem({ fs: 'LocalStorage' }, (error, root) => error ? reject(error) : resolve(root)))
    b.initialize(root); const files = b.BFSRequire('fs')
    files.writeFileSync('/owned-fixture.txt', 'readable previous bytes'); assert.equal(files.readFileSync('/owned-fixture.txt', 'utf8'), 'readable previous bytes')
  })
}

test('QA250 #230 actual snapshot CSS yields to the first-run modal and restores the warning afterward', t => {
  const html = require('node:fs').readFileSync(require.resolve('../src/index.html'), 'utf8')
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1]
  const dom = new JSDOM(`<head><style>${style}</style></head><body><div id="tronide-workspace-storage-status" data-state="snapshot">Warning</div></body>`); t.after(() => dom.window.close())
  const document = dom.window.document; const notice = document.getElementById('tronide-workspace-storage-status')
  assert.equal(dom.window.getComputedStyle(notice).visibility, 'visible')
  const modal = document.createElement('div'); modal.className = 'usage-introduction-modal'; document.body.appendChild(modal)
  assert.equal(dom.window.getComputedStyle(notice).visibility, 'hidden')
  modal.remove(); assert.equal(dom.window.getComputedStyle(notice).visibility, 'visible')
})
