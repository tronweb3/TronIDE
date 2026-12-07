/* Exercise Blockchain.runTx itself to prove the commit-time network guard runs
 * before initiatingTransaction/rawRun and binds the fresh network snapshot. */

'use strict'

var Module = require('module')
var test = require('tape')
var networkSecurity = require('../src/blockchain/transaction-network-security')

function loadBlockchain () {
  var originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'web3') return function () {}
    if (request === 'ethereumjs-util') {
      return { toBuffer: function (value) { return value }, addHexPrefix: function (value) { return value }, BN: function () {} }
    }
    if (request === './execution-context') return { ExecutionContext: function () {} }
    if (request === './providers/vm.js' || request === './providers/injected.js' || request === './providers/node.js') return function () {}
    if (request === '@remix-project/remix-lib') {
      return {
        util: {},
        EventManager: function () {},
        helpers: { txResultHelper: function (result) { return result } },
        execution: {
          txFormat: {},
          txExecution: { checkVMError: function () { return { error: false } } },
          typeConversion: {},
          txListener: function () {},
          TxRunner: function () {},
          TxRunnerWeb3: function () {},
          txHelper: {},
          runtimeFacade: {
            createRuntimeFacade: function () {
              return {
                validateTransaction: function () { return { ok: true } },
                createTransactionSummary: function (summary) { return summary },
                createTransactionSnapshot: function (snapshot) { return snapshot },
                normalizeReceipt: function (receipt) { return receipt }
              }
            }
          }
        }
      }
    }
    return originalLoad.call(this, request, parent, isMain)
  }
  var babelRegister = require('@babel/register')
  babelRegister({
    extensions: ['.js'],
    cache: false,
    babelrc: false,
    configFile: false,
    presets: [['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }]]
  })
  var modulePath = require.resolve('../src/blockchain/blockchain')
  delete require.cache[modulePath]
  try {
    return require(modulePath)
  } finally {
    Module._load = originalLoad
    babelRegister.revert()
  }
}

function createSubject (Blockchain, network, networkError) {
  var state = { probes: 0, rawRuns: 0, initiating: 0, rawTx: null }
  var blockchain = Object.create(Blockchain.prototype)
  blockchain.transactionContextAPI = {}
  blockchain.networkStatus = { network: network }
  blockchain._networkSnapshotFresh = true
  blockchain.executionContext = {
    isVM: function () { return false },
    web3: function () { return {} },
    getProvider: function () { return 'injected' },
    detectNetwork: function (callback) {
      state.probes++
      callback(networkError || null, network)
    }
  }
  blockchain.event = {
    trigger: function (name) {
      if (name === 'initiatingTransaction') state.initiating++
    }
  }
  blockchain.txRunner = {
    rawRun: function (tx, confirmationCb, continueCb, promptCb, callback) {
      state.rawRuns++
      state.rawTx = tx
      callback(null, { receipt: { status: true, contractAddress: null }, transactionHash: '0x1' })
    }
  }
  blockchain.web3 = function () {
    return { eth: { getExecutionResultFromSimulator: async function () { return {} } } }
  }
  return { blockchain: blockchain, state: state }
}

function loadVMProvider () {
  // Exercise the production resetEnvironment and Web3 selection code. Only
  // the simulator transport is synthetic; it identifies each backend and
  // deliberately rejects if completion reads a replacement backend.
  var filename = require.resolve('../src/blockchain/providers/vm')
  var loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(require('path').dirname(filename))
  var normalRequire = loaded.require.bind(loaded)
  loaded.require = function (name) {
    if (name === '../../lib/helper') return {}
    if (name === '@remix-project/remix-simulator') {
      return {
        Provider: class {
          constructor (options) { this.options = options; this.lookups = 0 }
          async init () {}
        },
        extend: function () {}
      }
    }
    if (name === 'web3') {
      return class {
        constructor (provider) {
          this.currentProvider = provider
          this.eth = { getExecutionResultFromSimulator: async () => {
            provider.lookups++
            if (provider.failure) throw provider.failure
            if (!provider.result) throw new Error('Replacement backend must not be queried')
            return provider.result
          } }
        }
      }
    }
    return normalRequire(name)
  }
  loaded._compile(require('fs').readFileSync(filename, 'utf8'), filename)
  return loaded.exports
}

function transactionArgs () {
  return {
    from: 'TFrom',
    to: 'TTarget',
    value: '0',
    useCall: false,
    data: {
      dataHex: '00',
      funAbi: { type: 'function', name: 'set' },
      funArgs: [],
      contractBytecode: '',
      contractName: 'C',
      contractABI: [],
      timestamp: 1
    }
  }
}

function runTx (subject, args) {
  return new Promise(function (resolve) {
    subject.blockchain.runTx(args, function () {}, function () {}, function () {}, function (error, result) {
      resolve({ error: error, result: result })
    })
  })
}

test('Blockchain.runTx revalidates marked transactions at the commit boundary', async function (t) {
  var Blockchain = loadBlockchain()

  var denied = createSubject(Blockchain, { name: 'TRON', id: 'main' })
  var deniedArgs = networkSecurity.markExternalPluginTransaction(transactionArgs())
  var deniedResult = await runTx(denied, deniedArgs)
  t.ok(deniedResult.error && /allowed only on JavaScript VM, Nile, or Shasta/.test(deniedResult.error.message), 'a network switched to mainnet is rejected')
  t.equal(denied.state.probes, 1, 'the live network is probed at commit time')
  t.equal(denied.state.initiating, 0, 'a denied transaction emits no initiating event')
  t.equal(denied.state.rawRuns, 0, 'a denied transaction never reaches rawRun/signing/broadcast')

  var failedProbe = createSubject(Blockchain, { name: 'TRON', id: 'nile' }, new Error('offline'))
  var failedResult = await runTx(failedProbe, networkSecurity.markExternalPluginTransaction(transactionArgs()))
  t.ok(failedResult.error && /Could not verify the active network/.test(failedResult.error.message), 'probe errors fail closed')
  t.equal(failedProbe.state.rawRuns, 0, 'a probe error never reaches rawRun')

  var allowed = createSubject(Blockchain, { name: 'TRON', id: 'shasta' })
  var allowedResult = await runTx(allowed, networkSecurity.markExternalPluginTransaction(transactionArgs()))
  t.error(allowedResult.error, 'an allowed testnet transaction succeeds')
  t.equal(allowed.state.probes, 1, 'allowed marked transaction is revalidated once')
  t.equal(allowed.state.rawRuns, 1, 'allowed marked transaction reaches rawRun once')
  t.equal(allowed.state.rawTx.pendingTransactionSnapshot.network, 'TRON/shasta', 'fresh allowlisted network becomes the wallet snapshot baseline')

  var manual = createSubject(Blockchain, { name: 'TRON', id: 'main' })
  var manualResult = await runTx(manual, transactionArgs())
  t.error(manualResult.error, 'manual/native transaction behavior is unchanged')
  t.equal(manual.state.probes, 0, 'manual/native transaction receives no external-only probe')
  t.equal(manual.state.rawRuns, 1, 'manual/native transaction still reaches rawRun')
  t.end()
})

test('Blockchain.sendTransaction binds the allowlisted network before rawRun', async function (t) {
  var Blockchain = loadBlockchain()
  var input = { from: 'TFrom', to: 'TTarget', data: '0x00', useCall: false }
  var allowed = createSubject(Blockchain, { name: 'TRON', id: 'nile' })

  allowed.blockchain.transactionContextAPI.getReviewContext = () => ({ workspace: 'raw-plugin-owner', generation: 1, enabled: false })
  await allowed.blockchain.sendTransaction(input)
  t.equal(allowed.state.rawTx.pendingTransactionSnapshot.workspace, 'raw-plugin-owner', 'raw plugin transaction carries its originating workspace')
  t.equal(allowed.state.probes, 1, 'raw plugin transaction probes the live network')
  t.equal(allowed.state.rawRuns, 1, 'allowed raw plugin transaction reaches rawRun')
  t.equal(allowed.state.rawTx.pendingTransactionSnapshot.account, 'TFrom', 'wallet account is bound before signing')
  t.equal(allowed.state.rawTx.pendingTransactionSnapshot.network, 'TRON/nile', 'allowlisted network is bound before signing')
  t.notEqual(allowed.state.rawTx, input, 'caller payload is not mutated with host security state')
  t.notOk(input.pendingTransactionSnapshot, 'security snapshot is absent from caller-owned input')

  var denied = createSubject(Blockchain, { name: 'TRON', id: 'main' })
  var deniedError
  try {
    await denied.blockchain.sendTransaction(input)
  } catch (error) {
    deniedError = error
  }
  t.ok(deniedError && /allowed only on JavaScript VM, Nile, or Shasta/.test(deniedError.message), 'mainnet raw plugin transaction is denied')
  t.equal(denied.state.rawRuns, 0, 'denied raw plugin transaction never reaches rawRun')
  t.end()
})


test('native and raw transactions carry Review cancellation through to the runner', async function (t) {
  var Blockchain = loadBlockchain()
  var subject = createSubject(Blockchain, { name: 'TRON', id: 'nile' })
  var context = { enabled: true, provider: 'browser', workspace: 'A', generation: 1 }
  subject.blockchain.transactionContextAPI.getReviewContext = () => context
  var denied = await runTx(subject, transactionArgs())
  t.match(denied.error?.message, /blocked in Review/, 'native mutation is rejected in Review')
  t.equal(subject.state.rawRuns, 0, 'denial precedes signing and broadcast')
  try { await subject.blockchain.sendTransaction({ from: 'TFrom', to: 'TTarget' }); t.fail('raw write must reject') } catch (error) { t.match(error.message, /blocked in Review/) }
  context = { ...context, enabled: false, generation: 2 }
  var live = await runTx(subject, transactionArgs())
  t.error(live.error, 'normal native path remains available')
  t.equal(subject.state.rawTx.pendingTransactionSnapshot.workspace, 'A', 'receipt scope is bound to the initiating workspace')
  var cancellation = subject.state.rawTx.cancelState
  t.equal(cancellation.isCancelled(), false, 'runner receives a live guard')
  context = { ...context, enabled: true, generation: 3 }
  t.equal(cancellation.isCancelled(), true, 'guard cancels while signing is pending')
  context = { ...context, enabled: false, generation: 4 }
  t.equal(cancellation.isCancelled(), true, 'turning Review back off cannot authorize an old broadcast')
  var read = transactionArgs(); read.useCall = true
  context = { ...context, enabled: true, generation: 5 }
  var queried = await runTx(subject, read)
  t.error(queried.error, 'read-only contract calls remain available in Review')
  t.end()
})

test('runTx completes against its original provider after a context switch', async function (t) {
  var Blockchain = loadBlockchain()
  var unhandled = []
  var onUnhandled = error => unhandled.push(error)
  process.on('unhandledRejection', onUnhandled)
  try {
    for (const initialVM of [false, true]) {
      var subject = createSubject(Blockchain, { name: 'TRON', id: 'nile' })
      var activeVM = initialVM
      var lookups = 0
      var callbacks = 0
      var finishRunner
      var originalWeb3 = { eth: {
        getExecutionResultFromSimulator: async function () { lookups++; return { returnValue: 'original-vm-result' } }
      } }
      subject.blockchain.executionContext.isVM = () => activeVM
      subject.blockchain.web3 = () => activeVM === initialVM ? originalWeb3 : { eth: {
        getExecutionResultFromSimulator: async function () { throw new Error('Wrong provider queried') }
      } }
      subject.blockchain.txRunner.rawRun = function (tx, confirm, proceed, prompt, callback) { finishRunner = callback }
      var completed = new Promise(resolve => subject.blockchain.runTx(transactionArgs(), () => {}, () => {}, () => {}, (error, result, address, value) => {
        callbacks++
        resolve({ error, result, value })
      }))
      activeVM = !initialVM
      var receipt = { receipt: { status: true, contractAddress: '0x123' }, transactionHash: '0x1' }
      finishRunner(null, receipt)
      var result = await Promise.race([completed, new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), 100))])
      t.notOk(result.timedOut, 'completion does not starve after ' + (initialVM ? 'VM → Injected' : 'Injected → VM'))
      t.error(result.error, 'original provider result is accepted')
      t.equal(callbacks, 1, 'completion callback fires exactly once')
      t.equal(lookups, initialVM ? 1 : 0, 'only an originating VM operation queries its captured simulator')
      if (initialVM) t.equal(result.value, 'original-vm-result', 'VM return value is preserved after switching away')
    }
    t.deepEqual(unhandled, [], 'context switches do not leak an unhandled RPC rejection')
  } finally {
    process.removeListener('unhandledRejection', onUnhandled)
  }
  t.end()
})

test('runTx reports simulator processing failures once without re-running a transaction', async function (t) {
  var Blockchain = loadBlockchain()
  var subject = createSubject(Blockchain, { name: 'VM', id: 'vm' })
  var callbacks = 0
  var rawRuns = 0
  var unhandled = []
  var failure = new Error('Synthetic simulator lookup rejected')
  var onUnhandled = error => unhandled.push(error)
  process.on('unhandledRejection', onUnhandled)
  try {
    subject.blockchain.executionContext.isVM = () => true
    subject.blockchain.web3 = () => ({ eth: { getExecutionResultFromSimulator: async () => { throw failure } } })
    subject.blockchain.txRunner.rawRun = function (tx, confirm, proceed, prompt, callback) {
      rawRuns++
      var result = { receipt: { status: true }, transactionHash: '0x1' }
      callback(null, result)
      callback(null, result)
    }
    var completed = new Promise(resolve => subject.blockchain.runTx(transactionArgs(), () => {}, () => {}, () => {}, (error, result) => {
      callbacks++
      resolve({ error, result })
    }))
    var result = await Promise.race([completed, new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), 100))])
    await new Promise(resolve => setImmediate(resolve))
    t.notOk(result.timedOut, 'processing failure reaches the caller')
    t.equal(result.error, failure, 'the caller receives the original lookup error')
    t.equal(result.result?.transactionHash, '0x1', 'known transaction evidence is preserved')
    t.equal(callbacks, 1, 'duplicate runner completion does not settle twice')
    t.equal(rawRuns, 1, 'processing failure never resubmits the transaction')
    t.deepEqual(unhandled, [], 'RPC rejection is handled')
  } finally {
    process.removeListener('unhandledRejection', onUnhandled)
  }
  t.end()
})

test('runTx pins the actual VMProvider backend across profile changes and resets', async function (t) {
  var Blockchain = loadBlockchain()
  var VMProvider = loadVMProvider()
  for (const mode of ['profile', 'reset', 'unavailable']) {
    var subject = createSubject(Blockchain, { name: 'VM', id: 'vm' })
    var profile = 'fast'
    var context = subject.blockchain.executionContext
    context.isVM = () => true
    context.getProvider = () => 'vm'
    context.getCurrentFork = () => 'tron'
    context.getCurrentVMProfile = () => profile
    context.setWeb3 = function (_context, web3) { this.currentWeb3 = web3 }
    var provider = new VMProvider(context)
    provider.resetEnvironment()
    subject.blockchain.providers = { vm: provider }
    delete subject.blockchain.web3 // Use Blockchain.web3, not a test override.
    var originalWeb3 = subject.blockchain.web3()
    var originalBackend = originalWeb3.currentProvider
    originalBackend.result = { returnValue: 'original-state' }
    provider.resetEnvironment({ preserveState: true })
    t.equal(provider.web3, originalWeb3, 'same-profile preserveState leaves the captured backend intact')
    var finishRunner
    var callbacks = 0
    subject.blockchain.txRunner.rawRun = function (tx, confirm, proceed, prompt, callback) { finishRunner = callback }
    var completed = new Promise(resolve => subject.blockchain.runTx(transactionArgs(), () => {}, () => {}, () => {}, (error, result, address, value) => {
      callbacks++
      resolve({ error, result, value })
    }))
    if (mode === 'profile') profile = 'node-constraints'
    provider.resetEnvironment({ preserveState: mode === 'profile' })
    if (mode === 'unavailable') originalBackend.failure = new Error('Original VM backend unavailable')
    var receipt = { receipt: { status: true }, transactionHash: '0x123' }
    finishRunner(null, receipt)
    var result = await Promise.race([completed, new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), 100))])
    t.notOk(result.timedOut, mode + ' completion settles')
    t.notEqual(provider.web3, originalWeb3, 'production resetEnvironment creates a new Web3')
    t.equal(originalWeb3.currentProvider, originalBackend, 'the captured Web3 is not repointed')
    t.equal(originalBackend.lookups, 1, 'completion queries only its original backend')
    t.equal(provider.web3.currentProvider.lookups, 0, 'replacement VM receives no lookup for the old hash')
    t.equal(callbacks, 1, 'caller completes exactly once')
    t.equal(result.result, receipt, 'known receipt and hash are retained')
    if (mode === 'unavailable') t.equal(result.error, originalBackend.failure, 'lost original backend reports an error instead of hanging')
    else {
      t.error(result.error, 'profile/reset does not poison the old result')
      t.equal(result.value, 'original-state', 'original VM result reaches the caller')
    }
  }
  t.end()
})
