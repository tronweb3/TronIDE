'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { compileFunction } = require('node:vm')
const { pathToFileURL } = require('node:url')
const ts = require('typescript')
const root = path.resolve(__dirname, '../../..')
const load = file => {
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
  const members = new Map()
  function visit (n) { if (ts.isClassDeclaration(n)) for (const m of n.members) if (m.name) members.set(m.name.getText(ast), m); ts.forEachChild(n, visit) }
  visit(ast); return { ast, members }
}
const chat = load(process.env.QA259_CHAT_SOURCE || root + '/libs/remix-code-reader/src/components/Chat/index.js')
const ui = load(process.env.QA259_RECORDER_SOURCE || root + '/apps/remix-ide/src/app/tabs/runTab/recorder.js')
const { isUiError, uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
const { t, isUiMessage } = require('../../../libs/remix-ui/i18n/runtime')
const hash = 'ab'.repeat(32)
const scenario = JSON.stringify({ transactions: [{ timestamp: 1, record: {} }, { timestamp: 2, record: {} }] })
const outcomes = [
  { name: 'proven first cancellation', result: { nothingSent: true, receiptPending: false, completed: 0, transactions: [] }, code: 'NOT_READY' },
  { name: 'confirmed earlier deployment', result: { nothingSent: false, priorTransactions: true, receiptPending: false, completed: 1, transactions: [{ step: 1, transactionHash: hash, status: 'confirmed' }] }, code: 'EXECUTION_REVERTED' },
  { name: 'success callback without a receipt', callbackSuccess: true, result: { nothingSent: false, receiptPending: true, completed: 1, transactions: [{ step: 1, transactionHash: hash, status: 'unknown' }] }, code: 'TX_UNKNOWN' },
  { name: 'unknown broadcast', result: { nothingSent: false, receiptPending: true, completed: 0, transactions: [{ step: 1, transactionHash: hash, status: 'unknown' }] }, code: 'TX_UNKNOWN' }
]
for (const c of outcomes) {
  test('QA259 actual Recorder adapter and Chat preserve ' + c.name, async () => {
    const read = compileFunction('return ({' + ui.members.get('aiRunScenario').getText(ui.ast) + '}).aiRunScenario', ['isExternalPluginTransaction', 'isUiError', 'uiErrorMessage', 't', 'isUiMessage'])(() => false, isUiError, uiErrorMessage, t, isUiMessage)
    const adapter = {
      fileManager: { readFile: async () => scenario },
      recorder: { runScenario: (...args) => { args.at(-1)(c.callbackSuccess ? null : new Error('Synthetic replay stopped'), { total: 2, ...c.result }); return 1 } }
    }
    const result = await read.call(adapter, { path: 'scenario.json' })
    assert.equal(result.ok, Boolean(c.callbackSuccess))
    assert.deepEqual(result.transactions, c.result.transactions)
    assert.equal(result.receiptPending, c.result.receiptPending)
    const protocol = await import(pathToFileURL(root + '/libs/remix-code-reader/src/services/aiTaskProtocol.js'))
    const environment = { provider: 'vm', network: { known: true, stale: false, id: 'vm' }, selectedAccount: 'synthetic' }
    let sends = 0
    const receiver = {
      props: {
        plugin: {
          call: async (_plugin, method) => {
            if (method === 'aiGetEnvironment') return environment
            if (method === 'readFile') return scenario
            if (method === 'aiRecordingInfo') return { txCount: 0 }
            if (method === 'aiRunScenario') { sends++; return result }
            throw new Error(method)
          }
        }
      },
      _revealPlugin: async () => {},
      _safeWorkspacePath: x => x,
      _captureFileMutationContext: async () => ({ workspace: 'qa259' }),
      _aiEnvLabel: x => x,
      _confirmToolAction: async () => true,
      _confirmMainnetChainWrite: async () => true,
      _fileMutationScopeError: async () => null
    }
    const bindings = { ...protocol, getAITaskNetworkIssue: () => null, uiMessage: s => s }
    const execute = compileFunction('return (' + chat.members.get('_executeAiTool').initializer.getText(chat.ast) + ')', Object.keys(bindings)).call(receiver, ...Object.values(bindings))
    const output = await execute('replay_recording', { path: 'scenario.json' })
    assert.equal(output.ok, false)
    assert.equal(output.code, c.code)
    assert.equal(Boolean(output.uncertainty), c.code === 'TX_UNKNOWN')
    if (c.result.transactions.length) assert.match(output.summary, new RegExp(hash))
    assert.match(output.summary, new RegExp('Replay progress: ' + c.result.completed + '/2'))
    assert.equal(sends, 1, 'never automatically replay')
  })
}
