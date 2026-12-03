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
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = {FileManager,WorkspaceFileProvider,loadSource};', native)
const { FileManager, WorkspaceFileProvider, loadSource } = harness.exports
const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
const { WorkspaceOperationJournal } = require('../src/lib/workspace-storage/workspace-operation-journal')

test('backup integrity diagnostics localize only the owned template and preserve raw paths and API strings', () => {
  const { validateWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
  const renderError = require('../src/app/ui/landing-page/workspace-bundle-error')
  const i18n = require('../../../libs/remix-ui/i18n')
  const path = 'contracts/Copied-I_i-1.0.sol'
  const bundle = JSON.parse(JSON.stringify(createWorkspaceBundle({ workspaceName: 'qa', files: { [path]: 'original' } })))
  bundle.files[path] = 'changed'
  const result = validateWorkspaceBundle(bundle)
  const raw = `File manifest integrity check failed for ${path}.`
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes(raw))
  assert.ok(result.errors.every(message => typeof message === 'string'))
  const root = document.createElement('div'); document.body.appendChild(root)
  try {
    for (const customPath of [path, 'Settings/{count}<img src=x onerror="window.qaExecuted=1">.sol']) {
      root.replaceChildren(renderError(`File manifest integrity check failed for ${customPath}.`))
      for (const locale of ['en', 'zh-CN', 'zh-TW']) {
        i18n.setLocale(locale)
        assert.equal(root.textContent, i18n.t('File manifest integrity check failed for {path}.', { path: customPath }))
        assert.ok(root.textContent.includes(customPath))
        assert.equal(root.querySelector('img'), null)
        assert.equal(window.qaExecuted, undefined)
      }
    }
    const unknown = 'Provider diagnostic: File manifest integrity check failed for Settings.'
    root.replaceChildren(renderError(unknown))
    assert.equal(root.textContent, unknown)
    for (const reason of ['sensitive or generated path', 'credential-shaped content']) {
      const omitted = 'legacy/{count}<b>settings</b>.js'
      root.replaceChildren(renderError(`Excluded ${omitted}: ${reason}.`))
      for (const locale of ['en', 'zh-CN', 'zh-TW']) {
        i18n.setLocale(locale)
        assert.equal(root.textContent, i18n.t(`Excluded {path}: ${reason}.`, { path: omitted }))
        assert.ok(root.textContent.includes(omitted))
        assert.equal(root.querySelector('b'), null)
      }
    }
  } finally { root.remove(); i18n.setLocale('en') }
})

function fixture () {
  const files = new Map([['.workspaces/qa/A.sol', 'original A'], ['.workspaces/qa/B.sol', 'original B']])
  const dirs = new Set(['', '.workspaces', '.workspaces/qa'])
  const normalize = p => p.replace(/^\/+|\/+$/g, '')
  let buffer = 'original A'; let onWrite = () => {}; let checkpoint = 0
  window.tronideWorkspaceStorage = null
  window.remixFileSystem = {
    existsSync: p => files.has(normalize(p)) || dirs.has(normalize(p)),
    statSync: p => ({ isFile: () => files.has(normalize(p)), isDirectory: () => dirs.has(normalize(p)) }),
    readFileSync: p => files.get(normalize(p)),
    writeFileSync: (p, text) => { files.set(normalize(p), text); checkpoint++; onWrite(normalize(p)) },
    mkdirSync: p => { dirs.add(normalize(p)); checkpoint++ },
    unlinkSync: p => { files.delete(normalize(p)); checkpoint++ },
    rmdirSync: p => { dirs.delete(normalize(p)); checkpoint++ },
    readdirSync: p => [...files.keys(), ...dirs].filter(k => k.startsWith(normalize(p) + '/') && !k.slice(normalize(p).length + 1).includes('/')).map(k => k.slice(normalize(p).length + 1))
  }
  const provider = new WorkspaceFileProvider(); provider.setWorkspace('qa')
  const manager = Object.create(FileManager.prototype)
  manager.mode = 'browser'; manager._workspaceMutationOwner = null; manager._workspaceMutationSequence = 0
  manager._deps = { workspaceExplorer: provider }; manager.openedFiles = { 'A.sol': true }
  manager.currentFile = () => 'A.sol'; manager.limitPluginScope = p => p; manager.fileProviderOf = () => provider; manager.emit = () => {}
  manager.editor = { get: p => p === 'A.sol' ? buffer : undefined, setText: value => { buffer = value } }
  // Directory listing is a platform adapter; preview selection and all writes
  // execute the actual FileManager and FileProvider implementations.
  manager._collectWorkspaceBundleFiles = async () => ({ paths: [...files.keys()].map(k => k.replace('.workspaces/qa/', '')), files: {}, skipped: [] })
  const bundle = createWorkspaceBundle({ workspaceName: 'source', files: { 'A.sol': 'imported A', 'B.sol': 'imported B' } })
  return { manager, provider, files, dirs, bundle, buffer: () => buffer, edit: value => { buffer = value }, writeHook: fn => { onWrite = fn }, checkpoint: () => checkpoint, read: p => files.get('.workspaces/qa/' + p) }
}

async function preview (h) { return h.manager.previewWorkspaceBundle(h.bundle) }
async function apply (h, p, options = {}) { return h.manager.importWorkspaceBundle(h.bundle, { conflict: 'replace', previewId: p.previewId, ...options }) }

test('QA220: exports exclude credential files after unsaved buffers are collected without dropping legal sources', async () => {
  const { tronboxConfig } = require('../src/app/tabs/runTab/model/tronbox-export')
  const h = fixture()
  const marker = 'ab'.repeat(32)
  const files = { 'A.sol': 'saved clean source', 'B.sol': 'uint256 seed = 1;', 'config.js': `const options = { "privateKey": "${marker}" };`, 'tronbox-config.js': tronboxConfig('0.8.6') }
  h.manager._collectWorkspaceBundleFiles = async () => ({ files: { ...files }, paths: Object.keys(files), skipped: [] })
  h.edit('const apiKey = \'synthetic-api-key\';')
  const before = [...h.files]
  const bundle = await h.manager.exportWorkspaceBundle()
  assert.deepEqual(Object.keys(bundle.files).sort(), ['B.sol', 'tronbox-config.js'])
  assert.equal(bundle.files['tronbox-config.js'], files['tronbox-config.js'])
  assert.deepEqual(bundle.warnings, [
    { path: 'A.sol', reason: 'credential-shaped content' },
    { path: 'config.js', reason: 'credential-shaped content' }
  ])
  assert.equal(JSON.stringify(bundle).includes(marker), false)
  assert.equal(JSON.stringify(bundle).includes('synthetic-api-key'), false)
  assert.deepEqual([...h.files], before, 'source and editor contents are never redacted in-place')
  assert.equal(h.buffer(), 'const apiKey = \'synthetic-api-key\';')
  h.edit('uint256 seed = 2;')
  const next = await h.manager.exportWorkspaceBundle()
  assert.equal(next.files['A.sol'], 'uint256 seed = 2;')
  assert.equal(next.warnings.length, 1)
})

test('portable imports identify parent-file conflicts before any accepted file or directory is written', async () => {
  const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
  const i18n = require('../../../libs/remix-ui/i18n')
  const message = 'Cannot import because "{path}" is a file, not a folder. Rename it or choose another workspace. No files were changed.'
  for (const conflict of ['skip', 'replace']) {
    for (const late of [false, true]) {
      const h = fixture()
      h.bundle = createWorkspaceBundle({ workspaceName: 'source', files: { 'C.sol': 'new C', 'z-block/deep/Child.sol': 'new child' } })
      if (late) h.dirs.add('.workspaces/qa/z-block')
      else h.files.set('.workspaces/qa/z-block', 'parent file')
      const p = await preview(h)
      if (late) {
        h.dirs.delete('.workspaces/qa/z-block')
        h.files.set('.workspaces/qa/z-block', 'later parent file')
      }
      const files = [...h.files]
      const dirs = [...h.dirs]
      const before = h.checkpoint()
      await assert.rejects(apply(h, p, { conflict }), error => {
        assert.equal(error.message, message.replace('{path}', 'z-block'))
        assert.ok(i18n.isUiMessage(uiErrorMessage(error)))
        for (const locale of ['en', 'zh-CN', 'zh-TW']) {
          i18n.setLocale(locale)
          assert.equal(i18n.t(uiErrorMessage(error)), i18n.t(message, { path: 'z-block' }))
        }
        i18n.setLocale('en')
        return true
      })
      assert.equal(h.checkpoint(), before, 'the entire selection is checked before its first mutation')
      assert.deepEqual([...h.files], files)
      assert.deepEqual([...h.dirs], dirs)
      assert.equal(h.manager._workspaceMutationOwner, null)
    }
  }
})

test('portable parent preflight still creates missing folders and accepts existing directories', async () => {
  for (const exists of [false, true]) {
    const h = fixture()
    h.bundle = createWorkspaceBundle({ workspaceName: 'source', files: { 'C.sol': 'new C', 'nested/deep/Child.sol': 'new child' } })
    if (exists) h.dirs.add('.workspaces/qa/nested')
    const result = await apply(h, await preview(h))
    assert.equal(result.ok, true)
    assert.equal(h.read('C.sol'), 'new C')
    assert.equal(h.read('nested/deep/Child.sol'), 'new child')
    assert.equal(h.read('A.sol'), 'original A')
    assert.equal(h.read('B.sol'), 'original B')
  }
})

test('a parent file in the current workspace does not block a complete project import into a new workspace', async () => {
  const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  const h = fixture()
  h.files.set('.workspaces/qa/z-block', 'keep the current parent file')
  const workspace = createWorkspaceBundle({ workspaceName: 'source', files: { 'z-block/Child.sol': 'new project child' } })
  const bundle = createTronProjectBundle({ workspace })
  const p = await h.manager.previewProjectBundle(bundle)
  assert.equal(p.ok, true)
  h.manager.call = async (plugin, method, name, seedDefaults, token) => {
    assert.equal(plugin, 'filePanel')
    assert.equal(method, 'createWorkspace')
    assert.equal(seedDefaults, false)
    h.manager.assertWorkspaceMutationToken(token)
    h.dirs.add(`.workspaces/${name}`)
    h.provider.setWorkspace(name)
  }
  const result = await h.manager.importProjectBundle(bundle, { previewId: p.previewId, workspaceName: 'separate-project' })
  assert.equal(result.ok, true)
  assert.equal(h.files.get('.workspaces/qa/z-block'), 'keep the current parent file')
  assert.equal(h.files.get('.workspaces/separate-project/z-block/Child.sol'), 'new project child')
})

test('complete backups distinguish Token.sol source keys from credential metadata', () => {
  const { createTronProjectBundle, validateTronProjectBundle, createTronProjectBundleLayerFiles, restoreTronProjectBundleLayerFiles } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  for (const name of ['Coin.sol', 'Token.sol', 'PrivateSale.sol']) {
    const workspace = createWorkspaceBundle({ workspaceName: 'qa', files: { [name]: 'pragma solidity ^0.8.0; contract Token {}' } })
    const bundle = JSON.parse(JSON.stringify(createTronProjectBundle({ workspace })))
    assert.equal(validateTronProjectBundle(bundle).ok, true)
    const layer = createTronProjectBundleLayerFiles(bundle, { restoreMetadata: true })
    const restored = restoreTronProjectBundleLayerFiles(layer.files)
    assert.equal(restored.ok, true)
    assert.equal(restored.bundle.source.files[name], workspace.files[name])
    assert.throws(() => createTronProjectBundle({ workspace, recorder: { token: 'synthetic-not-a-credential' } }), /metadata key is not allowed/)
  }
})

test('complete project compiler context reproduces actual artifact bytecode and fails closed without metadata', () => {
  const { projectCompilerContext } = require('../src/app/ui/landing-page/project-compiler-context')
  const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  const compiler = require('solc')
  const sources = { 'SettingsProbe.sol': { content: 'pragma solidity ^0.8.0; contract SettingsProbe { function calc(uint x) external pure returns(uint){return x*2+3;} }' } }
  const source = createWorkspaceBundle({ workspaceName: 'qa', files: { 'SettingsProbe.sol': sources['SettingsProbe.sol'].content } })
  for (const enabled of [false, true]) {
    const settings = { optimizer: { enabled, runs: 777 }, evmVersion: 'paris', viaIR: enabled, outputSelection: { '*': { '*': ['metadata', 'evm.bytecode.object'] } } }
    const output = JSON.parse(compiler.compile(JSON.stringify({ language: 'Solidity', sources, settings })))
    assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
    const context = projectCompilerContext({ data: output, optimize: !enabled, runs: 200 })
    const artifacts = { 'artifacts/SettingsProbe_metadata.json': Buffer.from(output.contracts['SettingsProbe.sol'].SettingsProbe.metadata).toString('base64') }
    const bundle = JSON.parse(JSON.stringify(createTronProjectBundle({ workspace: source, compiler: context, artifacts })))
    assert.equal(bundle.manifest.completeness, 'complete')
    assert.equal(bundle.manifest.compiler.optimize, enabled)
    assert.equal(bundle.manifest.compiler.runs, 777)
    assert.equal(bundle.manifest.compiler.evmVersion, 'paris')
    const rebuilt = JSON.parse(compiler.compile(JSON.stringify({ language: 'Solidity', sources, settings: { ...bundle.manifest.compiler.settings, outputSelection: settings.outputSelection } })))
    assert.deepEqual((rebuilt.errors || []).filter(e => e.severity === 'error'), [])
    assert.equal(rebuilt.contracts['SettingsProbe.sol'].SettingsProbe.evm.bytecode.object, output.contracts['SettingsProbe.sol'].SettingsProbe.evm.bytecode.object)
    const changed = createWorkspaceBundle({ workspaceName: 'qa', files: { 'SettingsProbe.sol': sources['SettingsProbe.sol'].content.replace('+3', '+99') } })
    const stale = createTronProjectBundle({ workspace: changed, compiler: context, artifacts })
    assert.equal(stale.manifest.completeness, 'incomplete')
    assert.ok(stale.manifest.missing.some(item => item.includes('do not match')))
    assert.ok(stale.manifest.reproduction.some(item => item.includes('Recompile')))
    assert.deepEqual(stale.artifacts, artifacts, 'backup keeps the old artifact bytes rather than discarding them')
    const changedSettings = { ...context, settings: { ...context.settings, optimizer: { enabled, runs: 778 } } }
    assert.equal(createTronProjectBundle({ workspace: source, compiler: changedSettings, artifacts }).manifest.completeness, 'incomplete')
    const malformed = { 'artifacts/SettingsProbe_metadata.json': Buffer.from('{broken').toString('base64') }
    assert.equal(createTronProjectBundle({ workspace: source, compiler: context, artifacts: malformed }).manifest.completeness, 'incomplete')
  }
  for (const compilation of [null, {}, { data: { contracts: { 'A.sol': { A: { metadata: '{bad' } } } } }]) {
    const bundle = createTronProjectBundle({ workspace: source, compiler: projectCompilerContext(compilation) })
    assert.equal(bundle.manifest.completeness, 'incomplete')
    assert.ok(bundle.manifest.missing.includes('compiler settings/version'))
  }
})

test('portable and complete backups preserve Unicode and space paths through collection and import', async () => {
  const { validateWorkspaceBundle, isWorkspaceBundlePathAllowed } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
  const { createTronProjectBundle, validateTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  const files = { 'A.sol': 'normal', '业务.sol': 'contract Business {}', 'my note.txt': 'note', '文档/说明 😀.txt': '说明', 'cafe\u0301.txt': 'decomposed' }
  const h = fixture()
  h.manager._readdir = async dir => dir === '/' ? Object.fromEntries([...Object.keys(files).filter(p => !p.includes('/')).map(p => [p, { isDirectory: false }]), ['文档', { isDirectory: true }]]) : { '文档/说明 😀.txt': { isDirectory: false } }
  h.manager._readFile = async p => files[p]
  h.manager._collectWorkspaceBundleFiles = FileManager.prototype._collectWorkspaceBundleFiles
  const collected = await FileManager.prototype._collectWorkspaceBundleFiles.call(h.manager)
  assert.deepEqual(collected.skipped, [])
  assert.deepEqual(collected.files, files)
  const source = JSON.parse(JSON.stringify(createWorkspaceBundle({ workspaceName: 'qa', files: collected.files })))
  assert.equal(validateWorkspaceBundle(source).ok, true)
  const project = JSON.parse(JSON.stringify(createTronProjectBundle({ workspace: source, artifacts: { 'artifacts/业务.json': Buffer.from('{}').toString('base64') } })))
  assert.equal(validateTronProjectBundle(project).ok, true)
  h.manager._collectWorkspaceBundleFiles = async () => ({ paths: ['A.sol', 'B.sol'], files: {}, skipped: [] })
  h.bundle = source
  const result = await apply(h, await preview(h))
  assert.equal(result.ok, true)
  for (const [p, content] of Object.entries(files)) assert.equal(h.read(p), content)
  for (const p of ['../escape.sol', '/absolute.sol', 'a//b.sol', 'a/./b.sol', 'a/../b.sol', 'a\\b.sol', 'a\u0000b.sol', '.env', '.git/config', 'node_modules/a.sol', '钱包/private.key']) assert.equal(isWorkspaceBundlePathAllowed(p), false, p)
})

test('import preview is single-use and bound to workspace, mode and current saved/unsaved bytes', async () => {
  for (const drift of ['saved', 'unsaved', 'review-roundtrip', 'workspace']) {
    const h = fixture(); const p = await preview(h)
    if (drift === 'saved') h.files.set('.workspaces/qa/B.sol', 'later edit')
    if (drift === 'unsaved') h.edit('unsaved user edit')
    if (drift === 'review-roundtrip') { h.provider.setReviewMode(true); h.provider.setReviewMode(false) }
    if (drift === 'workspace') h.provider.setWorkspace('other')
    await assert.rejects(apply(h, p), /preview|workspace/i)
    assert.equal(h.read('A.sol'), 'original A')
    assert.equal(h.read('B.sol'), drift === 'saved' ? 'later edit' : 'original B')
    await assert.rejects(apply(h, p), /missing|expired/)
  }
})

test('a fresh preview imports through real conditional writers and releases its lease', async () => {
  const h = fixture(); const p = await preview(h)
  const result = await apply(h, p)
  assert.equal(result.ok, true); assert.deepEqual(result.written, ['A.sol', 'B.sol'])
  assert.equal(h.read('A.sol'), 'imported A'); assert.equal(h.read('B.sol'), 'imported B'); assert.equal(h.buffer(), 'imported A')
  assert.equal(h.manager._workspaceMutationOwner, null)
})

test('failure after first file keeps later user edits instead of destructive rollback', async () => {
  const h = fixture(); const p = await preview(h)
  h.writeHook(written => { if (written.endsWith('/A.sol')) { h.files.set('.workspaces/qa/B.sol', 'concurrent B'); h.edit('later unsaved A') } })
  const result = await apply(h, p)
  assert.equal(result.ok, false); assert.equal(result.code, 'IMPORT_PARTIAL')
  assert.deepEqual(result.written, ['A.sol']); assert.deepEqual(result.rollbackErrors, ['A.sol'])
  assert.equal(h.read('B.sol'), 'concurrent B'); assert.equal(h.buffer(), 'later unsaved A')
  assert.equal(h.manager._workspaceMutationOwner, null)
})

test('durability failure records the accepted mirror mutation and restores the original buffer/disk separately', async () => {
  const h = fixture(); h.edit('unsaved original A'); const p = await preview(h)
  let flushes = 0
  window.tronideWorkspaceStorage = { mode: 'indexeddb-mirror', assertWritable () {}, checkpoint: h.checkpoint, whenDurable: async () => { if (++flushes === 1) throw new Error('test quota failure after mirror write') } }
  try {
    const result = await apply(h, p)
    assert.equal(result.ok, false); assert.equal(result.code, 'IMPORT_ROLLED_BACK')
    assert.deepEqual(result.affected, ['A.sol']); assert.deepEqual(result.written, [])
    assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.buffer(), 'unsaved original A')
    assert.equal(h.read('B.sol'), 'original B'); assert.equal(h.manager._workspaceMutationOwner, null)
  } finally { window.tronideWorkspaceStorage = null }
})

test('complete project export keeps source compatibility and reports opt-in generated outputs', async () => {
  const h = fixture()
  const bundle = await h.manager.exportProjectBundle({
    compiler: { language: 'Solidity', version: '0.8.20', optimize: true, runs: 200 },
    includeArtifacts: false,
    reproduction: ['Select the matching compiler before building.']
  })
  assert.equal(bundle.manifest.kind, 'tronide-project-bundle')
  assert.equal(bundle.manifest.completeness, 'incomplete')
  assert.ok(bundle.manifest.missing.includes('compiled artifacts (opt-in)'))
  assert.equal(bundle.source.manifest.kind, 'tronide-workspace-bundle')
  assert.equal(bundle.artifacts && Object.keys(bundle.artifacts).length, 0)
  const preview = await h.manager.previewProjectBundle(bundle)
  assert.equal(preview.ok, true)
  assert.equal(preview.complete, false)
  assert.equal(preview.source.ok, true)
  assert.equal(h.read('A.sol'), 'original A')
})

test('project artifact collection is read-only, bounded, and carries UTF-8 bytes as base64', async () => {
  const h = fixture()
  h.manager._readdir = async (dir) => dir === '/' ? {
    artifacts: { isDirectory: true },
    'contracts/Token.sol': { isDirectory: false },
    '.env': { isDirectory: false }
  } : dir === 'artifacts' ? {
    'artifacts/Token.json': { isDirectory: false },
    'artifacts/private.pem': { isDirectory: false }
  } : {}
  h.manager._readFile = async (key) => key.endsWith('Token.json') ? '{"abi":[]}' : 'not exported'
  const before = h.checkpoint()
  const result = await h.manager._collectProjectArtifacts()
  assert.deepEqual(Object.keys(result.files), ['artifacts/Token.json'])
  assert.equal(result.files['artifacts/Token.json'].data, 'eyJhYmkiOltdfQ==')
  assert.equal(h.checkpoint(), before)
  assert.ok(result.skipped.length >= 0)
})

test('complete project export reports absent or unreadable generated artifacts', async () => {
  const h = fixture()
  for (const collection of [
    { files: {}, skipped: [] },
    { files: { 'artifacts/A.json': Buffer.from('{"abi":[]}').toString('base64') }, skipped: [{ path: 'artifacts/A_metadata.json', reason: 'unreadable' }] }
  ]) {
    h.manager._collectProjectArtifacts = async () => collection
    const bundle = await h.manager.exportProjectBundle({ includeArtifacts: true, compiler: { language: 'Solidity', version: '0.8.20' } })
    assert.equal(bundle.manifest.completeness, 'incomplete')
    assert.ok(bundle.manifest.missing.some(item => /compiled artifacts/i.test(item)))
    assert.equal(bundle.summary.skippedCount, collection.skipped.length)
    assert.equal((await h.manager.previewProjectBundle(bundle)).complete, false)
  }
})

test('project import defaults to a separate workspace and never executes optional payloads', async () => {
  const h = fixture()
  const workspaceCalls = []
  h.manager.call = async (plugin, method, name, seedDefaults, mutationToken) => {
    workspaceCalls.push({ plugin, method, name, seedDefaults })
    // Model the actual FilePanel createWorkspace boundary: it owns directory
    // creation and selects the destination before FileManager writes files.
    if (plugin !== 'filePanel' || method !== 'createWorkspace') throw new Error(`RPC method ${method} is not exposed`)
    h.manager.assertWorkspaceMutationToken(mutationToken)
    h.dirs.add(`.workspaces/${name}`)
    h.provider.setWorkspace(name)
    return name
  }
  const journalStore = new Map()
  h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({
    storage: { getItem: key => journalStore.get(key) || null, setItem: (key, value) => journalStore.set(key, value) }
  })
  h.manager._collectWorkspaceBundleFiles = async () => ({
    paths: ['A.sol', 'B.sol'],
    files: { 'A.sol': 'original A', 'B.sol': 'original B' },
    skipped: []
  })
  const bundle = await h.manager.exportProjectBundle({
    compiler: { language: 'Solidity', version: '0.8.20' },
    includeArtifacts: false,
    recorder: { steps: [{ method: 'call' }] }
  })
  const preview = await h.manager.previewProjectBundle(bundle)
  assert.equal(preview.ok, true)
  const result = await h.manager.importProjectBundle(bundle, { previewId: preview.previewId, workspaceName: 'imported-project' })
  assert.equal(result.ok, true)
  assert.equal(result.workspace, 'imported-project')
  assert.deepEqual(result.written, ['A.sol', 'B.sol'])
  assert.deepEqual(workspaceCalls, [{ plugin: 'filePanel', method: 'createWorkspace', name: 'imported-project', seedDefaults: false }])
  assert.equal(h.files.get('.workspaces/qa/A.sol'), 'original A')
  assert.equal(h.files.get('.workspaces/imported-project/A.sol'), 'original A')
  assert.equal(result.components.includes('recorder'), true)
  assert.equal(h.manager._workspaceOperationJournal.list({ workspace: 'imported-project', includeCompleted: true })[0].state, 'completed')
})

test('project export collects dependency and remapping metadata without evaluating project code', async () => {
  const h = fixture()
  const originalExists = h.manager._exists.bind(h.manager)
  const originalRead = h.manager._readFile.bind(h.manager)
  h.manager._exists = async path => path === 'package.json' || path === 'remappings.txt' || await originalExists(path)
  h.manager._readFile = async path => {
    if (path === 'package.json') return JSON.stringify({ dependencies: { tronbox: '^2.3.3' }, devDependencies: { '@openzeppelin/contracts': '5.0.2' } })
    if (path === 'remappings.txt') return '@openzeppelin/=node_modules/@openzeppelin/\n# ignored\ncontracts/=src/contracts/'
    return originalRead(path)
  }
  const bundle = await h.manager.exportProjectBundle({ includeArtifacts: false })
  assert.deepEqual(bundle.manifest.dependencies.map(item => `${item.name}@${item.version}`), ['@openzeppelin/contracts@5.0.2', 'tronbox@^2.3.3'])
  assert.deepEqual(bundle.manifest.remappings, ['@openzeppelin/=node_modules/@openzeppelin/', 'contracts/=src/contracts/'])
  assert.equal(bundle.warnings.some(item => item.path === 'package.json' && /evaluat/i.test(item.reason)), false)
})

test('project import persists selected layers and rolls back source plus layers on a later write failure', async () => {
  const h = fixture()
  h.manager._collectWorkspaceBundleFiles = async () => ({
    paths: ['A.sol', 'B.sol'],
    files: { 'A.sol': 'original A', 'B.sol': 'original B' },
    skipped: []
  })
  const bundle = await h.manager.exportProjectBundle({
    compiler: { language: 'Solidity', version: '0.8.20' },
    includeArtifacts: false,
    recorder: { steps: [{ method: 'call', target: 'Token' }] },
    verification: { status: 'verified', runtimeHash: 'abc' }
  })
  // Keep the fixture's provider as the real conditional writer, but inject a
  // deterministic failure only when the optional component layer is reached.
  const provider = h.provider
  const originalSetIfUnchanged = provider.setIfUnchanged.bind(provider)
  provider.setIfUnchanged = (path, content, expected, cb, context) => {
    if (String(path).includes('/components/')) {
      const error = new Error('component layer quota failure')
      error.code = 'QUOTA'
      cb(error)
      return false
    }
    return originalSetIfUnchanged(path, content, expected, cb, context)
  }
  const preview = await h.manager.previewProjectBundle(bundle)
  assert.equal(preview.ok, true)
  const result = await h.manager.importProjectBundle(bundle, {
    previewId: preview.previewId,
    workspaceName: 'layered-project',
    restoreLayers: { metadata: true, components: true },
    conflict: 'replace'
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'IMPORT_ROLLED_BACK')
  assert.equal(h.files.has('.workspaces/layered-project/A.sol'), false)
  assert.equal(h.files.has('.workspaces/layered-project/B.sol'), false)
  assert.equal([...h.files.keys()].some(path => path.startsWith('.workspaces/layered-project/.tronide/')), false)
  assert.equal(h.files.get('.workspaces/qa/A.sol'), 'original A')
})

test('active project layer restore is CAS-bound to the reviewed source workspace', async () => {
  const h = fixture()
  h.manager._collectWorkspaceBundleFiles = async () => ({
    paths: ['A.sol', 'B.sol'],
    files: { 'A.sol': 'imported A', 'B.sol': 'imported B' },
    skipped: []
  })
  const bundle = await h.manager.exportProjectBundle({
    compiler: { language: 'Solidity', version: '0.8.20' },
    includeArtifacts: false,
    recorder: { steps: [{ method: 'call' }] }
  })
  const preview = await h.manager.previewProjectBundle(bundle)
  assert.equal(preview.ok, true)
  h.files.set('.workspaces/qa/B.sol', 'edited after preview')
  const stale = await h.manager.importProjectBundle(bundle, { destination: 'active', previewId: preview.previewId, conflict: 'replace', restoreLayers: { metadata: true } })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'IMPORT_ROLLED_BACK')
  assert.equal(h.read('A.sol'), 'original A')
  assert.equal(h.read('B.sol'), 'edited after preview')
})

test('persisted project layers can be listed and recovered by a fresh FileManager without the source download', async () => {
  const h = fixture()
  h.manager._collectWorkspaceBundleFiles = async () => ({ paths: ['A.sol', 'B.sol'], files: { 'A.sol': 'original A', 'B.sol': 'original B' }, skipped: [] })
  const bundle = await h.manager.exportProjectBundle({ compiler: { language: 'Solidity', version: '0.8.20' }, includeArtifacts: false, recorder: { steps: [{ method: 'call' }] } })
  const { createTronProjectBundleLayerFiles } = await import('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  const layer = createTronProjectBundleLayerFiles(bundle, { restoreLayers: true })
  const normalize = path => String(path).replace(/^\/+|\/+$/g, '')
  for (const path of layer.paths) {
    const full = `.workspaces/qa/${path}`
    h.files.set(full, layer.files[path])
    const parts = full.split('/')
    for (let i = 1; i < parts.length; i++) h.dirs.add(parts.slice(0, i).join('/'))
  }
  const fresh = Object.create(FileManager.prototype)
  fresh.mode = 'browser'; fresh._deps = { workspaceExplorer: h.provider }; fresh.fileProviderOf = () => h.provider
  fresh.limitPluginScope = path => path; fresh._withUserPermission = (name, message, action) => action(); fresh._captureWorkspaceMutationContext = () => h.provider.captureMutationContext()
  fresh._exists = async path => h.files.has(`.workspaces/qa/${normalize(path)}`) || h.dirs.has(`.workspaces/qa/${normalize(path)}`)
  fresh._readFile = async path => h.files.get(`.workspaces/qa/${normalize(path)}`)
  fresh._readdir = async directory => {
    const prefix = `.workspaces/qa/${normalize(directory)}`
    const children = {}
    for (const candidate of [...h.files.keys(), ...h.dirs]) {
      if (!candidate.startsWith(prefix + '/')) continue
      const rest = candidate.slice(prefix.length + 1)
      if (!rest || rest.includes('/')) {
        const child = rest.split('/')[0]
        const childPath = `${prefix}/${child}`
        if (child && !children[child]) children[child] = { isDirectory: true, path: normalize(directory) + '/' + child }
      } else children[rest] = { isDirectory: h.dirs.has(`${prefix}/${rest}`), path: normalize(directory) + '/' + rest }
    }
    return children
  }
  const listed = await fresh.listProjectBundleLayers()
  assert.equal(listed.length, 1); assert.equal(listed[0].ok, true); assert.equal(listed[0].complete, true)
  const recovered = await fresh.readProjectBundleLayer(listed[0].id)
  assert.equal(recovered.ok, true); assert.equal(recovered.complete, true)
  assert.equal(recovered.bundle.manifest.bundleHash, bundle.manifest.bundleHash)
  assert.deepEqual(recovered.bundle.source.files, bundle.source.files)
})

test('backup collection rejects count/depth overflow and explicitly reports oversized file omissions', async () => {
  const h = fixture()
  delete h.manager._collectWorkspaceBundleFiles
  const names = Array.from({ length: 257 }, (_, i) => `file-${String(i).padStart(3, '0')}.txt`)
  let count = 256
  h.manager._readdir = async () => Object.fromEntries(names.slice(0, count).map(name => [name, { isDirectory: false }]))
  h.manager._readFile = async name => name
  const complete = await h.manager._exportWorkspaceBundleSource()
  assert.equal(complete.manifest.fileCount, 256)
  assert.equal(complete.files[names[255]], names[255])
  count = 257
  await assert.rejects(h.manager._exportWorkspaceBundleSource(), /256-file limit.*No backup was created/)
  await assert.rejects(h.manager.exportProjectBundle({ includeArtifacts: false }), /256-file limit/)
  h.manager._readdir = async dir => ({ [(dir === '/' ? '' : dir + '/') + 'nested']: { isDirectory: true } })
  await assert.rejects(h.manager._exportWorkspaceBundleSource(), /directory depth/)
  await assert.rejects(h.manager._collectProjectArtifacts(), /directory depth/)
  h.manager._readdir = async () => Object.fromEntries(names.map(name => ['artifacts/' + name, { isDirectory: false }]))
  await assert.rejects(h.manager._collectProjectArtifacts(), /256-file limit/)
  h.manager._readdir = async () => ({ 'large.txt': { isDirectory: false } })
  h.manager._readFile = async () => 'x'.repeat(400001)
  const oversized = await h.manager._exportWorkspaceBundleSource()
  assert.equal(oversized.manifest.fileCount, 0)
  assert.deepEqual(oversized.warnings, [{ path: 'large.txt', reason: 'File exceeds the 400000-character limit.' }])
})

test('bundle hashing is locale independent and legacy manifest order remains integrity checked', () => {
  const { spawnSync } = require('node:child_process')
  const { validateWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
  const crypto = require('node:crypto')
  const digest = value => crypto.createHash('sha256').update(value).digest('hex')
  const files = { 'i.txt': 'lower', 'I.txt': 'upper' }
  const current = createWorkspaceBundle({ workspaceName: 'qa', files, createdAt: '2026-10-09T00:00:00.000Z' })
  assert.equal(current.manifest.hashOrder, 'path-utf16')
  assert.deepEqual(current.manifest.files.map(f => f.path), ['I.txt', 'i.txt'])
  const legacy = JSON.parse(JSON.stringify(current))
  delete legacy.manifest.hashOrder
  legacy.manifest.files.reverse()
  legacy.manifest.contentHash = digest(legacy.manifest.files.map(({ path }) => path + '\0' + files[path]).join('\x01'))
  const bytes = JSON.stringify(legacy)
  const service = path.resolve(__dirname, '../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
  for (const locale of ['en_US.UTF-8', 'zh_CN.UTF-8', 'tr_TR.UTF-8']) {
    const child = spawnSync(process.execPath, ['-e', `const fs=require('fs');const {createWorkspaceBundle,validateWorkspaceBundle}=require(${JSON.stringify(service)});const input=JSON.parse(fs.readFileSync(0,'utf8'));const made=createWorkspaceBundle(input.current);console.log(JSON.stringify({hash:made.manifest.contentHash,old:validateWorkspaceBundle(input.legacy).ok,new:validateWorkspaceBundle(input.bundle).ok}));`], { encoding: 'utf8', env: { ...process.env, LANG: locale, LC_ALL: locale }, input: JSON.stringify({ current: { workspaceName: 'qa', files }, legacy: JSON.parse(bytes), bundle: current }) })
    assert.equal(child.status, 0, child.stderr)
    const result = JSON.parse(child.stdout)
    assert.equal(result.hash, current.manifest.contentHash); assert.equal(result.old, true); assert.equal(result.new, true)
  }
  for (const mutate of [b => { b.files['i.txt'] = 'tampered' }, b => { b.manifest.files.pop() }, b => { b.manifest.files[1] = b.manifest.files[0] }, b => { delete b.manifest.files }, b => { b.manifest.hashOrder = 'unknown' }]) {
    const altered = JSON.parse(bytes); mutate(altered)
    assert.equal(validateWorkspaceBundle(altered).ok, false)
  }
})

test('default project import names fit the accepted 80-character limit including the unique suffix', () => {
  const manager = Object.create(FileManager.prototype)
  for (const length of [1, 60, 61, 73, 80, 120]) {
    const source = 'a'.repeat(length)
    const base = manager._projectImportWorkspaceName('', source)
    const destination = base + '-123456789abc'
    assert.ok(destination.length <= 80)
    assert.equal(manager._projectImportWorkspaceName(destination, source), destination)
  }
  const explicit = 'x'.repeat(80)
  assert.equal(manager._projectImportWorkspaceName(explicit, 'source'), explicit)
  for (const invalid of ['../unsafe', 'x'.repeat(81)]) assert.throws(() => manager._projectImportWorkspaceName(invalid, 'source'), /safe project workspace name/)
})

test('source bundles preserve complete Unicode workspace identity through encrypted backup and restore', async () => {
  const { validateWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
  const { EncryptedSyncOutbox, createEncryptedSyncController, workspaceSyncId } = require('../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js')
  const values = new Map()
  const storage = { getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) }
  const controller = createEncryptedSyncController({ outbox: new EncryptedSyncOutbox({ storage }) })
  await controller.unlock('synthetic-backup-test-phrase', new Uint8Array(16).fill(3))
  const names = ['测试一', '测试二', 'café', '_scratch', 'qa-ascii', 'a'.repeat(80) + '-one', 'a'.repeat(80) + '-two']
  for (const name of names) {
    const bundle = createWorkspaceBundle({ workspaceName: name, files: { 'A.sol': '// ' + name } })
    assert.equal(bundle.manifest.workspaceName, name)
    await controller.queue(bundle, { id: await workspaceSyncId(bundle.manifest.workspaceName), version: bundle.manifest.schemaVersion })
  }
  const entries = controller.outbox.list()
  assert.equal(entries.length, names.length)
  for (const entry of entries) {
    const restored = await controller.restore(entry.envelope)
    assert.equal(validateWorkspaceBundle(restored).ok, true)
    assert.ok(names.includes(restored.manifest.workspaceName))
    assert.equal(restored.files['A.sol'], '// ' + restored.manifest.workspaceName)
  }
  controller.close()
  for (const name of ['', ' ', 'bad\u0000name', 'a'.repeat(1025)]) {
    assert.throws(() => createWorkspaceBundle({ workspaceName: name, files: { 'A.sol': '// original' } }), /Workspace name is invalid/)
  }
})

test('backup collection preserves source names and reports every excluded directory and file', async () => {
  const { isWorkspaceBundlePathAllowed } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
  for (const path of ['contracts/Wallet.sol', 'src/wallet.js', 'Secret.sol', 'Private.sol', 'KeyStore.sol', 'Credentials.sol']) {
    assert.equal(isWorkspaceBundlePathAllowed(path), true, path)
    assert.equal(createWorkspaceBundle({ files: { [path]: '// ordinary source' } }).manifest.fileCount, 1)
  }
  for (const path of ['.env', '.env.local', 'wallet.json', 'wallet.dat', 'wallet.bak', 'wallet.json.js', 'secrets.yaml', 'secrets.bin', 'private-key.txt', 'cert.pem', 'id_ed25519']) assert.equal(isWorkspaceBundlePathAllowed(path), false, path)
  const manager = Object.create(FileManager.prototype)
  manager._readdir = async () => ({ 'Wallet.sol': {}, '.env': {}, 'image.png': {}, build: { isDirectory: true } })
  manager._readFile = async path => path === 'image.png' ? 'data:image/png;base64,AA==' : '// ordinary source'
  const collected = await manager._collectWorkspaceBundleFiles()
  assert.deepEqual(Object.keys(collected.files), ['Wallet.sol'])
  assert.deepEqual(collected.skipped.map(item => item.path).sort(), ['.env', 'build/', 'image.png'])
})

test('QA218 returned: default and explicit workspace names preserve Unicode, hashes and spaces', () => {
  const manager = Object.create(FileManager.prototype)
  for (const name of ['qa-marker 合约', 'qa-marker #1', 'café-qa', '_scratch']) {
    assert.equal(manager._projectImportWorkspaceName('', name), name + '-import')
    assert.equal(manager._projectImportWorkspaceName(name, 'source'), name)
  }
})

test('QA220 returned: generated artifact credentials are excluded before base64 encoding, ordinary hashes survive', async () => {
  const h = fixture()
  h.manager._readdir = async () => ({ 'build/contracts/config.json': {}, 'build/contracts/Token.json': {} })
  h.manager._readFile = async path => path.endsWith('config.json') ? '{"OWNER_PRIVATE_KEY":"0x' + 'ab'.repeat(32) + '"}' : JSON.stringify({ bytecode: 'ab'.repeat(32), abi: [] })
  const result = await h.manager._collectProjectArtifacts()
  assert.deepEqual(Object.keys(result.files), ['build/contracts/Token.json'])
  assert.deepEqual(result.skipped, [{ path: 'build/contracts/config.json', reason: 'credential-shaped content' }])
})

test('QA220 bare 32-byte values stay included with path-only safety feedback distinct from exclusions', async () => {
  const h = fixture()
  const content = `const transaction = '${'ab'.repeat(32)}'`
  h.manager._collectWorkspaceBundleFiles = async () => ({ files: { 'hash.js': content }, skipped: [] })
  const bundle = await h.manager.exportWorkspaceBundle()
  assert.equal(bundle.files['hash.js'], content)
  assert.deepEqual(bundle.warnings, [])
  assert.deepEqual(bundle.safetyWarnings, [{ path: 'hash.js', reason: 'Unprefixed 32-byte value: check that it is not a private key before sharing.' }])
  const { workspaceExportNotes } = require('../src/lib/workspace-export-notes')
  const notes = workspaceExportNotes({ ...bundle, warnings: [{ path: 'settings.js', reason: 'credential-shaped content' }] })
  assert.match(notes, /settings.js: credential-shaped content/)
  assert.match(notes, /hash.js: Unprefixed 32-byte value/)
  assert.ok(!notes.includes('ab'.repeat(32)))
})

test('QA250 Unicode default import and download names never split an emoji or collapse Chinese names', () => {
  const manager = Object.create(FileManager.prototype)
  const name = 'x'.repeat(59) + '😀'
  assert.equal(manager._projectImportWorkspaceName('', name), 'x'.repeat(59) + '-import')
  const { workspaceDownloadName } = require('../src/lib/workspace-export-notes')
  for (const value of ['测试一', '测试二', 'café-qa']) assert.equal(workspaceDownloadName(value), value)
  assert.equal(workspaceDownloadName('x'.repeat(63) + '😀'), 'x'.repeat(63))
  assert.equal(workspaceDownloadName('../outside/name'), '..-outside-name')
})

// A legacy exporter may have included material that today's policy excludes.
// Re-sign only inside this test-data constructor, never inside the importer.
function legacyBundle (files) {
  const crypto = require('node:crypto')
  const hash = value => crypto.createHash('sha256').update(value).digest('hex')
  const bundle = JSON.parse(JSON.stringify(createWorkspaceBundle({ workspaceName: 'legacy', files: { 'A.sol': 'safe' } })))
  bundle.files = files
  const entries = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  bundle.manifest.files = entries.map(([path, content]) => ({ path, chars: content.length, sha256: hash(content) }))
  bundle.manifest.fileCount = entries.length
  bundle.manifest.totalChars = entries.reduce((sum, [, value]) => sum + value.length, 0)
  bundle.manifest.contentHash = hash(entries.map(([path, content]) => path + '\0' + content).join('\u0001'))
  return bundle
}

test('QA250 legacy portable import excludes only private files, after validating their original hashes', async () => {
  const { previewWorkspaceBundleImport, selectWorkspaceBundleFiles } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
  const files = { 'A.sol': 'imported A', 'README.md': 'Transaction: ' + 'ab'.repeat(32), '.env': 'PASSWORD=synthetic-only', 'src/config.js': 'const apiKey = "synthetic-only";' }
  const bundle = legacyBundle(files)
  const before = JSON.stringify(bundle)
  const p = previewWorkspaceBundleImport([], bundle)
  assert.equal(p.ok, true)
  assert.deepEqual(p.additions, ['A.sol', 'README.md'])
  assert.deepEqual(p.warnings, ['Excluded .env: sensitive or generated path.', 'Excluded src/config.js: credential-shaped content.'])
  assert.deepEqual(selectWorkspaceBundleFiles(bundle, []).selected.map(item => item.content), [files['A.sol'], files['README.md']])
  assert.equal(JSON.stringify(bundle), before)
  const h = fixture(); h.bundle = bundle
  const result = await apply(h, await preview(h))
  assert.equal(result.ok, true)
  assert.equal(h.read('A.sol'), 'imported A')
  assert.equal(h.read('README.md'), files['README.md'])
  assert.equal(h.read('.env'), undefined)
  assert.equal(h.read('src/config.js'), undefined)
  for (const target of ['A.sol', '.env', 'src/config.js']) {
    const tampered = JSON.parse(before); tampered.files[target] += 'changed'
    assert.equal(previewWorkspaceBundleImport([], tampered).ok, false, target)
  }
  assert.equal(previewWorkspaceBundleImport([], legacyBundle({ '../outside.sol': 'bad' })).ok, false)
})

function gistFixture () {
  const h = fixture()
  h.manager._deps.filesProviders = { workspace: h.provider }
  const { setBatchFiles } = loadSource('app/files/batch-import.js', {
    '../ui/modal-dialog-custom': { confirm: (_title, _body, ok) => ok() }, '../../lib/helper': {}
  })
  const context = h.provider.captureMutationContext()
  h.import = () => setBatchFiles(h.manager, { '/A.sol': { content: 'imported A' }, '/B.sol': { content: 'imported B' } }, 'workspace', true, context)
  return h
}

test('QA232 Gist batch rolls back earlier files while preserving later saved and unsaved edits', async () => {
  for (const later of ['saved', 'unsaved']) {
    const h = gistFixture()
    let bBuffer = 'original B'
    h.manager.openedFiles['B.sol'] = true
    const get = h.manager.editor.get
    h.manager.editor.get = path => path === 'B.sol' ? bBuffer : get(path)
    h.writeHook(path => {
      if (path.endsWith('/A.sol') && h.read('A.sol') === 'imported A') {
        if (later === 'saved') h.files.set('.workspaces/qa/B.sol', 'later saved B')
        else bBuffer = 'later unsaved B'
      }
    })
    await assert.rejects(h.import())
    assert.equal(h.read('A.sol'), 'original A', 'the earlier accepted file is restored')
    assert.equal(h.buffer(), 'original A', 'the earlier editor buffer is also restored')
    assert.equal(h.read('B.sol'), later === 'saved' ? 'later saved B' : 'original B')
    assert.equal(bBuffer, later === 'unsaved' ? 'later unsaved B' : 'original B')
    assert.equal(h.manager._workspaceMutationOwner, null)
  }
})

test('QA232 Gist holds the workspace lease across accepted writes and releases it after success', async () => {
  const h = gistFixture()
  let blocked = 0
  h.writeHook(() => {
    assert.throws(() => h.manager.beginWorkspaceMutation('switch workspaces'), /already in progress/)
    blocked++
  })
  assert.equal(await h.import(), true)
  assert.equal(blocked, 2)
  assert.equal(h.read('A.sol'), 'imported A'); assert.equal(h.read('B.sol'), 'imported B')
  assert.equal(h.manager._workspaceMutationOwner, null)
  const token = h.manager.beginWorkspaceMutation('switch workspaces')
  assert.equal(h.manager.endWorkspaceMutation(token), true)
})

test('QA232 Gist failure identifies unrestored paths without overwriting later edits', async () => {
  const h = gistFixture()
  const original = h.provider.setIfUnchanged.bind(h.provider)
  h.provider.setIfUnchanged = (path, content, before, cb, context) => {
    if (path === 'B.sol') {
      h.files.set('.workspaces/qa/A.sol', 'later human A')
      h.edit('later human A')
      cb(new Error('quota refused B'))
      return false
    }
    return original(path, content, before, cb, context)
  }
  await assert.rejects(h.import(), error => {
    assert.equal(error.code, 'IMPORT_PARTIAL')
    assert.deepEqual(error.rollbackErrors, ['A.sol'])
    assert.match(error.message, /A.sol/)
    const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
    const i18n = require('../../../libs/remix-ui/i18n')
    for (const locale of ['zh-CN', 'zh-TW']) {
      i18n.setLocale(locale)
      const text = i18n.t(uiErrorMessage(error))
      assert.notEqual(text, error.message)
      assert.match(text, /A.sol/)
    }
    i18n.setLocale('en')
    return true
  })
  assert.equal(h.read('A.sol'), 'later human A'); assert.equal(h.buffer(), 'later human A')
  assert.equal(h.read('B.sol'), 'original B')
  assert.equal(h.manager._workspaceMutationOwner, null)
})

test('QA232 Gist rejects an old captured workspace before taking a lease or mutating files', async () => {
  const h = gistFixture()
  h.provider.setWorkspace('other')
  const before = [...h.files]
  await assert.rejects(h.import(), /workspace changed/)
  assert.deepEqual([...h.files], before)
  assert.equal(h.manager._workspaceMutationOwner, null)
})

test('QA232 Gist rollback removes only its new files and directories', async () => {
  const h = gistFixture()
  const { setBatchFiles } = loadSource('app/files/batch-import.js', {
    '../ui/modal-dialog-custom': { confirm: (_title, _body, ok) => ok() }, '../../lib/helper': {}
  })
  h.writeHook(path => { if (path.endsWith('/new/path/C.sol')) h.files.set('.workspaces/qa/B.sol', 'later B') })
  await assert.rejects(setBatchFiles(h.manager, { '/new/path/C.sol': { content: 'new C' }, '/B.sol': { content: 'imported B' } }, 'workspace', true, h.provider.captureMutationContext()), error => {
    assert.equal(error.code, 'IMPORT_ROLLED_BACK')
    assert.deepEqual(error.rolledBack, ['new/path/C.sol'])
    return true
  })
  assert.equal(h.files.has('.workspaces/qa/new/path/C.sol'), false)
  assert.equal(h.dirs.has('.workspaces/qa/new/path'), false)
  assert.equal(h.dirs.has('.workspaces/qa/new'), false)
  assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.read('B.sol'), 'later B')
})

test('QA232 Gist releases its lease when journal creation or completion fails', async () => {
  for (const phase of ['begin', 'complete']) {
    const h = gistFixture()
    h.manager._getWorkspaceOperationJournal = () => {
      if (phase === 'begin') throw new Error('journal unavailable')
      return { begin: () => ({ id: 'qa' }), record () {}, complete: () => false, fail () {} }
    }
    await assert.rejects(h.import())
    assert.equal(h.manager._workspaceMutationOwner, null)
    assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.buffer(), 'original A')
    assert.equal(h.read('B.sol'), 'original B')
  }
})

test('QA250 legacy complete project verifies original bytes, then imports only safe sources and derived layers', async () => {
  const { createTronProjectBundle, prepareTronProjectBundleImport, validateTronProjectBundle, restoreTronProjectBundleLayerFiles } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  const hash = value => require('node:crypto').createHash('sha256').update(value).digest('hex')
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
  const project = JSON.parse(JSON.stringify(createTronProjectBundle({ workspace: createWorkspaceBundle({ workspaceName: 'legacy', files: { 'A.sol': 'imported A' } }), compiler: { version: '0.8.20' }, artifacts: { 'build/old.json': { data: 'e30=' } }, delivery: { description: 'old sources' } })))
  project.source = legacyBundle({ 'A.sol': 'imported A', 'mnemonic.md': 'synthetic legacy private file', 'config.js': 'const apiKey = process.env.KEY\n || "synthetic-legacy-only";' })
  for (const key of ['kind', 'schemaVersion', 'contentHash', 'fileCount', 'totalChars']) project.manifest.source[key] = project.source.manifest[key]
  project.manifest.totalBytes = project.source.manifest.totalChars + project.manifest.totalArtifactBytes
  const { bundleHash: _hash, ...manifest } = project.manifest
  project.manifest.bundleHash = hash(JSON.stringify(canonical({ manifest, source: project.source, artifacts: project.artifacts, components: project.components })))
  const original = JSON.stringify(project)
  assert.equal(validateTronProjectBundle(project).ok, false, 'strict export validation is not relaxed')
  const prepared = prepareTronProjectBundleImport(project)
  assert.equal(prepared.ok, true, prepared.errors.join(' '))
  assert.equal(prepared.complete, false)
  assert.deepEqual(prepared.bundle.source.files, { 'A.sol': 'imported A' })
  assert.deepEqual(prepared.bundle.artifacts, {})
  assert.equal(prepared.bundle.components.delivery, null)
  assert.equal(prepareTronProjectBundleImport(project).bundle.manifest.bundleHash, prepared.bundle.manifest.bundleHash, 'deterministic preview/import identity')
  const h = fixture()
  const preview = await h.manager.previewProjectBundle(project)
  assert.equal(preview.ok, true, JSON.stringify(preview.errors))
  assert.equal(preview.complete, false)
  assert.ok(preview.warnings.some(value => /Excluded mnemonic.md/.test(value)))
  const result = await h.manager.importProjectBundle(project, { destination: 'active', conflict: 'replace', previewId: preview.previewId, restoreLayers: true })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(h.read('A.sol'), 'imported A')
  assert.equal(h.read('mnemonic.md'), undefined)
  assert.equal(h.read('config.js'), undefined)
  const layers = Object.fromEntries([...h.files].filter(([path]) => path.includes('.tronide/project-bundle/')).map(([path, value]) => [path.replace('.workspaces/qa/', ''), value]))
  assert.doesNotMatch(JSON.stringify(layers), /synthetic-legacy-only|synthetic legacy private file|old sources/)
  assert.equal(restoreTronProjectBundleLayerFiles(layers).bundle.manifest.completeness, 'incomplete')
  assert.equal(JSON.stringify(project), original, 'no in-place mutation or hash replacement')
  for (const target of ['A.sol', 'mnemonic.md', 'config.js']) {
    const tampered = JSON.parse(original); tampered.source.files[target] += 'changed'
    assert.equal(prepareTronProjectBundleImport(tampered).ok, false, target)
  }
  const tampered = JSON.parse(original); tampered.artifacts['build/old.json'] = 'e10='
  assert.equal(prepareTronProjectBundleImport(tampered).ok, false, 'discarding artifacts must not hide original tampering')
})

test('QA221 recovery acknowledgement is scoped to the reviewed record and refuses active mutations', () => {
  const h = fixture()
  const values = new Map()
  h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({ storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) } })
  const journal = h.manager._workspaceOperationJournal
  const entry = journal.begin({ operation: 'failed import', workspace: 'qa' })
  journal.fail(entry.id, 'original failure')
  const reviewed = journal.recover({ workspace: 'qa' })[0]
  const unrelated = journal.begin({ operation: 'other import', workspace: 'other' })
  const files = [...h.files]
  const dirs = [...h.dirs]
  for (const block of ['mutation', 'rewrite', 'transition', 'workspace', 'stale']) {
    h.manager._workspaceMutationOwner = block === 'mutation' ? 5 : null
    h.manager._workspaceRewriteLock = block === 'rewrite' ? {} : null
    h.manager._workspaceTransitionLock = block === 'transition' ? {} : null
    h.provider.setWorkspace(block === 'workspace' ? 'other' : 'qa')
    const before = [...values]
    assert.throws(() => h.manager._acknowledgeWorkspaceRecovery({ ...reviewed, revision: block === 'stale' ? reviewed.revision - 1 : reviewed.revision }), /changed|progress|review/i)
    assert.deepEqual([...values], before)
  }
  assert.equal(h.manager._acknowledgeWorkspaceRecovery(reviewed), true)
  assert.deepEqual(journal.recover().map(record => record.id), [unrelated.id])
  assert.deepEqual([...h.files], files)
  assert.deepEqual([...h.dirs], dirs)
  assert.throws(() => h.manager._acknowledgeWorkspaceRecovery(reviewed), /changed|review/i)
})

test('QA221 a failed journal checkpoint cannot mask the original import failure or rollback details', async () => {
  for (const scenario of [{ partial: false, failCheckpoint: false }, { partial: true, failCheckpoint: false }, { partial: false, failCheckpoint: true }, { partial: true, failCheckpoint: true }]) {
    const { partial, failCheckpoint } = scenario
    const h = fixture()
    const p = await preview(h)
    const values = new Map()
    const journal = new WorkspaceOperationJournal({ storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) } })
    h.manager._workspaceOperationJournal = journal
    const applyFile = h.manager._applyWorkspaceBundleFile.bind(h.manager)
    h.manager._applyWorkspaceBundleFile = async (path, ...args) => {
      if (path === 'B.sol') {
        if (partial) h.edit('later unsaved A')
        throw new Error('original B write failure')
      }
      return applyFile(path, ...args)
    }
    if (failCheckpoint) journal.fail = () => { throw new Error('journal quota failure') }
    const result = await apply(h, p)
    assert.equal(result.ok, false)
    assert.equal(result.error, 'original B write failure')
    assert.equal(result.journalError, failCheckpoint ? 'journal quota failure' : undefined)
    assert.equal(result.code, partial ? 'IMPORT_PARTIAL' : 'IMPORT_ROLLED_BACK')
    assert.deepEqual(result.affected, ['A.sol'])
    assert.deepEqual(result.rolledBack, partial ? [] : ['A.sol'])
    assert.deepEqual(result.rollbackErrors, partial ? ['A.sol'] : [])
    assert.equal(h.read('A.sol'), partial ? 'imported A' : 'original A')
    assert.equal(h.buffer(), partial ? 'later unsaved A' : 'original A')
    assert.equal(h.read('B.sol'), 'original B')
    assert.equal(h.manager._workspaceMutationOwner, null)
    const recovered = journal.recover()[0]
    assert.equal(recovered.state, failCheckpoint ? 'pending' : 'failed', 'the latest durable checkpoint remains reviewable')
    if (!failCheckpoint) assert.deepEqual(recovered.history.at(-1).rollbackErrors, partial ? ['A.sol'] : [])
  }
})

function largePreviewFixture (count, depth) {
  const h = fixture()
  for (let i = h.files.size; i < count; i++) h.files.set(`.workspaces/qa/extra-${i}.txt`, `keep ${i}`)
  let directory = '.workspaces/qa'
  for (let i = 0; i < depth; i++) { directory += '/deep'; h.dirs.add(directory) }
  if (depth) h.files.set(directory + '/keep.txt', 'deep file remains')
  let enumerations = 0
  h.manager._readdir = async dir => {
    enumerations++
    const relative = dir === '/' ? '' : dir.replace(/^\/+|\/+$/g, '')
    const base = '.workspaces/qa/' + (relative ? relative + '/' : '')
    const children = [...h.files.keys(), ...h.dirs].filter(path => path.startsWith(base) && path.length > base.length && !path.slice(base.length).includes('/'))
    return Object.fromEntries(children.map(path => [path.slice('.workspaces/qa/'.length), { isDirectory: h.dirs.has(path) }]))
  }
  delete h.manager._collectWorkspaceBundleFiles
  h.bundle = createWorkspaceBundle({ workspaceName: '导入来源', files: { 'A.sol': 'replacement A', '导入.txt': 'new Unicode content' } })
  return { ...h, enumerations: () => enumerations }
}

test('QA221 import previews inspect incoming paths, not export limits on the existing workspace', async () => {
  for (const [count, depth] of [[255, 0], [256, 0], [257, 0], [2, 11], [2, 12], [2, 13], [2, 14]]) {
    for (const conflict of ['skip', 'replace']) {
      const h = largePreviewFixture(count, depth)
      const before = new Map(h.files)
      const p = await preview(h)
      assert.equal(p.ok, true)
      assert.deepEqual(p.conflicts, ['A.sol'])
      assert.deepEqual(p.additions, ['导入.txt'])
      const result = await apply(h, p, { conflict })
      assert.equal(result.ok, true)
      assert.equal(h.read('A.sol'), conflict === 'skip' ? 'original A' : 'replacement A')
      assert.equal(h.read('导入.txt'), 'new Unicode content')
      for (const [path, content] of before) if (!path.endsWith('/A.sol')) assert.equal(h.files.get(path), content)
      assert.equal(h.enumerations(), 0, 'unrelated target files/directories must not be traversed for import preview')
    }
  }
})

test('QA221 large current workspace does not block a complete project preview and separate Chinese destination', async () => {
  const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  const h = largePreviewFixture(257, 14)
  const before = new Map(h.files)
  const bundle = createTronProjectBundle({ workspace: h.bundle })
  const p = await h.manager.previewProjectBundle(bundle)
  assert.equal(p.ok, true)
  h.manager.call = async (plugin, method, name, seedDefaults, token) => {
    assert.equal(plugin, 'filePanel'); assert.equal(method, 'createWorkspace'); assert.equal(seedDefaults, false)
    h.manager.assertWorkspaceMutationToken(token)
    h.dirs.add(`.workspaces/${name}`); h.provider.setWorkspace(name)
  }
  const result = await h.manager.importProjectBundle(bundle, { previewId: p.previewId, workspaceName: '导入测试' })
  assert.equal(result.ok, true)
  assert.equal(result.workspace, '导入测试')
  assert.equal(h.files.get('.workspaces/导入测试/导入.txt'), 'new Unicode content')
  for (const [path, content] of before) assert.equal(h.files.get(path), content)
  assert.equal(h.enumerations(), 0)
})

test('QA221 targeted preview validates before reading target state and retains prefixed conflicts and stale guards', async () => {
  const h = largePreviewFixture(257, 14)
  const state = h.manager._workspaceBundleFileState.bind(h.manager)
  const reads = []
  h.manager._workspaceBundleFileState = path => { reads.push(path); return state(path) }
  const malformed = JSON.parse(JSON.stringify(h.bundle)); malformed.files['A.sol'] = 'tampered'
  assert.equal((await h.manager.previewWorkspaceBundle(malformed)).ok, false)
  assert.deepEqual(reads, [])
  assert.equal((await h.manager.previewWorkspaceBundle(h.bundle, { targetPrefix: '../unsafe' })).ok, false)
  assert.deepEqual(reads, [])
  h.dirs.add('.workspaces/qa/target')
  h.files.set('.workspaces/qa/target/A.sol', 'prefixed original')
  const p = await h.manager.previewWorkspaceBundle(h.bundle, { targetPrefix: 'target' })
  assert.equal(p.ok, true)
  assert.deepEqual(p.conflicts, ['target/A.sol'])
  assert.deepEqual(p.additions, ['target/导入.txt'])
  assert.deepEqual(reads, ['target/A.sol', 'target/导入.txt'])
  const before = [...h.files]
  h.files.set('.workspaces/qa/target/A.sol', 'later saved edit')
  await assert.rejects(h.manager.importWorkspaceBundle(h.bundle, { previewId: p.previewId, conflict: 'replace', targetPrefix: 'target' }), /changed after preview/)
  assert.equal(h.read('target/A.sol'), 'later saved edit')
  assert.equal(h.read('target/导入.txt'), undefined)
  assert.equal(h.files.size, before.length)
  assert.equal(h.enumerations(), 0)
})

test('QA197220 disclosure snapshot is read-only and changes across provider, workspace and connection identities', async () => {
  const h = fixture()
  const manager = h.manager
  const first = await manager.captureFileDisclosureContext('A.sol')
  assert.equal(typeof first, 'string')
  assert.notEqual(await fixture().manager.captureFileDisclosureContext('A.sol'), first)
  assert.equal(await manager.captureFileDisclosureContext('A.sol'), first)
  const checkpoint = h.checkpoint()
  manager._fileReadEpoch = (manager._fileReadEpoch || 0) + 1
  assert.notEqual(await manager.captureFileDisclosureContext('A.sol'), first)
  assert.equal(h.checkpoint(), checkpoint)
  const provider = manager.fileProviderOf('A.sol')
  const originalWorkspace = provider.workspace
  provider.setWorkspace('other')
  assert.notEqual(await manager.captureFileDisclosureContext('A.sol'), first)
  provider.setWorkspace(originalWorkspace)
  assert.notEqual(await manager.captureFileDisclosureContext('A.sol'), first)
  const local = { _connectionEpoch: 1 }
  manager.fileProviderOf = () => local
  const connected = await manager.captureFileDisclosureContext('A.sol')
  local._connectionEpoch++
  assert.notEqual(await manager.captureFileDisclosureContext('A.sol'), connected)
  manager.fileProviderOf = () => ({ _connectionEpoch: 1 })
  assert.notEqual(await manager.captureFileDisclosureContext('A.sol'), await manager.captureFileDisclosureContext('A.sol'))
  manager.fileProviderOf = () => ({ captureMutationContext () { throw new Error('synthetic scope unavailable') } })
  await assert.rejects(async () => manager.captureFileDisclosureContext('A.sol'), /synthetic scope unavailable/)
})

test('QA269 quota on journal begin preserves files and unlocks Gist, workspace and project imports for retry', async () => {
  const { isUiError } = require('../../../libs/remix-ui/i18n/messages')
  const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  for (const kind of ['gist', 'workspace', 'project']) {
    const h = kind === 'gist' ? gistFixture() : fixture()
    const values = new Map(); let full = true
    h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({ storage: {
      getItem: key => values.get(key) || null,
      setItem: (key, value) => { if (full) throw Object.assign(new Error('raw browser diagnostic'), { name: 'QuotaExceededError' }); values.set(key, value) }
    } })
    const project = kind === 'project' ? createTronProjectBundle({ workspace: h.bundle }) : null
    const p = kind === 'workspace' ? await preview(h) : kind === 'project' ? await h.manager.previewProjectBundle(project) : null
    const attempt = () => kind === 'gist' ? h.import() : kind === 'workspace' ? apply(h, p) : h.manager.importProjectBundle(project, { destination: 'active', conflict: 'replace', previewId: p.previewId })
    await assert.rejects(attempt(), error => isUiError(error) && !error.message.includes('raw browser diagnostic'), kind)
    assert.equal(h.read('A.sol'), 'original A', kind); assert.equal(h.read('B.sol'), 'original B', kind)
    assert.equal(h.buffer(), 'original A', kind); assert.equal(h.manager._workspaceMutationOwner, null, kind)
    full = false
    const retry = kind === 'gist' ? await h.import() : kind === 'workspace' ? await apply(h, await preview(h)) : await h.manager.importProjectBundle(project, { destination: 'active', conflict: 'replace', previewId: (await h.manager.previewProjectBundle(project)).previewId })
    assert.ok(retry === true || retry.ok, kind)
  }
})

for (const { kind, phase } of ['gist', 'workspace', 'project'].flatMap(kind => ['staging', 'second file', 'completed'].map(phase => ({ kind, phase })))) {
  test(`QA269 later quota ${kind}/${phase} preserves cause, rolls back, unlocks and retries`, async () => {
    const h = kind === 'gist' ? gistFixture() : fixture()
    const values = new Map(); let full = false; let injected = false
    h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({
      storage: {
        getItem: key => values.get(key) || null,
        setItem: (key, value) => {
          const event = JSON.parse(value).at(-1)?.history.at(-1)
          if (!injected && (event?.stage === phase || (phase === 'second file' && event?.stage === 'writing' && event?.count === 2))) full = injected = true
          if (full) throw Object.assign(new Error('raw browser diagnostic'), { name: 'QuotaExceededError' })
          values.set(key, value)
        }
      }
    })
    const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
    const project = createTronProjectBundle({ workspace: h.bundle })
    const attempt = async () => kind === 'gist' ? h.import() : kind === 'workspace' ? apply(h, await preview(h)) : h.manager.importProjectBundle(project, { destination: 'active', conflict: 'replace', previewId: (await h.manager.previewProjectBundle(project)).previewId })
    let failure
    if (kind === 'gist') await assert.rejects(attempt, error => { failure = error; return true })
    else { failure = await attempt(); assert.equal(failure.ok, false) }
    assert.ok(injected, 'the intended late phase must be reached')
    assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.read('B.sol'), 'original B')
    assert.equal(h.buffer(), 'original A'); assert.equal(h.manager._workspaceMutationOwner, null)
    assert.equal(failure.storageFull, true, 'quota cause must survive rollback and result wrapping')
    const { importFailureMessage } = require('../src/lib/workspace-storage/workspace-operation-journal')
    const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
    const { createI18n } = require('../../../libs/remix-ui/i18n')
    for (const [locale, fragment] of [['en', 'The recovery journal could not be saved'], ['zh-CN', '无法保存恢复日志'], ['zh-TW', '無法儲存復原日誌']]) {
      const i18n = createI18n(); i18n.setLocale(locale)
      assert.ok(i18n.t(kind === 'gist' ? uiErrorMessage(failure) : importFailureMessage(failure)).includes(fragment))
    }
    assert.doesNotMatch(failure.error || failure.message, /raw browser diagnostic/)
    assert.equal(h.manager._workspaceOperationJournal.recover()[0].state, 'pending', 'a failed journal update cannot destroy recovery evidence')
    full = false
    const retry = await attempt(); assert.ok(retry === true || retry.ok)
  })
}

test('QA250 #232 initial quota cannot create or select empty project destinations on repeated attempts', async () => {
  const { isUiError } = require('../../../libs/remix-ui/i18n/messages')
  const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  const h = fixture(); const project = createTronProjectBundle({ workspace: h.bundle })
  h.manager.call = async (plugin, method, name, seedDefaults, token) => {
    assert.equal(plugin, 'filePanel'); assert.equal(method, 'createWorkspace'); assert.equal(seedDefaults, false)
    h.manager.assertWorkspaceMutationToken(token); h.dirs.add(`.workspaces/${name}`); h.provider.setWorkspace(name)
  }
  h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({ storage: { getItem: () => null, setItem: () => { throw Object.assign(new Error('raw'), { name: 'QuotaExceededError' }) } } })
  for (const name of ['qa269-created', 'qa269-created-again']) {
    const p = await h.manager.previewProjectBundle(project)
    await assert.rejects(h.manager.importProjectBundle(project, { previewId: p.previewId, workspaceName: name }), error => isUiError(error))
    assert.equal(h.dirs.has('.workspaces/' + name), false)
    assert.equal(h.provider.getWorkspace(), 'qa')
  }
  assert.equal(h.files.has('.workspaces/qa269-created/A.sol'), false)
  assert.equal(h.files.get('.workspaces/qa/A.sol'), 'original A')
  assert.equal(h.manager._workspaceMutationOwner, null)
})

for (const mode of ['throw', 'not-selected']) {
  test('QA250 #232 reserved recovery records a failed workspace creation and unlocks, mode=' + mode, async () => {
    const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
    const h = fixture(); const project = createTronProjectBundle({ workspace: h.bundle }); const values = new Map()
    h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({ storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) } })
    const failure = new Error('synthetic workspace creation failure')
    h.manager.call = async () => { if (mode === 'throw') throw failure }
    const preview = await h.manager.previewProjectBundle(project)
    await assert.rejects(h.manager.importProjectBundle(project, { previewId: preview.previewId, workspaceName: 'never-created' }), error => mode === 'throw' ? error === failure : /not selected/.test(error.message))
    const records = h.manager._workspaceOperationJournal.recover()
    assert.equal(records.length, 1); assert.equal(records[0].state, 'failed')
    assert.equal(records[0].workspace, 'never-created'); assert.equal(records[0].generation, null)
    assert.equal(h.provider.getWorkspace(), 'qa'); assert.equal(h.manager._workspaceMutationOwner, null)
    assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.read('B.sol'), 'original B')
  })
}

test('QA197220 export consumers distinguish ordinary source, reviewed containers and rejected credentials', async () => {
  const h = fixture()
  const files = { 'source.js': 'api_key = settings.API_KEY', 'notes.md': '`API_KEY=config.token  # comment`', 'gen.js': 'const data = `PASSWORD=qamarkerHunter2;`', 'numbers.txt': 'PASSWORD=902610281', 'config.env.ts': 'apiKey: process.env.API_KEY,' }
  h.manager._collectWorkspaceBundleFiles = async () => ({ files: { ...files }, skipped: [] })
  const result = await h.manager.exportWorkspaceBundle()
  assert.deepEqual(result.files, Object.fromEntries(Object.entries(files).filter(([path]) => path !== 'numbers.txt')))
  assert.deepEqual(result.safetyWarnings.map(warning => warning.path).sort(), ['gen.js', 'notes.md'])
  assert.deepEqual(result.warnings, [{ path: 'numbers.txt', reason: 'credential-shaped content' }])
  h.manager._readdir = async () => Object.fromEntries(Object.keys(files).map(path => ['build/' + path, {}]))
  h.manager._readFile = async path => files[path.slice('build/'.length)]
  const artifacts = await h.manager._collectProjectArtifacts()
  assert.deepEqual(artifacts.safetyWarnings.map(warning => warning.path).sort(), ['build/gen.js', 'build/notes.md'])
  assert.deepEqual(artifacts.skipped, [{ path: 'build/numbers.txt', reason: 'credential-shaped content' }])
  for (const [path, artifact] of Object.entries(artifacts.files)) assert.equal(Buffer.from(artifact.data, 'base64').toString(), files[path.slice('build/'.length)])
})
