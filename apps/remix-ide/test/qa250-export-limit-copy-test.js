'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { createRequire } = Module
const { pathToFileURL } = require('node:url')
const file = path.resolve(__dirname, '../src/app/files/workspace-source-export.js')
const req = createRequire(file)
const source = fs.readFileSync(file, 'utf8')
const loaded = new Module(file, module)
loaded.filename = file
loaded.paths = Module._nodeModulePaths(path.dirname(file))
loaded._compile(req('typescript').transpileModule(source, { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText, file)
const implementation = loaded.exports
const { createI18n } = req('../../../../../libs/remix-ui/i18n/runtime')
const { isUiError, uiErrorMessage } = req('../../../../../libs/remix-ui/i18n/messages')
const dictionaries = {
  'zh-CN': req('../../../../../libs/remix-ui/i18n/locales/zh-CN.json'),
  'zh-TW': req('../../../../../libs/remix-ui/i18n/locales/zh-TW.json')
}
const messages = {
  files: 'Workspace backup exceeds the 256-file limit. No backup was created.',
  depth: 'Workspace backup exceeds the maximum directory depth (12). No backup was created.'
}
test('QA250 cold export module loads through native Node import', async () => {
  const native = await import(pathToFileURL(file).href)
  assert.equal(typeof native.collectWorkspaceSource, 'function')
  assert.equal(typeof native.exportWorkspaceSource, 'function')
})
function fixture (kind, count) {
  const context = { workspace: 'limit-proof', generation: 1 }
  const fileContent = 'contract Public {}'
  const files = kind === 'files'
    ? Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${String(i).padStart(3, '0')}.sol`, fileContent]))
    : { [Array.from({ length: count }, (_, i) => `d${i}`).concat('public.sol').join('/')]: fileContent }
  let reads = 0
  const host = {
    openedFiles: {},
    _workspaceBundleName: () => context.workspace,
    _captureWorkspaceMutationContext: () => ({ ...context }),
    currentFile: () => Object.keys(files)[0],
    async _readdir (dir) {
      const prefix = dir === '/' ? '' : dir.replace(/^\//, '') + '/'
      const children = {}
      for (const name of Object.keys(files)) {
        if (!name.startsWith(prefix)) continue
        const parts = name.slice(prefix.length).split('/')
        children[prefix + parts[0]] = { isDirectory: parts.length > 1 }
      }
      return children
    },
    async _readFile (name) { reads++; assert.ok(Object.hasOwn(files, name)); return files[name] }
  }
  host._collectWorkspaceBundleFiles = (...args) => implementation.collectWorkspaceSource.call(host, ...args)
  return { host, files, reads: () => reads }
}
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  for (const [kind, limit] of [['files', 256], ['depth', 12]]) {
    for (const count of [limit - 1, limit, limit + 1]) {
      test(`QA250 owned export limit ${locale} ${kind}=${count}`, async () => {
        const i18n = createI18n({}, dictionaries); i18n.setLocale(locale)
        const h = fixture(kind, count)
        const before = JSON.stringify(h.files)
        if (count <= limit) {
          const bundle = await implementation.exportWorkspaceSource.call(h.host)
          assert.deepEqual(bundle.files, h.files)
          assert.equal(bundle.manifest.fileCount, kind === 'files' ? count : 1)
          assert.equal(h.reads(), kind === 'files' ? count : 1)
        } else {
          await assert.rejects(implementation.exportWorkspaceSource.call(h.host), error => {
            assert.equal(error.message, messages[kind])
            assert.equal(isUiError(error), true)
            assert.equal(i18n.t(uiErrorMessage(error)), locale === 'en' ? messages[kind] : dictionaries[locale][messages[kind]])
            return true
          })
          assert.equal(h.reads(), kind === 'files' ? 256 : 0)
        }
        assert.equal(JSON.stringify(h.files), before, 'export never writes the workspace')
      })
    }
  }
  test(`QA250 export limit keeps foreign error provenance ${locale}`, () => {
    const i18n = createI18n({}, dictionaries); i18n.setLocale(locale)
    for (const text of Object.values(messages)) {
      const external = new Error(text)
      assert.equal(isUiError(external), false)
      assert.equal(i18n.t(uiErrorMessage(external)), text)
    }
  })
}
for (const [kind, limit] of [['files', 256], ['depth', 12]]) {
  test(`QA250 metadata-only collection retains ${kind} limit and does not read files`, async () => {
    const h = fixture(kind, limit + 1)
    await assert.rejects(h.host._collectWorkspaceBundleFiles('/', undefined, 0, false), error => {
      assert.equal(error.message, messages[kind]); assert.equal(isUiError(error), true); return true
    })
    assert.equal(h.reads(), 0)
  })
}
