/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const source = fs.readFileSync(path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const load = name => import(`../../../libs/remix-code-reader/src/services/${name}.js`)

// Run the real producer branches. Public browser tool-loop coverage lives in
// ai-tool-data-integrity.spec.ts; these fixtures isolate data and error shapes.
async function producer (name, input, methods, extras = {}) {
  const start = source.indexOf(`    if (name === '${name}') {`, source.indexOf('  _executeAiTool ='))
  const end = source.indexOf("    if (name === '", start + 8)
  assert.ok(start > 0 && end > start)
  const protocol = await load('aiTaskProtocol')
  const privacy = await load('aiFilePrivacy')
  const { getAITaskNetworkIssue } = await load('aiTaskEntries')
  const branch = source.slice(start, end).replace("'../../services/aiSourceEvidence.cjs'", JSON.stringify(require('node:url').pathToFileURL(path.resolve(__dirname, '../../../libs/remix-code-reader/src/services/aiSourceEvidence.cjs')).href)).replace("'../../services/aiFileReview.js'", JSON.stringify(require('node:url').pathToFileURL(path.resolve(__dirname, '../../../libs/remix-code-reader/src/services/aiFileReview.js')).href))
  const execute = new AsyncFunction('name', 'input', 'createToolSuccessResult', 'createToolErrorResult', 'AI_TOOL_ERROR_CODE', 'uiMessage', 'assertPublicAIFile', 'isPrivateAIFile', 'getAITaskNetworkIssue', 'const { plugin } = this.props;\n' + branch)
  const fixture = {
    _isMounted: true,
    _aiRequestConfigRevision: 1,
    _fileReviewEpoch: 0,
    _captureAISourceDisclosure: (path, required) => require('../../../libs/remix-code-reader/src/services/aiSourceDisclosure.js').captureAISourceDisclosure(fixture, path, required),
    _safeWorkspacePath: value => value,
    _safeWorkspaceDir: value => value || '',
    _revealPlugin: async () => {},
    props: {
      plugin: {
        call: async (_plugin, method, ...args) => {
          assert.ok(method in methods, `Unexpected method: ${method}`)
          return typeof methods[method] === 'function' ? methods[method](...args) : methods[method]
        }
      }
    },
    ...extras
  }
  const raw = await execute.call(fixture, name, input, protocol.createToolSuccessResult, protocol.createToolErrorResult, protocol.AI_TOOL_ERROR_CODE, text => text, privacy.assertPublicAIFile, privacy.isPrivateAIFile, getAITaskNetworkIssue)
  const { canonicalizeAIToolExecutionResult } = await load('aiToolExecutionResult')
  return canonicalizeAIToolExecutionResult(name, raw)
}

test('current file reports omitted text and points to the partially delivered line', async () => {
  for (const content of ['x'.repeat(20000), 'first\n' + 'x'.repeat(20000)]) {
    const result = await producer('read_current_file', {}, { getCurrentFile: 'large.txt', readFile: content })
    assert.equal(result.ok, true)
    const data = JSON.parse(result.summary)
    assert.equal(data.content, content.slice(0, 20000))
    if (content.length > 20000) {
      assert.equal(data.truncated, true)
      assert.equal(data.totalChars, content.length)
      assert.equal(data.totalLines, 2)
      assert.deepEqual(data.nextRead, { tool: 'read_file', path: 'large.txt', offset: 2, limit: 400 })
    } else assert.equal(data.truncated, undefined)
  }
})

test('file reads preserve empty, whitespace and paged source bytes; failed reads still fail', async () => {
  for (const content of ['', ' \t\n', '  FIRST\nLAST  \n', 'offline timed out']) {
    const result = await producer('read_file', { path: 'note.txt' }, { readFile: content })
    assert.equal(result.ok, true)
    assert.deepEqual(JSON.parse(result.summary), { path: 'note.txt', content })
  }
  const paged = await producer('read_file', { path: 'note.txt', offset: 2, limit: 1 }, { readFile: 'first\n  second \t\nlast' })
  assert.equal(paged.ok, true)
  assert.match(paged.summary, /^\[note.txt lines 2-2 of 3\]\n/)
  assert.equal(JSON.parse(paged.summary.split('\n').slice(1).join('\n')).content, '  second \t')
  const failed = await producer('read_file', { path: 'missing.txt' }, { readFile: () => { throw new Error('No such file') } })
  assert.equal(failed.ok, false)
  assert.match(failed.summary, /Could not read missing.txt/)
})

test('QA190 git_diff explicitly degrades only when the workspace has no repository', async () => {
  for (const initialized of [false, true]) {
    const result = await producer('git_diff', {}, { status: () => { throw new Error('Could not find HEAD') }, exists: path => { assert.equal(path, '.git'); return initialized } })
    assert.equal(result.ok, !initialized)
    assert.match(result.summary, initialized ? /Git status failed/ : /Git is not initialized.*No Git diff is available/)
    assert.doesNotMatch(result.summary, /Working tree clean/)
  }
  const unknown = await producer('git_diff', {}, { status: () => { throw new Error('native status failure') }, exists: () => { throw new Error('unreadable filesystem') } })
  assert.equal(unknown.ok, false)
  assert.match(unknown.summary, /native status failure/)
})

test('QA202 unavailable public TronBox tasks return NOT_READY without approval or helper calls', async () => {
  for (const type of ['compile', 'test', 'deploy']) {
    const result = await producer('run_tronbox_task', { type, project_path: 'project', approved: true }, {}, { _confirmToolAction: () => assert.fail('unavailable public tasks must not ask for execution approval'), _revealPlugin: () => assert.fail('no helper UI is available') })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'NOT_READY')
    assert.match(result.summary, /not available here/)
  }
})

test('directory, workspace and Git metadata do not treat error-like user text as failures', async () => {
  const name = 'offline timed out.txt'
  const cases = [
    ['list_files', { readdir: { [name]: { isDirectory: false } } }],
    ['list_open_files', { getCurrentFile: name, getOpenedFiles: { [name]: {} } }],
    ['list_workspaces', { getWorkspaces: [{ name }], getCurrentWorkspace: { name }, getWorkspaceTemplates: [] }],
    ['git_status', { status: [[name, 0, 2, 0]], currentbranch: name }],
    ['git_log', { log: [{ oid: '123456789', commit: { message: 'fix: offline timed out handling', author: { name: 'QA' } } }] }]
  ]
  for (const [tool, methods] of cases) {
    const result = await producer(tool, {}, methods)
    assert.equal(result.ok, true, tool)
    assert.match(result.summary, /offline timed out/)
  }
})

test('completed write status remains authoritative while actual write errors still fail', async () => {
  const { canonicalizeAIToolExecutionResult: canonicalize } = await load('aiToolExecutionResult')
  for (const [tool, text] of [
    ['create_file', 'Created offline.txt'], ['edit_file', 'Edited timed out.txt'],
    ['git_commit', 'Committed (12345678): fix: offline retries timed out'],
    ['git_checkout', 'Switched to branch offline-docs']
  ]) assert.equal(canonicalize(tool, text).ok, true, tool)
  for (const [tool, text] of [
    ['create_file', 'Write failed: file system offline'],
    ['git_commit', 'Commit failed: storage write timed out'],
    ['git_checkout', 'Could not switch branch: offline'],
    ['git_stage', 'Staged 1 file(s): ["ok.txt"]. Failed: other.txt (storage offline).'],
    ['git_stage_all', 'Staged 1 file(s); failed: offline.txt.']
  ]) assert.equal(canonicalize(tool, text).ok, false, tool)
})

test('real Git push and commit producers keep denied, missing-proof and thrown outcomes failed', async () => {
  const context = {
    _gitConfirmationContext: async () => ({ workspace: 'qa', branch: 'offline-docs' }),
    _gitConfirmationScopeError: async () => null,
    _withGitConfirmationContext: value => value,
    _withGitRemoteConfirmationContext: value => value,
    _confirmToolAction: async () => true,
    _gitAuthor: () => ({ name: 'QA', email: 'qa@example.com' }),
    _gitStagedSnapshot: async () => ({ paths: ['offline.txt'], fingerprint: 'same' })
  }
  for (const value of [{ ok: true }, { ok: false, error: 'non-fast-forward' }, () => { throw new Error('node timed out') }]) {
    const result = await producer('git_push', {}, { pushRemote: value }, context)
    assert.equal(result.ok, typeof value !== 'function' && value.ok)
  }
  for (const value of ['abcdef1234', undefined, () => { throw new Error('storage offline') }]) {
    const result = await producer('git_commit', { message: 'fix: offline timeout docs' }, { commit: value }, context)
    assert.equal(result.ok, typeof value === 'string')
  }
  const rejected = await producer('git_push', {}, {}, { ...context, _confirmToolAction: async () => false })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'USER_REJECTED')
})

test('real chain-write producer and structured error envelopes retain uncertainty and rejection', async () => {
  const context = { _confirmToolAction: async () => true, _confirmMainnetChainWrite: async () => true }
  for (const value of [{ ok: true, txHash: '123' }, { ok: false, message: 'execution reverted' }, () => { throw new Error('response lost') }]) {
    const result = await producer('write_contract', { address: 'synthetic', contract_name: 'OfflineStatus', method: 'set' }, { aiPreflightTransaction: { ready: true }, aiCallMethod: value }, context)
    assert.equal(result.ok, typeof value !== 'function' && value.ok)
    if (typeof value === 'function') {
      assert.equal(result.code, 'TX_UNKNOWN')
      assert.ok(result.uncertainty)
    }
  }
  const { canonicalizeAIToolExecutionResult: canonicalize } = await load('aiToolExecutionResult')
  const { createToolErrorResult } = await load('aiTaskProtocol')
  for (const tool of ['write_contract', 'deploy_contract', 'replay_recording', 'git_push', 'git_commit']) {
    const failed = createToolErrorResult({ code: 'TX_UNKNOWN', summary: 'Sent request; final state is unknown', uncertainty: 'Query before retrying.' })
    assert.equal(canonicalize(tool, failed).ok, false, tool)
    assert.equal(canonicalize(tool, failed).uncertainty, failed.uncertainty, tool)
  }
})

test('verification package uses the actual write outcome, not a legacy display prefix', async () => {
  for (const mode of ['saved', 'rejected', 'write-failed', 'scope-changed']) {
    let written = null
    const result = await producer('prepare_verification', { address: 'TExample', network: 'nile' }, {
      aiPrepareVerification: { ok: true, contractName: 'Storage', network: 'Nile', compilerVersion: '0.8.20', package: '{"standardJsonInput":{}}' },
      exists: false,
      writeFile: (_path, content) => {
        if (mode === 'write-failed') throw new Error('quota exhausted')
        written = content
      },
      open: undefined
    }, {
      _captureFileMutationContext: async () => ({ workspace: 'qa', generation: 1 }),
      _fileMutationScopeError: async () => null,
      _wsName: async () => 'qa',
      _confirmToolAction: async () => mode !== 'rejected',
      _workspaceScopeError: async () => mode === 'scope-changed' ? 'Workspace changed while awaiting confirmation.' : null,
      _pushUndo: () => true
    })
    assert.equal(result.ok, mode === 'saved', mode)
    assert.equal(written, mode === 'saved' ? '{"standardJsonInput":{}}' : null, mode)
    if (mode === 'saved') assert.match(result.summary, /^Verification package ready for Storage/)
  }
})

test('sibling analysis and contract reads keep structured outcomes separate from returned text', async () => {
  const success = await producer('read_contract', { address: 'synthetic', contract_name: 'Status', method: 'status' }, { aiCallMethod: { ok: true, result: 'offline; retries timed out' } })
  assert.equal(success.ok, true)
  assert.match(success.summary, /offline; retries timed out/)
  const failed = await producer('read_contract', { address: 'synthetic', contract_name: 'Status', method: 'status' }, { aiCallMethod: { ok: false, message: 'node timed out' } })
  assert.equal(failed.ok, false)
  const analysis = await producer('run_static_analysis', {}, { analyze: { ok: true, count: 1, findings: [{ type: 'warning', file: 'offline.sol', warning: 'ordinary finding' }] } })
  assert.equal(analysis.ok, true)
  const contracts = await producer('list_deployable_contracts', {}, { aiListContracts: { ok: true, environment: 'vm', contracts: ['OfflineContract'] } })
  assert.equal(contracts.ok, true)
  for (const ok of [true, false]) {
    const evidence = require('../../../libs/remix-code-reader/src/services/aiSourceEvidence.cjs').createSourceEvidence()
    evidence.capture('offline_test.sol', 'contract Ordinary {}')
    const report = evidence.finish({ ok, files: 1, totalPassing: ok ? 1 : 0, totalFailing: ok ? 0 : 1, failures: ok ? [] : [{ file: 'offline_test.sol', message: 'expected true' }] })
    const result = await producer('run_tests', {}, { captureFileDisclosureContext: 'bound-public-source', aiRunTests: report })
    assert.equal(result.ok, ok)
  }
})

test('real summary-shaped history and escaped source obey the encoded evidence bound', async () => {
  const { AIConversationEvidence } = await load('aiConversationContext')
  for (const content of ['x'.repeat(30000), '\\"\n'.repeat(10000)]) {
    const evidence = new AIConversationEvidence()
    const result = await producer('read_current_file', {}, { getCurrentFile: 'large.txt', readFile: content })
    evidence.record(1, 'read_current_file', result)
    const message = evidence.message(1, '> read_current_file — preview')
    assert.ok(message.length < 14500, `encoded length ${message.length}`)
    assert.match(message, /"truncated":true/)
    assert.match(message, /Re-read the source/)
  }
})

for (const path of ['.env', '.env.local', 'keys/qa-marker.pem', 'wallet.json', 'keys\\id_ed25519']) test('AI refuses credential file before reading: ' + path, async () => {
  for (const tool of ['read_file', 'read_current_file']) {
    let reads = 0
    await assert.rejects(producer(tool, { path }, { getCurrentFile: path, readFile: () => { reads++; return 'QA_SYNTHETIC_PRIVATE_MARKER' } }), /not sent to AI/)
    assert.equal(reads, 0)
  }
})
test('AI search removes credential matches but preserves ordinary wallet source', async () => {
  const result = await producer('search_workspace', { query: 'marker' }, { readFile: 'public marker', aiSearchWorkspace: { results: [{ path: '.env', line: 1, preview: 'PRIVATE_MARKER' }, { path: 'Wallet.sol', line: 1, preview: 'public marker' }], fileMatches: 2, scannedFiles: 2 } })
  assert.doesNotMatch(result.summary, /PRIVATE_MARKER|\.env/)
  assert.match(result.summary, /Wallet.sol.*\n.*public marker/)
  const normal = await producer('read_file', { path: 'wallet.js' }, { readFile: 'export const seed = 1' })
  assert.equal(JSON.parse(normal.summary).content, 'export const seed = 1')
})


test('QA197 privacy rules distinguish ordinary source names from credential files', async () => {
  const { isPrivateAIFile } = await load('aiFilePrivacy')
  for (const file of ['Secret.sol', 'Credentials.sol', 'secrets.js', 'Wallet.sol', 'wallet.js', 'wallet.md', 'Wallet.vue', 'Wallet.svelte', 'Wallet.go', 'Wallet.sh']) assert.equal(isPrivateAIFile(file), false, file)
  for (const file of ['wallet.txt', '.secret', 'mnemonic.txt', '.env.qa', 'qa.pem', 'secrets.txt']) assert.equal(isPrivateAIFile(file), true, file)
})

test('QA197 git_diff never reads credential bodies, including tracked blobs, but preserves source diffs', async () => {
  const read = []
  const names = ['.env', '.env.qa', 'qa.pem', 'secrets.txt', '.secret', 'mnemonic.txt', 'Secret.sol']
  const methods = {
    status: names.map((name, index) => [name, index % 2, 2, index % 2]),
    resolveref: 'synthetic-head',
    readblob: ({ filepath }) => { read.push(filepath); return { blob: 'old public source' } },
    readFile: path => { read.push(path); return 'ordinary public source' }
  }
  const extras = { _decodeBlob: value => value, _looksBinary: () => false, _unifiedDiff: (_, before, after) => ({ text: before + ' => ' + after }) }
  const result = await producer('git_diff', {}, methods, extras)
  assert.equal(result.ok, true)
  assert.deepEqual(read, ['Secret.sol'])
  assert.match(result.summary, /ordinary public source/)
  assert.match(result.summary, /omitted|excluded/i)
  read.length = 0
  const denied = await producer('git_diff', { path: '.env.qa' }, methods, extras)
  assert.equal(denied.ok, false)
  assert.deepEqual(read, [])
})


test('QA197 returned: all ordinary source/test suffixes remain readable and seed containers remain private', async () => {
  const { isPrivateAIFile } = await load('aiFilePrivacy')
  for (const file of ['wallet.spec.ts', 'Wallet.t.sol', 'wallet.html', 'wallet.css', 'wallet.mjs', 'wallet.cjs', 'wallet.py', 'wallet.rs', 'wallet.vy', 'wallet.yul']) {
    const result = await producer('read_file', { path: file }, { readFile: 'ordinary public source' })
    assert.equal(JSON.parse(result.summary).content, 'ordinary public source', file)
  }
  for (const file of ['seed.txt', '.secrets', '.secrets.json', '.env.js', 'secrets.json', 'wallet.dat', 'wallet.key.js', 'wallet.pem.ts']) assert.equal(isPrivateAIFile(file), true, file)
})

test('QA250 credential contents in ordinary source paths never reach read or Git diff model results', async () => {
  const privateSource = `const OWNER_PRIVATE_KEY = "0x${'ab'.repeat(32)}";`
  for (const name of ['read_file', 'read_current_file']) {
    await assert.rejects(producer(name, { path: 'src/keys.js' }, { getCurrentFile: 'src/keys.js', readFile: privateSource }), /not sent to AI/)
  }
  const result = await producer('git_diff', {}, { status: [['src/keys.js', 1, 2, 1], ['wallet.spec.ts', 1, 2, 1]], resolveref: 'base', readblob: ({ filepath }) => ({ blob: filepath === 'src/keys.js' ? privateSource : 'before' }), readFile: path => path === 'src/keys.js' ? 'removed secret' : 'after' }, { _decodeBlob: value => value, _looksBinary: () => false, _unifiedDiff: (_path, before, after) => ({ text: before + '\n' + after }) })
  assert.doesNotMatch(result.summary, new RegExp('ab'.repeat(32)))
  assert.match(result.summary, /wallet.spec.ts/)
  assert.match(result.summary, /omitted/)
})

test('QA251 nonempty git_diff containing error-like user text remains successful source data', async () => {
  const text = '-The old server is offline\n+Connection timed out in this example'
  const result = await producer('git_diff', {}, {
    status: [['README.md', 1, 2, 1]], resolveref: 'head', readblob: () => ({ blob: 'before' }), readFile: 'after'
  }, { _decodeBlob: value => value, _looksBinary: () => false, _unifiedDiff: () => ({ text }) })
  assert.equal(result.ok, true)
  assert.match(result.summary, /Connection timed out/)
})

test('QA251 read_current_file rejects private paths before any source read', async () => {
  const reads = []
  await assert.rejects(producer('read_current_file', {}, { getCurrentFile: '.env.qa', readFile: () => { reads.push('private read'); return 'synthetic data' } }), /private|credential|not available/i)
  assert.deepEqual(reads, [], 'private buffers must not be read then filtered afterwards')
})

test('QA251 plugin reveal preserves the running AI panel on narrow layouts but selects it on desktop', async () => {
  const ts = require('typescript')
  const ast = ts.createSourceFile('Chat.jsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
  let declaration
  function visit (node) {
    if (ts.isPropertyDeclaration(node) && node.name.getText(ast) === '_revealPlugin') declaration = node.initializer.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  for (const narrow of [true, false]) {
    const calls = []
    const reveal = new Function('window', 'return function () { return (' + declaration + ') }.call(this)')
    const host = { props: { plugin: { appManager: { isActive: async () => false, activatePlugin: async name => calls.push(['activate', name]) }, call: async (...args) => calls.push(args) } } }
    await reveal.call(host, { matchMedia: () => ({ matches: narrow }) })('debugger')
    assert.deepEqual(calls, narrow ? [['activate', 'debugger']] : [['activate', 'debugger'], ['menuicons', 'select', 'debugger']])
  }
})

test('QA250 AI factory metadata diagnostics remain neutral and history can filter that status', async () => {
  const result = await producer('check_verification', { address: 'synthetic-address', network: 'nile' }, { aiCheckVerification: { ok: true, found: true, verified: false, matchMode: 'embedded-metadata', network: 'nile' } })
  assert.match(result.summary, /Metadata differs/)
  assert.match(result.summary, /not proof of executable equality/)
  assert.doesNotMatch(result.summary, /Source mismatch|Verified locally/)
  const { AI_WORKSPACE_TOOLS } = await load('toolsApi')
  assert.ok(AI_WORKSPACE_TOOLS.find(tool => tool.name === 'list_verification_history').input_schema.properties.status.enum.includes('metadata-differs'))
})

test('QA197/251 automatic current-file chat context checks both path and read bytes before model dispatch', async () => {
  const ts = require('typescript')
  const tree = ts.createSourceFile('Chat.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
  let declaration
  function visit (node) {
    if (ts.isPropertyDeclaration(node) && node.name.getText(tree) === 'getChatGPTAnswer') declaration = node.initializer.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.ok(declaration)
  const { assertPublicAIFile } = await load('aiFilePrivacy')
  const { modelRequestIssue } = await load('aiModelCapabilities')
  const { AI_ROUTE_MODE } = await load('ai-model-routing')
  for (const [file, content, allowed, expectedReads] of [
    ['.env', 'SAFE_PLACEHOLDER', false, 0],
    ['src/config.js', 'const apiKey = "qa-synthetic-private";', false, 1],
    ['Wallet.sol', 'bytes32 privateKey = keccak256(abi.encode(msg.sender));', true, 1],
    ['wallet.md', 'A public wallet integration guide.', true, 1],
    ['private-key.md', 'SAFE_PLACEHOLDER', false, 0],
    ['config.js', 'const apiKey = process.env.API_KEY\n  || "qa-synthetic-fallback";', false, 1]
  ]) {
    let reads = 0; let submissions = 0
    const requests = []; const notices = []
    const config = { revision: 1, context: 'currentFile', apiKey: 'synthetic-key', aiModelVendor: 'OpenAI', gptv: 'gpt-fixture', enableWorkspaceActions: false, enableStreaming: false }
    const host = {
      _aiRequestConfigRevision: 1, state: { chatList: [] }, chatHistoryUnavailable: () => false,
      props: { maxCodeLength: 100000, onSubmitQuestion: () => submissions++, plugin: { config: { get: () => file }, app: { fileManager: { readFile: async () => { reads++; return content } } } } },
      _captureAiRequestConfig: () => config, _resolveAiRoute: value => value,
      handleState: async (name, value) => notices.push([name, value]), setState: () => {},
      getSessionMessages: () => [], _nextChatKey: () => 1, _createProviderRequestObserver: () => () => {},
      _checkAIRequestBudget: () => true
    }
    const execute = new Function('assertPublicAIFile', 'isLocalAIProvider', 'modelRequestIssue', 'WORKSPACE_ACTION_VENDORS', 'createChatStream', 'AI_ROUTE_MODE', 'return function () { return (' + declaration + ') }.call(this)')
    const request = execute.call(host, assertPublicAIFile, () => false, modelRequestIssue, [], () => ({ fetchStreamData: async value => requests.push(value) }), AI_ROUTE_MODE)
    await request('Explain this source')
    assert.equal(reads, expectedReads, file)
    assert.equal(submissions, allowed ? 1 : 0, 'rejected context preserves the unsent question: ' + file)
    assert.equal(requests.length, allowed ? 1 : 0, file)
    if (allowed) assert.equal(requests[0].userContent, content + ' Explain this source')
    else assert.match(notices.at(-1)[1], /not sent to AI/, file)
  }
})

/* eslint-disable no-template-curly-in-string */

for (const content of [
  'postgres://user:QaReturnedUrl2026@host/db',
  'https://h:${PORT}/?client_secret=QaReturnedUrl2026',
  'https://h/#access_token=QaFragment2026',
  '<a href="https://h/?a=1&amp;token=QaAmp2026">',
  'https://mainnet.infura.io/v3/QaProviderPath2026',
  '(PASSWORD=QaGrouped2026 npm start)',
  'PASSWORD=$(tool --private-key=QaNested2026)'
]) {
  for (const decision of ['reject', 'approve', 'changed']) {
    test('QA197220285 actual read_file review ' + decision + ' ' + content, async () => {
      const { captureAIFileReview } = await load('aiFilePrivacy')
      const { reviewAIFile } = await load('aiFileReview')
      let bytes = content; let confirmations = 0; let settled = false
      const request = producer('read_file', { path: 'README.md' }, { readFile: () => bytes, captureFileDisclosureContext: 'workspace:one' }, {
        _reviewAIFile: async function (file, text) { return reviewAIFile(this, await captureAIFileReview(this, file), text) },
        _confirmToolAction: async options => {
          confirmations++
          assert.equal(settled, false, 'tool result is withheld before user decision')
          assert.equal(options.body.values.path, 'README.md', 'confirmation names the file')
          assert.equal(JSON.stringify(options.body).includes(content), false, 'confirmation does not quote credentials')
          if (decision === 'changed') bytes += ' changed while awaiting consent'
          return decision !== 'reject'
        }
      })
      request.then(() => { settled = true }, () => { settled = true })
      if (decision === 'approve') {
        const result = await request
        assert.equal(result.ok, true)
        assert.equal(JSON.parse(result.summary).content, content)
      } else {
        await assert.rejects(request, /File review was declined or changed/)
      }
      assert.equal(confirmations, 1)
    })
  }
}
