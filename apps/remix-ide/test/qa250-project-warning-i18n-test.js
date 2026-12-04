const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<html><body></body></html>', { url: 'https://qa.invalid/' })
global.window = dom.window; global.document = dom.window.document; Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: dom.window.navigator })
const { setLocale } = require('../../../libs/remix-ui/i18n')
require('../../../libs/remix-code-reader/src/services/tron-project-bundle-locales.cjs')
const workspaceBundleError = require('../src/app/ui/landing-page/workspace-bundle-error')
const message = 'This project bundle is incomplete; inspect missing and reproduction fields before attempting a local build.'
const expected = {
  en: message,
  'zh-CN': '此项目包不完整；尝试本地构建前，请检查缺少项和复现说明。',
  'zh-TW': '此專案套件不完整；嘗試本機建置前，請檢查缺少項目和重現說明。'
}
for (const [locale, translated] of Object.entries(expected)) {
  test(`QA250 #89 incomplete project warning renders and updates in ${locale}`, () => {
    setLocale('en')
    const node = workspaceBundleError(message)
    assert.equal(node.textContent, message)
    setLocale(locale)
    assert.equal(node.textContent, translated)
    const raw = 'Provider metadata: ' + message
    assert.equal(workspaceBundleError(raw).textContent, raw, 'only exact owned diagnostic is translated')
    setLocale('en')
    assert.equal(node.textContent, message)
  })
}

test('QA250 #89 project service loads its warning lazily and preserves the English validator API', () => {
  const code = `
    const assert = require('node:assert/strict')
    const i18n = require('./libs/remix-ui/i18n')
    const key = ${JSON.stringify(message)}
    i18n.setLocale('zh-CN')
    assert.equal(i18n.t(key), key, 'project-only copy does not load in the startup catalog')
    require('@babel/register')({ babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'] })
    const service = require('./libs/remix-code-reader/src/services/tron-project-bundle')
    const { createWorkspaceBundle } = require('./libs/remix-code-reader/src/services/tron-workspace-bundle')
    assert.equal(i18n.t(key), ${JSON.stringify(expected['zh-CN'])})
    const bundle = service.createTronProjectBundle({ workspace: createWorkspaceBundle({ workspaceName: 'public', files: { 'A.sol': '// public source' } }) })
    assert.ok(service.validateTronProjectBundle(bundle).warnings.includes(key))
  `
  require('node:child_process').execFileSync(process.execPath, ['-e', code], { cwd: path.resolve(__dirname, '../../..'), encoding: 'utf8', timeout: 15000 })
})
