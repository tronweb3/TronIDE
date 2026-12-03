'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) global[key] = dom.window[key]
const { html: yo, i18nText } = require('../../../libs/remix-ui/i18n/dom')
const { uiMessage } = require('../../../libs/remix-ui/i18n')
const workspaceBundleError = require('../src/app/ui/landing-page/workspace-bundle-error')
const read = filename => fs.readFileSync(path.resolve(__dirname, '../../..', filename), 'utf8')
const bundle = {
  manifest: { workspaceName: 'qa251', fileCount: 1 },
  warnings: [{ path: 'excluded.txt', reason: 'credential-shaped content' }],
  safetyWarnings: [{ path: 'review.txt', reason: 'Unprefixed 32-byte value: check that it is not a private key before sharing.' }]
}
function evaluate (body, bindings) {
  // Execute the exact shipped consumer expression; browser I/O is not needed
  // to verify the warning heading/list after export or preview has succeeded.
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(bindings), body)(...Object.values(bindings))
}
test('QA251 #17 plain export notes keep the included-review heading distinct from exclusions', () => {
  const { workspaceExportNotes } = require('../src/lib/workspace-export-notes')
  assert.equal(workspaceExportNotes(bundle), 'Excluded files:\nexcluded.txt: credential-shaped content\nIncluded files to review:\nreview.txt: ' + bundle.safetyWarnings[0].reason)
  assert.equal(workspaceExportNotes({}), '')
})
test('QA251 #17 AI export summary and result retain included review warnings', () => {
  const source = read('libs/remix-code-reader/src/components/Chat/index.js')
  const start = source.indexOf('const skipped = Array.isArray(bundle.warnings)')
  const end = source.indexOf('\n      }\n      let path', start)
  assert.ok(start > 0 && end > start)
  const render = value => evaluate(source.slice(start, end), { bundle: value })
  const result = render(bundle)
  assert.equal(result.ok, true)
  assert.ok(result.summary.includes('Included 1 file(s) with ambiguous values requiring review: review.txt.'))
  assert.deepEqual(result.data.warnings, bundle.safetyWarnings)
  assert.deepEqual(result.data.skipped, bundle.warnings)
  assert.deepEqual(render({ ...bundle, safetyWarnings: [] }).data.warnings, [])
})
test('QA251 #17 encrypted backup warning rows distinguish included files from omitted files', () => {
  const source = read('apps/remix-ide/src/app/udapp/execution-tools-ui.js')
  const start = source.indexOf('const skipped = Array.isArray(bundle.warnings)')
  const end = source.indexOf('\n        if (skipped.length)', start)
  assert.ok(start > 0 && end > start)
  const omissions = document.createElement('ul')
  const render = value => evaluate(source.slice(start, end), { bundle: value, omissions, yo, i18nText })
  render(bundle)
  assert.equal(omissions.hidden, false)
  assert.equal(omissions.children.length, 2)
  assert.equal(omissions.children[1].textContent, 'Included files to review: review.txt — ' + bundle.safetyWarnings[0].reason)
  render({}); assert.equal(omissions.hidden, true); assert.equal(omissions.children.length, 0)
})
for (const kind of ['Workspace', 'Project']) {
  test('QA251 #17 ' + kind + ' import preview renders every warning', () => {
    const source = read('apps/remix-ide/src/app/ui/landing-page/landing-page.js')
    const ast = ts.createSourceFile('home.js', source, ts.ScriptTarget.Latest, true)
    const expressions = []
    function visit (node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'body' && node.initializer?.getText(ast).includes('data-id="landing' + kind + 'BundlePreview"')) expressions.push(node.initializer.getText(ast))
      ts.forEachChild(node, visit)
    }
    visit(ast); assert.equal(expressions.length, 1)
    const warning = 'Excluded QA-251.txt: credential-shaped content.'
    const preview = { ok: true, manifest: { workspaceName: 'qa251' }, files: [], warnings: [warning] }
    const bindings = { preview, yo, i18nText, uiMessage, workspaceBundleError, fileLines: [], conflictSelect: document.createElement('select'), fileCount: 0, artifactCount: 0, destinationSelect: document.createElement('select'), workspaceNameInput: document.createElement('input'), restoreArtifacts: document.createElement('input'), restoreComponents: document.createElement('input'), missing: [], reproduction: [], componentNames: [] }
    const render = () => evaluate('return (' + expressions[0] + ')', bindings)
    const warnings = render().querySelector('[data-id="landing' + kind + 'BundleWarnings"]')
    assert.ok(warnings, 'the preview must expose its warning list')
    assert.equal(warnings.textContent, warning)
    preview.warnings = []
    assert.equal(render().querySelector('[data-id="landing' + kind + 'BundleWarnings"]'), null)
  })
}
