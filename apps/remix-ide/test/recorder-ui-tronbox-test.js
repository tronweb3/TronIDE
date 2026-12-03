/*
 * Focused tests for the Recorder UI's AI TronBox handoff guards. The browser
 * component is loaded with small dependency stubs so compiler-version and
 * recording-snapshot logic stay executable without a DOM or provider.
 */

'use strict'

var Module = require('module')
var test = require('tape')

function EventManager () {}

function loadRecorderUI (overrides = {}) {
  var originalLoad = Module._load
  var previousWindow = global.window
  var previousDocument = global.document
  function Plugin (profile) { this.profile = profile }
  var stubs = {
    '@remixproject/engine': { Plugin: Plugin },
    'yo-yo': function () { return {} },
    '../../../../../../libs/remix-ui/i18n/dom': { html: function () { return {} }, i18nText: function (value) { return value } },
    '@remix-project/remix-lib': { EventManager: EventManager },
    'csjs-inject': function () { return {} },
    '../styles/run-tab-styles': {},
    '../../ui/modal-dialog-custom': {},
    '../../ui/modaldialog': function () {},
    '../../ui/confirmDialog': function () {},
    '../../ui/tooltip': function () {},
    '../../../lib/helper.js': {},
    '../../../blockchain/transaction-network-security': { isExternalPluginTransaction: function () { return false } },
    jszip: function () {}
  }
  Object.assign(stubs, overrides)
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request]
    return originalLoad.call(this, request, parent, isMain)
  }
  global.window = {}
  global.document = {}
  var babelRegister = require('@babel/register')
  // This focused test supplies its own dependency stubs, so do not load the
  // repository-wide Babel config (which would pull the entire Nx/React
  // toolchain into the small CI dependency sandbox).
  babelRegister({
    extensions: ['.js'],
    cache: false,
    babelrc: false,
    configFile: false,
    plugins: ['@babel/plugin-transform-modules-commonjs']
  })
  var modulePath = require.resolve('../src/app/tabs/runTab/recorder.js')
  delete require.cache[modulePath]
  try {
    return require(modulePath)
  } finally {
    Module._load = originalLoad
    babelRegister.revert()
    if (previousWindow === undefined) delete global.window
    else global.window = previousWindow
    if (previousDocument === undefined) delete global.document
    else global.document = previousDocument
  }
}

function compilerArtefacts (versions) {
  var contracts = {}
  versions.forEach(function (version, index) {
    contracts['File' + index + '.sol'] = { ['Contract' + index]: { metadata: JSON.stringify({ compiler: { version: version } }) } }
  })
  return { __last: { getData: function () { return { contracts: contracts } }, languageversion: versions[0] } }
}

test('Recorder UI rejects mixed compiler versions instead of pinning an arbitrary one', function (t) {
  var RecorderUI = loadRecorderUI()
  var ui = Object.create(RecorderUI.prototype)
  ui.compilersArtefacts = compilerArtefacts(['0.8.20+commit.a1', '0.8.20+commit.b2'])
  t.equal(ui._compiledSolcVersion(), '0.8.20', 'compiler metadata is normalized to the shared version')

  ui.compilersArtefacts = compilerArtefacts(['0.8.20', '0.7.6'])
  t.throws(function () { ui._compiledSolcVersion() }, /multiple Solidity compiler versions/, 'mixed compiler metadata fails closed')
  t.end()
})

test('Recorder UI snapshots the approved live or workspace recording for export', async function (t) {
  var RecorderUI = loadRecorderUI()
  var liveScenario = { accounts: {}, transactions: [{ timestamp: 1, record: { type: 'function', name: 'store' } }], abis: {} }
  var live = new RecorderUI(null, null, {
    getAll: function () { return liveScenario },
    getJournalGeneration: function () { return 7 }
  }, null, { get: function () { return 'notes.txt' } }, null)
  var liveInfo = await live.aiRecordingInfo()
  t.equal(liveInfo.recordingSnapshot.source, 'current-recording', 'live journals produce a generation-bound snapshot')
  t.equal(liveInfo.recordingSnapshot.generation, 7, 'live snapshot carries the journal generation')
  t.equal(liveInfo.recordingSnapshot.scenarioContent, JSON.stringify(liveScenario), 'live snapshot carries exact scenario bytes')

  var workspaceContent = JSON.stringify({ transactions: [{ timestamp: 2, record: { type: 'constructor' } }] })
  var workspace = new RecorderUI(null, { readFile: async function () { return workspaceContent } }, {
    getAll: function () { return { transactions: [] } }
  }, null, { get: function () { return 'scenario.JSON' } }, null)
  var workspaceInfo = await workspace.aiRecordingInfo()
  t.equal(workspaceInfo.recordingSnapshot.source, 'workspace-file', 'an open scenario file is captured when the journal is empty')
  t.equal(workspaceInfo.recordingSnapshot.path, 'scenario.JSON', 'workspace snapshot binds the exact current file')
  t.equal(workspaceInfo.recordingSnapshot.scenarioContent, workspaceContent, 'workspace snapshot carries exact file bytes')

  var rejected = await workspace.aiExportTronbox({ dir: 'tronbox-project', mutationContext: { workspace: 'default', generation: 0 } })
  t.equal(rejected.ok, false, 'export without a confirmed recording snapshot is fail-closed')
  t.match(rejected.message, /confirmed recording snapshot/, 'missing snapshot explains the refusal')

  var generation = 1
  var writes = []
  var raceScenario = { accounts: {}, transactions: [{ timestamp: 3, record: { type: 'constructor', contractName: 'Storage' } }], abis: {} }
  var raceRecorder = new RecorderUI(null, {
    captureWorkspaceMutationContext: function () { return { workspace: 'default', generation: 0 } },
    exists: async function () { return false },
    writeFile: async function (path) {
      writes.push(path)
      generation = 2
    }
  }, {
    getAll: function () { return raceScenario },
    getJournalGeneration: function () { return generation }
  }, null, { get: function () { return null } }, null)
  raceRecorder._tronboxNetworkMetadata = async function () { return { source: 'unknown', provider: 'unknown', name: null, id: null } }
  raceRecorder._buildTronboxFiles = async function () {
    return {
      'tronide-export.json': JSON.stringify({ solc: { version: '0.8.20' }, network: {}, scenarioSource: {} }),
      'migrations/2_deploy_contracts.js': '// migration'
    }
  }
  var raceInfo = await raceRecorder.aiRecordingInfo()
  var raced = await raceRecorder.aiExportTronbox({
    dir: 'tronbox-project',
    expectedRecording: raceInfo.recordingSnapshot,
    expectedState: { hadDir: false, files: [] },
    mutationContext: { workspace: 'default', generation: 0 }
  })
  t.equal(raced.ok, false, 'a recording change during export stops the batch')
  t.equal(writes.length, 1, 'the race stops before the next file write')
  t.match(raced.message, /recording changed/, 'the race result identifies the stale approval')
  t.end()
})

test('TronBox export refuses duplicate artifact names before delivering an ambiguous migration', async function (t) {
  var RecorderUI = loadRecorderUI()
  var sources = {
    'A.sol': 'pragma solidity ^0.8.0; contract Twin { function first() external {} }',
    'B.sol': 'pragma solidity ^0.8.0; contract Twin { function second() external {} }'
  }
  var ui = Object.create(RecorderUI.prototype)
  ui.fileManager = { fileProviderOf: function () { return { copyFolderToJson: async function (_, visit) { for (var path of Object.keys(sources)) visit({ path: path, content: sources[path] }) } } } }
  var scenario = { transactions: [{ timestamp: 1, record: { type: 'constructor', contractName: 'Twin', compiler: { version: '0.8.20', settings: {} }, parameters: [] } }] }
  try { await ui._buildTronboxFiles(scenario); t.fail('ambiguous export must be rejected') } catch (error) { t.match(error.message, /Duplicate contract name.*Twin/, 'explains which name cannot be represented by TronBox artifacts') }
  sources['B.sol'] = 'pragma solidity ^0.8.0; // contract Twin {}\ncontract Unique { string constant note = "contract Twin {}"; }'
  var files = await ui._buildTronboxFiles(scenario)
  t.ok(files['contracts/A.sol'], 'the ordinary project still exports')
  t.ok(files['contracts/B.sol'], 'comments and strings cannot create false duplicate declarations')
  t.end()
})

test('TronBox export includes open editor buffers without writing to the source workspace', async function (t) {
  var RecorderUI = loadRecorderUI()
  var source = 'pragma solidity ^0.8.0; contract BufferSource {}'
  var latest = source + '\n// unsaved edit'
  var ui = Object.create(RecorderUI.prototype)
  ui.fileManager = {
    openedFiles: { 'Source.sol': {} },
    editor: { get: function (path) { return path === 'Source.sol' ? latest : null } },
    fileProviderOf: function () { return { copyFolderToJson: async function (_, visit) { visit({ path: 'Source.sol', content: source }) } } }
  }
  var scenario = { transactions: [{ timestamp: 1, record: { type: 'constructor', contractName: 'BufferSource', compiler: { version: '0.8.20', settings: {} } } }] }
  var files = await ui._buildTronboxFiles(scenario)
  t.equal(files['contracts/Source.sol'], latest, 'delivered sources reflect the editor, including unsaved changes')
  t.equal(source, 'pragma solidity ^0.8.0; contract BufferSource {}', 'read-only export does not force a workspace write')
  t.end()
})

test('feature-loaded TronBox assembly preserves compiler metadata and delivered project files', async function (t) {
  var RecorderUI = loadRecorderUI()
  var ui = Object.create(RecorderUI.prototype)
  ui.fileManager = { fileProviderOf: function () { return { copyFolderToJson: async function () {} } } }
  for (var settings of [null, { optimizer: { enabled: true, runs: 321 }, evmVersion: 'paris' }]) {
    var scenario = { compilerVersion: '0.8.20', compilerSettings: settings, transactions: [] }
    var files = await ui._buildTronboxFiles(scenario)
    t.deepEqual(Object.keys(files).sort(), ['.gitignore', 'README.md', 'contracts/Migrations.sol', 'migrations/1_initial_migration.js', 'migrations/2_deploy_contracts.js', 'sample-env', 'tronbox-config.js', 'tronide-export.json'], 'all eight handoff files are delivered')
    var metadata = JSON.parse(files['tronide-export.json'])
    t.equal(metadata.solc.version, '0.8.20', 'metadata retains the recorded compiler version')
    var context = { module: { exports: {} }, process: { env: {} } }
    require('vm').runInNewContext(files['tronbox-config.js'], context)
    var solc = JSON.parse(JSON.stringify(context.module.exports.compilers.solc))
    t.deepEqual(solc, { version: '0.8.20', ...(settings ? { settings: settings } : {}) }, 'the actual generated config retains compiler settings, including their absence')
    t.equal(files['README.md'].includes('Compiler settings were not recorded.'), !settings, 'README guidance agrees with the generated compiler configuration')
  }
  t.end()
})

test('panel accepts uppercase saved JSON recordings just like replay and AI export', async function (t) {
  var alerts = []
  var RecorderUI = loadRecorderUI({ '../../ui/modal-dialog-custom': { alert: function (message) { alerts.push(message) } }, '../../ui/tooltip': function () {} })
  for (var filename of ['scenario.json', 'SCENARIO.JSON']) {
    var scenario = { transactions: [{ timestamp: 1, record: { type: 'constructor', contractName: 'Source' } }] }
    var ui = new RecorderUI(null, { readFile: async function () { return JSON.stringify(scenario) } }, { getAll: function () { return { transactions: [] } } }, null, { get: function () { return filename } })
    var captured = null
    ui._tronboxNetworkMetadata = async function () { return {} }
    ui._buildTronboxFiles = async function (value) { captured = value; throw new Error('STOP_BEFORE_DOWNLOAD') }
    await ui.exportTronboxProject()
    t.deepEqual(captured, scenario, filename + ' reaches the same export builder')
  }
  t.end()
})

test('TRONIDE-252: AI replay promises and timeout cancellation belong to their own model batch', async function (t) {
  const { EventManager, loadRecorderModel } = require('./helpers/recorder-model-fixture')
  const Recorder = loadRecorderModel()
  const RecorderUI = loadRecorderUI()
  const pending = []
  const blockchain = { event: new EventManager(), runTx: (...args) => pending.push(args[4]) }
  const recorder = new Recorder(blockchain)
  const raw = JSON.stringify({ transactions: [{ timestamp: 1, record: { from: 'TSender', to: 'TExisting', type: 'function', name: 'set', inputs: '()', parameters: [], abi: 'a' } }], abis: { a: [{ type: 'function', name: 'set', inputs: [] }] } })
  const ui = new RecorderUI(blockchain, { readFile: async () => raw }, recorder)
  const originalSetTimeout = global.setTimeout
  const originalClearTimeout = global.clearTimeout
  const timers = []
  global.setTimeout = (fn) => { timers.push(fn); return timers.length }
  global.clearTimeout = () => {}
  try {
    const oldPromise = ui.aiRunScenario()
    await Promise.resolve()
    blockchain.event.trigger('contextChanged', [])
    let newSettled = false
    const newPromise = ui.aiRunScenario().then(result => { newSettled = true; return result })
    await Promise.resolve()
    pending[0](null, {})
    const oldResult = await oldPromise
    t.equal(oldResult.ok, false, 'old tool call reports its own context cancellation')
    t.equal(newSettled, false, 'old completion cannot resolve the new AI tool call')
    recorder.event.trigger('replayEnded', [null])
    await Promise.resolve(); await Promise.resolve()
    t.equal(newSettled, false, 'unscoped completion cannot settle the current AI caller')
    timers[0]()
    t.equal(recorder.data._abortReplay, null, 'even a queued old timeout cannot cancel the new replay')
    pending[1](null, {})
    const newResult = await newPromise
    t.equal(newResult.ok, true, 'new tool call waits for and reports its actual successful completion')
    t.equal(newResult.txCount, 1, 'new tool call keeps its own result')
  } finally {
    global.setTimeout = originalSetTimeout
    global.clearTimeout = originalClearTimeout
  }
  t.end()
})

test('TRONIDE-250: saving can explicitly exclude failed records without changing the live journal', function (t) {
  const RecorderUI = loadRecorderUI()
  const live = { transactions: [{ timestamp: 1, record: { name: 'set', failed: true } }, { timestamp: 2, record: { name: 'set' } }], abis: { a: [] }, accounts: { 0: 'TSender' } }
  const writes = []
  const provider = { type: 'browser', _exists: () => false, set: (path, content, cb) => { writes.push(JSON.parse(content)); cb(); return true } }
  const ui = new RecorderUI(null, { currentPath: () => '', fileProviderOf: () => provider, openFileContent: () => true }, { getAll: () => live })
  ui.saveScenario((path, done, snapshot) => {
    t.equal(snapshot.transactions.length, 2, 'prompt receives the same immutable snapshot that will be saved')
    live.transactions.push({ timestamp: 3, record: { name: 'new-live-transaction' } })
    done('filtered.json', { excludeFailed: true })
  }, error => t.error(error))
  t.deepEqual(writes[0].transactions, [live.transactions[1]], 'explicit exclusion removes only previously failed records from the approved snapshot')
  t.deepEqual(writes[0].accounts, live.accounts, 'scenario account metadata remains intact')
  t.equal(live.transactions.length, 3, 'saving never removes live records or newer transactions')
  ui.saveScenario((path, done) => done('all.json'), error => t.error(error))
  t.equal(writes[1].transactions.length, 3, 'default save preserves every record, including failures')
  live.transactions = [live.transactions[0]]
  ui.saveScenario((path, done) => done('empty.json', { excludeFailed: true }), error => t.match(error, /No transactions remain/))
  t.equal(writes.length, 2, 'all-failed recordings cannot silently produce an empty scenario')
  t.end()
})

test('QA251 R11: the actual RunTab clear event re-enables replay for the current JSON file', function (t) {
  const fs = require('fs'); const path = require('path'); const babel = require('@babel/core')
  const { EventManager, loadRecorderModel } = require('./helpers/recorder-model-fixture')
  const source = fs.readFileSync(path.resolve(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
  // Reuse the parser already installed by the isolated core CI job. Do not
  // silently depend on the full workspace's TypeScript development toolchain.
  const tree = babel.parseSync(source, { babelrc: false, configFile: false, parserOpts: { plugins: ['jsx'] } })
  let method; let instancesMethod
  babel.traverse(tree, {
    ClassMethod ({ node }) {
      if (node.key.name === 'renderRecorder') method = source.slice(node.start, node.end)
      if (node.key.name === 'renderInstanceContainer') instancesMethod = source.slice(node.start, node.end)
    }
  })
  const render = new Function('yo', 'Recorder', 'RecorderUI', 'return ({' + method + '}).renderRecorder')(() => ({}), loadRecorderModel(), loadRecorderUI({ '@remix-project/remix-lib': { EventManager } }))
  const host = { event: new EventManager(), blockchain: { event: new EventManager() }, _registerExternalListener: (events, name, cb) => events.register(name, cb) }
  // eslint-disable-next-line no-new-func -- Execute the AST-selected checked-in consumer, not copied behavior.
  const renderInstances = new Function('yo', 'css', 'i18nText', 'return ({' + instancesMethod + '}).renderInstanceContainer')(() => ({ appendChild () {} }), {}, value => value)
  host._createCollapsibleModule = options => options
  host._pendingDeploymentRecovery = new Map([['owned-pending-hash', { name: 'PendingContract' }]])
  renderInstances.call(host)
  render.call(host, {}, { events: new EventManager() }, { get: () => 'scenario.json' }, () => {})
  const recorder = host.recorderInterface.recorder
  recorder.data._replay = true; recorder.event.trigger('replayStarted', [])
  t.equal(host.recorderInterface.runButton.disabled, true, 'running replay disables the button')
  host.event.trigger('clearInstance', [])
  t.equal(recorder.data._replay, false, 'Clear ends the active replay owner')
  t.equal(host.recorderInterface.runButton.disabled, false, 'Clear refreshes the actual replay button')
  t.equal(host._pendingDeploymentRecovery.size, 0, 'Clear also retires pending deployment reconstruction')
  host.event.trigger('clearInstance', [])
  t.equal(host._pendingDeploymentRecovery.size, 0, 'a repeated Clear cannot resurrect the recovery queue')
  t.end()
})
