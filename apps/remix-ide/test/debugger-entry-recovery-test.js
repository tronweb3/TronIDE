'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { t } = require('../../../libs/remix-ui/i18n')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

const terminalFile = path.resolve(__dirname, '../src/app/panels/terminal.js')
const terminalSource = ts.createSourceFile(terminalFile, fs.readFileSync(terminalFile, 'utf8'), ts.ScriptTarget.Latest, true)
const terminalClass = terminalSource.statements.find(node => ts.isClassDeclaration(node))
const method = terminalClass.members.find(node => node.name?.getText(terminalSource) === 'debugTransaction')
const debugTransaction = new Function('t', 'return ({' + method.getText(terminalSource) + '}).debugTransaction')(t)

test('terminal Debug reports a failed chunk and retries the explicit action without an unhandled rejection', async () => {
  let attempts = 0
  const calls = []; const messages = []
  const terminal = {
    _opts: { appManager: { isActive: async () => false, activatePlugin: async () => { if (++attempts === 1) throw new Error('ChunkLoadError: transaction-debugger-ui') } } },
    call: async (...args) => calls.push(args),
    log: message => messages.push(message)
  }
  assert.equal((await debugTransaction.call(terminal, 'fixture-hash')).ok, false)
  assert.match(messages[0].value, /Check the connection.*Debug.*ChunkLoadError/)
  assert.deepEqual(calls, [], 'failure cannot claim the panel opened')
  await debugTransaction.call(terminal, 'fixture-hash')
  assert.equal(attempts, 2)
  assert.deepEqual(calls, [['menuicons', 'select', 'debugger'], ['debugger', 'debug', 'fixture-hash']])
})

const chat = fs.readFileSync(path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
const start = chat.indexOf("    if (name === 'debug_transaction') {", chat.indexOf('  _executeAiTool ='))
const end = chat.indexOf("    if (name === 'list_accounts')", start)
const producer = new AsyncFunction('name', 'input', 'createToolSuccessResult', 'createToolErrorResult', 'AI_TOOL_ERROR_CODE', 'const { plugin } = this.props;\n' + chat.slice(start, end))

test('AI debug reports loading, provider and panel failures as failures, not a wrong hash guess', async () => {
  const protocol = await import('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js')
  for (const failure of ['activation', 'getTrace', 'debug', 'no-trace', null]) {
    const calls = []
    const subject = {
      props: { plugin: { call: async (_, method) => { calls.push(method); if (method === failure) throw new Error('fixture ' + failure); return failure === 'no-trace' ? null : { structLogs: [] } } } },
      _revealPlugin: async (_, options) => { assert.equal(options.strict, true); if (failure === 'activation') throw new Error('ChunkLoadError: fixture') },
      _summarizeTrace: () => '0 steps'
    }
    const result = await producer.call(subject, 'debug_transaction', { tx_hash: 'fixture-hash' }, protocol.createToolSuccessResult, protocol.createToolErrorResult, protocol.AI_TOOL_ERROR_CODE)
    assert.equal(result.ok, failure === null, failure || 'normal success')
    if (failure) {
      assert.doesNotMatch(result.summary, /Opened|hash.*wrong/)
      assert.match(result.summary, /Could not open/)
    }
    if (failure === 'activation') assert.deepEqual(calls, [])
    if (failure === 'no-trace' || failure === 'getTrace') assert.deepEqual(calls, ['getTrace'])
  }
})
