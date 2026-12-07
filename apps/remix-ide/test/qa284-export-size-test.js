'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
const source = fs.readFileSync(native, 'utf8')
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { FileManager };', native)
const { FileManager } = harness.exports
const { createWorkspaceBundle, validateWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
const { workspaceExportUiMessage } = require('../src/lib/workspace-export-notes')
const { i18nText } = require('../../../libs/remix-ui/i18n/dom')
const i18n = require('../../../libs/remix-ui/i18n')
function fixture (content, buffer) {
  const manager = Object.create(FileManager.prototype)
  Object.assign(manager, {
    _workspaceBundleName: () => 'qa',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa', generation: 1 }),
    _withUserPermission: (_method, _message, action) => action(),
    _collectWorkspaceBundleFiles: async () => ({ files: { 'A.sol': 'contract A {}', 'docs/big.md': content }, skipped: [] }),
    openedFiles: buffer === undefined ? {} : { 'docs/big.md': true },
    editor: { get: () => buffer },
    currentFile: () => 'A.sol'
  })
  return manager
}
for (const mode of ['workspace', 'project']) {
  for (const size of [0, 1, 399999, 400000, 400001]) {
    test(`QA284 ${mode}: ${size} characters preserve legal files and report oversize omissions`, async () => {
      const manager = fixture('x'.repeat(size))
      const bundle = mode === 'workspace' ? await manager.exportWorkspaceBundle() : await manager.exportProjectBundle({ collectMetadata: false })
      const source = mode === 'workspace' ? bundle : bundle.source
      assert.equal(source.files['A.sol'], 'contract A {}')
      assert.equal(source.files['docs/big.md'], size > 400000 ? undefined : 'x'.repeat(size))
      assert.equal(validateWorkspaceBundle(source).ok, true)
      if (size > 400000) {
        assert.ok(bundle.warnings.some(w => w.path === 'docs/big.md'))
        const node = i18nText(workspaceExportUiMessage(bundle, 'Exported'))
        for (const locale of ['en', 'zh-CN', 'zh-TW']) {
          i18n.setLocale(locale)
          assert.ok(node.textContent.includes('docs/big.md'))
          assert.ok(node.textContent.includes({ en: 'exceeds the 400000-character limit', 'zh-CN': '超过 400000 字符上限', 'zh-TW': '超過 400000 字元上限' }[locale]))
        }
        i18n.setLocale('en')
        if (mode === 'project') assert.equal(bundle.manifest.completeness, 'incomplete')
      } else assert.equal(bundle.warnings.length, 0)
    })
  }
}
for (const [saved, buffer] of [[400000, 400001], [400001, 400000]]) {
  test(`QA284 final unsaved buffer ${buffer} rather than saved ${saved} controls export`, async () => {
    const bundle = await fixture('x'.repeat(saved), 'y'.repeat(buffer)).exportWorkspaceBundle()
    assert.equal(bundle.files['docs/big.md'], buffer > 400000 ? undefined : 'y'.repeat(buffer))
  })
}
for (const prefix of ['PRIVATE_KEY=' + 'ab'.repeat(32) + '\n', 'apiKey = getSecret();\n']) {
  test(`QA284 oversize ${prefix.slice(0, 10)} never escapes through the credential/review branch`, async () => {
    const bundle = await fixture(prefix + 'x'.repeat(400001)).exportWorkspaceBundle()
    assert.equal(bundle.files['docs/big.md'], undefined)
    assert.equal(bundle.warnings.length, 1)
    assert.equal(bundle.safetyWarnings.length, 0)
  })
}
test('QA284 creation and import validation still reject oversize bundles', () => {
  assert.throws(() => createWorkspaceBundle({ workspaceName: 'qa', files: { 'a.txt': 'x'.repeat(400001) } }), /400000-character limit/)
  const bundle = JSON.parse(JSON.stringify(createWorkspaceBundle({ workspaceName: 'qa', files: { 'a.txt': 'x' } })))
  bundle.files['a.txt'] = 'x'.repeat(400001)
  assert.equal(validateWorkspaceBundle(bundle).ok, false)
})
