/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const Module = require('node:module')
const root = path.resolve(__dirname, '../../..')
const source = fs.readFileSync(path.join(root, 'libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
const ast = ts.createSourceFile('Chat.jsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
let execute
function visit (node) { if (ts.isPropertyDeclaration(node) && node.name?.getText(ast) === '_executeAiTool') execute = node.initializer; ts.forEachChild(node, visit) }
visit(ast)
async function fixture (tool, input, files, output, sources) {
  const protocol = require('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js')
  const privacy = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
  const messages = require('../../../libs/remix-ui/i18n/messages')
  const branch = execute.body.statements.find(n => ts.isIfStatement(n) && n.expression.getText(ast) === `name === '${tool}'`).getText(ast)
  const dependencies = { ...protocol, ...privacy, uiMessage: (message, values) => ({ message, values }), englishMessage: messages.englishMessage, AI_APPROVAL_MAX_REVIEW_CHARS: 200000 }
  const filename = path.join(root, 'libs/remix-code-reader/src/components/Chat/index.js')
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  loaded._compile('module.exports = dependencies => {const {' + Object.keys(dependencies).join(',') + '}=dependencies;return async function(name,input){const {plugin}=this.props;\n' + branch + '\n}}', filename)
  const run = loaded.exports(dependencies)
  const handlers = {}; let approvals = 0; let calls = 0; let reads = 0; let scope = 1
  const controller = new AbortController()
  const host = {
    _isMounted: true,
    _aiAbort: controller,
    _aiRequestConfigRevision: 1,
    _fileReviewEpoch: 0,
    _activeAiToolContext: { signal: controller.signal },
    _safeWorkspacePath: x => x,
    _captureFileMutationContext: async () => ({}),
    _revealPlugin: async () => {},
    _compilerEnvNote: () => '',
    _reviewAIFile: async () => { approvals++; return async () => {} },
    _captureAISourceDisclosure: async (p, required) => {
      const filename = require.resolve('../../../libs/remix-code-reader/src/services/aiSourceDisclosure.js')
      const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
      loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText, filename)
      return loaded.exports.captureAISourceDisclosure(host, p, required)
    },
    props: {
      plugin: {
        on: (_p, event, callback) => { handlers[event] = callback },
        off () {},
        call: async (_p, method, ...args) => {
          if (method === 'captureFileDisclosureContext') return 'scope-' + scope
          if (method === 'exists') return true
          if (method === 'readFile') { reads++; return files[args[0]] }
          if (method === 'compile') { calls++; queueMicrotask(() => handlers.compilationFinished(args[0], { target: args[0], sources }, '0.8.0', output)); return }
          if (method === 'aiRunTests') { calls++; return output }
          throw Error('unexpected method ' + method)
        }
      }
    }
  }
  return { run: () => run.call(host, tool, input), host, approvals: () => approvals, calls: () => calls, reads: () => reads, changeScope: () => { scope++ } }
}
for (const guess of ['QA_MARKER=6', 'QA_MARKER=7', 'QA_MARKER=8']) {
  test('QA197 edit rejects private path before content-dependent oracle ' + guess, async () => {
    const h = await fixture('edit_file', { path: '.env', old_string: guess, new_string: guess }, { '.env': 'QA_MARKER=7' })
    await assert.rejects(h.run(), /Credential and wallet/)
    assert.equal(h.approvals(), 0); assert.equal(h.reads(), 0)
  })
}
for (const severity of ['error', 'warning']) {
  test('QA197 compilation never discloses private imported literals in ' + severity, async () => {
    const source = 'pragma solidity ^0.8.0; import "./Keys.sol"; contract Public {}'
    const privateSource = 'string constant apiKey="QaImportedCompilerLeak2026";'
    const h = await fixture('compile_contract', { path: 'Public.sol' }, { 'Public.sol': source }, { errors: [{ severity, formattedMessage: 'TypeError: QaImportedCompilerLeak2026\n' + privateSource }], contracts: {} }, { 'Public.sol': { content: source }, 'Keys.sol': { content: privateSource } })
    await assert.rejects(h.run(), error => /Credential and wallet/.test(error.message) && !error.message.includes('QaImportedCompilerLeak2026'))
  })
}
test('QA197 public compilation preserves ordinary diagnostic bytes', async () => {
  const text = 'contract Ordinary { function broken( }'
  const diagnostic = 'ParserError: Expected type name.'
  const h = await fixture('compile_contract', { path: 'Ordinary.sol' }, { 'Ordinary.sol': text }, { errors: [{ severity: 'error', formattedMessage: diagnostic }] }, { 'Ordinary.sol': { content: text } })
  assert.equal(await h.run(), 'Compilation FAILED for Ordinary.sol — 1 error(s):\n' + diagnostic)
})
test('QA197 unbound test results cannot masquerade as privacy-checked diagnostics', async () => {
  const h = await fixture('run_tests', { path: 'tests' }, {}, { ok: false, files: 1, compileErrors: [{ file: 'keys.sol', message: 'QaTestLeak2026' }], failures: [] })
  await assert.rejects(h.run(), error => error.message === 'AI diagnostics could not be verified against their source inputs. No diagnostic content was shared.')
})

test('QA197 absent compilation input identity fails closed', async () => {
  const h = await fixture('compile_contract', { path: 'Ordinary.sol' }, { 'Ordinary.sol': 'contract Ordinary {}' }, { errors: [{ severity: 'warning', formattedMessage: 'UnboundCompilerLeak' }] }, { 'Foreign.sol': { content: 'contract Foreign {}' } })
  await assert.rejects(h.run(), /AI diagnostics could not be verified/)
})

test('QA197 private source compile is rejected before invoking the compiler', async () => {
  const text = 'uint256 constant PRIVATE_KEY="QaDirectSourceLeak2026";'
  const h = await fixture('compile_contract', { path: 'Private.sol' }, { 'Private.sol': text }, { errors: [] }, { 'Private.sol': { content: text } })
  await assert.rejects(h.run(), /Credential and wallet/); assert.equal(h.calls(), 0)
})
test('QA197 private source edit is rejected before substring-dependent feedback', async () => {
  const text = 'const apiKey="QaEditSourceLeak2026";'
  const h = await fixture('edit_file', { path: 'source.js', old_string: 'guess', new_string: 'guess' }, { 'source.js': text })
  await assert.rejects(h.run(), /Credential and wallet/)
})

const disclosureFile = require.resolve('../../../libs/remix-code-reader/src/services/aiSourceDisclosure.js')
const disclosureModule = new Module(disclosureFile, module); disclosureModule.filename = disclosureFile; disclosureModule.paths = Module._nodeModulePaths(path.dirname(disclosureFile))
disclosureModule._compile(ts.transpileModule(fs.readFileSync(disclosureFile, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText, disclosureFile)
for (const change of ['reject', 'scope', 'provider', 'stop', 'tool', 'late-bytes', 'approve']) {
  test('QA197 diagnostic consent binds all consumed inputs: ' + change, async () => {
    let scope = 'workspace-one'; const reviewed = []; let validations = 0
    const publicRoot = 'contract Public {}'; const ambiguous = 'const buildDigest="' + 'ab'.repeat(32) + '";'
    const host = { _isMounted: true, _fileReviewEpoch: 0, _aiRequestConfigRevision: 0, _activeAiToolContext: {}, props: { plugin: { call: async () => scope } } }
    host._reviewAIFile = async (file, content) => {
      reviewed.push([file, content])
      if (change === 'reject') throw Error('synthetic user rejection')
      if (change === 'scope') scope = 'workspace-two'
      if (change === 'provider') host._aiRequestConfigRevision++
      if (change === 'stop') host._fileReviewEpoch++
      if (change === 'tool') host._activeAiToolContext = {}
      return async () => { validations++; if (change === 'late-bytes') throw Error('synthetic changed file') }
    }
    const gate = await disclosureModule.exports.captureAISourceDisclosure(host, 'Public.sol', true)
    const inputs = { 'browser/Public.sol': { content: publicRoot }, 'Needed.js': { content: ambiguous } }
    gate.capture(inputs)
    inputs['Needed.js'].content = 'changed after compiler event'
    if (change === 'approve') { await gate.verify(); assert.equal(validations, 1) } else await assert.rejects(gate.verify())
    assert.deepEqual(reviewed, [['Needed.js', ambiguous]])
  })
}
test('QA197 all hard rejections precede any ambiguous diagnostic consent', async () => {
  let approvals = 0
  const host = { _isMounted: true, props: { plugin: { call: async () => 'workspace' } }, _reviewAIFile: async () => { approvals++ } }
  const gate = await disclosureModule.exports.captureAISourceDisclosure(host, 'Public.sol', true)
  gate.capture({ 'Public.sol': { content: 'contract Public {}' }, 'First.js': { content: 'const buildDigest="' + 'ab'.repeat(32) + '";' }, '.env': { content: 'private material' } })
  await assert.rejects(gate.verify(), /Credential and wallet/); assert.equal(approvals, 0)
})

test('QA197 private unit root is rejected before invoking the runner', async () => {
  const text = 'pragma solidity ^0.8.0; uint256 constant PRIVATE_KEY="QaPrivateUnit2026"; contract PrivateTest {}'
  const h = await fixture('run_tests', { path: 'Private_test.sol' }, { 'Private_test.sol': text }, { ok: false, compileErrors: [] })
  await assert.rejects(h.run(), /Credential and wallet/); assert.equal(h.calls(), 0); assert.equal(h.approvals(), 0)
})

test('QA197 Nov04 TronBox inspection cannot disclose a rejected configuration through remappings', async () => {
  const files = { 'tronbox-config.js': "module.exports={networks:{nile:{fullHost:'https://nile.trongrid.io?apikey=QaTronboxApiKey2026',privateKey:'" + 'ab'.repeat(32) + "'}}}" }
  const h = await fixture('inspect_tronbox_project', {}, files)
  h.host._safeWorkspaceDir = x => x
  const call = h.host.props.plugin.call
  h.host.props.plugin.call = async (plugin, name, ...args) => name === 'readdir' ? Object.fromEntries(Object.keys(files).map(path => [path, { isDirectory: false }])) : call(plugin, name, ...args)
  await assert.rejects(h.run(), error => /Credential and wallet/.test(error.message) && !error.message.includes('QaTronboxApiKey2026'))
})
test('QA197 Nov04 TronBox inspection retains public remapping and exact-file review for ambiguous input', async () => {
  const files = { 'tronbox-config.js': "module.exports={compilers:{solc:{version:'0.8.20',settings:{remappings:['qa-lib/=lib/qa/']}}},opaque:'" + 'ab'.repeat(32) + "'}" }
  const h = await fixture('inspect_tronbox_project', {}, files)
  h.host._safeWorkspaceDir = x => x
  const call = h.host.props.plugin.call
  h.host.props.plugin.call = async (plugin, name, ...args) => name === 'readdir' ? Object.fromEntries(Object.keys(files).map(path => [path, { isDirectory: false }])) : call(plugin, name, ...args)
  const result = await h.run()
  assert.deepEqual(result.data.report.project.remappings, ['qa-lib/=lib/qa/'])
  assert.equal(h.approvals(), 1)
})
test('QA197 Nov04 inspector recognizes remapping syntax, not arbitrary URL query assignments', () => {
  const { inspectTronBoxProject } = require('../../../libs/remix-code-reader/src/services/tronbox-project-inspector.js')
  const result = inspectTronBoxProject({ 'tronbox-config.js': "module.exports={fullHost:'https://nile.trongrid.io?apikey=QaTronboxApiKey2026',remappings:['qa-lib/=lib/qa/','@openzeppelin/=node_modules/@openzeppelin/']}" })
  assert.deepEqual(result.project.remappings, ['qa-lib/=lib/qa/', '@openzeppelin/=node_modules/@openzeppelin/'])
  assert.ok(!JSON.stringify(result).includes('QaTronboxApiKey2026'))
})

test('QA197 Nov04 missing test path returns the owned missing-path reason without attempting a read', async () => {
  const { createSourceEvidence } = require('../../../libs/remix-code-reader/src/services/aiSourceEvidence.cjs')
  const path = 'tests/Absent_test.sol'
  const result = createSourceEvidence().finish({ ok: false, message: `Path "${path}" was not found in the workspace.` }, true)
  const h = await fixture('run_tests', { path }, {}, result)
  const call = h.host.props.plugin.call
  h.host.props.plugin.call = (plugin, name, ...args) => name === 'exists' ? false : name === 'readFile' ? Promise.reject(Error('must not read missing source')) : call(plugin, name, ...args)
  assert.equal(await h.run(), result.message)
  assert.equal(h.calls(), 1)
})
