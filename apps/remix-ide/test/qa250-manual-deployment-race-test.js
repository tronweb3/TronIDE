'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const filename = path.join(__dirname, 'deployment-intent-integrity-test.js')
const source = fs.readFileSync(filename, 'utf8')
const boundary = source.indexOf("\ntest('manual deployment keeps")
assert.ok(boundary > 0)
const subject = new Module(filename, module)
subject.filename = filename; subject.paths = Module._nodeModulePaths(__dirname)
const fixtureSource = source.slice(0, boundary).replace("'./model/uups-proxy': {}", "'./model/uups-proxy': { validateConstructorArguments: () => {}, normalizeContractAddress: value => value, encodeInitializerCall: () => '', abiSignature: () => 'initialize()' }")
subject._compile(fixtureSource + '\nmodule.exports = { fixture, alerts, dialogs }', filename)
const { fixture, alerts, dialogs } = subject.exports
function make () {
  const f = fixture()
  // Match the actual UI constructor; no proxy operation has been approved.
  f.ui.proxyDeploymentInProgress = false
  f.ui.registerContractInstance = () => {}
  f.callbacks = []
  f.ui.blockchain.deployContractAndLibraries = (...args) => { f.state.calls++; f.callbacks.push(args[4]) }
  return f
}
for (const count of [1, 2, 3]) {
  test('QA250239 pending metadata accepts only one manual request from ' + count + ' clicks', async () => {
    const f = make(); const before = alerts.length
    const pending = Array.from({ length: count }, () => f.ui.createInstance(f.selected, []))
    f.state.release(); await Promise.all(pending)
    assert.equal(f.state.calls, 1)
    assert.equal(alerts.length - before, count - 1)
    for (const alert of alerts.slice(before)) assert.match(String(alert), /already in progress/i)
  })
}
test('QA250239 awaiting receipt blocks a new manual click, completion permits an explicit new request', async () => {
  const f = make(); const first = f.ui.createInstance(f.selected, [])
  f.state.release(); await first
  await f.ui.createInstance(f.selected, []); assert.equal(f.state.calls, 1)
  f.callbacks[0].finalCb(null, f.selected, 'address')
  await f.ui.createInstance(f.selected, []); assert.equal(f.state.calls, 2)
  f.callbacks[0].finalCb(new Error('late old callback'))
  await f.ui.createInstance(f.selected, []); assert.equal(f.state.calls, 2, 'old finalization cannot unlock the new request')
})
for (const mode of ['cancel', 'force-twice', 'context-change', 'review-change']) {
  test('QA250239 size-warning ' + mode + ' has one owner and one send at most', async () => {
    const f = make(); f.selected.isOverSizeLimit = () => true
    const first = f.ui.createInstance(f.selected, []); f.state.release(); await first
    const warning = dialogs.at(-1); assert.equal(warning[0], 'Contract code size over limit')
    const dialogsBefore = dialogs.length
    await f.ui.createInstance(f.selected, [])
    assert.equal(dialogs.length, dialogsBefore, 'second click must not open another send confirmation')
    if (mode === 'cancel') warning[3].fn()
    else {
      if (mode === 'context-change') f.state.epoch++
      if (mode === 'review-change') f.ui.runView.isReviewModeEnabled = () => true
      warning[2].fn(); warning[2].fn()
    }
    assert.equal(f.state.calls, mode === 'force-twice' ? 1 : 0)
    if (mode === 'force-twice') f.callbacks[0].finalCb(new Error('synthetic pre-send rejection'))
    f.ui.runView.isReviewModeEnabled = () => false
    await f.ui.createInstance(f.selected, [])
    assert.equal(dialogs.length, dialogsBefore + 1, 'settled warning must permit a new explicit attempt')
  })
}
test('QA250239 pending estimate cannot create a second request', async () => {
  const f = make(); let releaseEstimate; let entered
  const ready = new Promise(resolve => { entered = resolve })
  f.ui.runView._aiEnvironmentSnapshot = async () => ({ provider: 'vm' })
  f.ui.runView._aiEstimateDeploymentEnergy = () => new Promise(resolve => { releaseEstimate = resolve; entered() })
  const first = f.ui.createInstance(f.selected, []); f.state.release(); await ready
  const second = f.ui.createInstance(f.selected, [])
  releaseEstimate({ status: 'unavailable' }); await first
  // A buggy second invocation may be waiting on a second estimate. Settle it
  // without using a timeout as the oracle.
  await Promise.resolve(); releaseEstimate({ status: 'unavailable' }); await second
  assert.equal(f.state.calls, 1)
})
for (const mode of ['metadata-reject', 'synchronous-send-throw', 'abstract', 'context-change']) {
  test('QA250239 ' + mode + ' releases only its own preparation', async () => {
    const f = make()
    if (mode === 'metadata-reject') f.ui.runView.call = async () => { throw new Error('metadata unavailable') }
    if (mode === 'synchronous-send-throw') f.ui.blockchain.deployContractAndLibraries = () => { throw new Error('synthetic send throw') }
    if (mode === 'abstract') f.selected.bytecodeObject = ''
    const first = f.ui.createInstance(f.selected, [])
    if (mode === 'context-change') f.state.epoch++
    f.state.release(); await first.catch(error => { assert.match(error.message, /synthetic send throw/) })
    f.selected.bytecodeObject = '6000'; f.ui.runView.call = async () => null
    f.ui.blockchain.deployContractAndLibraries = () => { f.state.calls++ }
    await f.ui.createInstance(f.selected, [])
    assert.equal(f.state.calls, 1)
  })
}
test('QA250239 a pending proxy second step blocks an ordinary deployment', async () => {
  const f = make(); f.ui.proxyDeploymentInProgress = true
  const before = alerts.length
  f.state.release(); await f.ui.createInstance(f.selected, [])
  assert.equal(f.state.calls, 0); assert.equal(alerts.length, before + 1)
})

test('QA250239 stale size-warning cancellation cannot release a newer proxy operation', async () => {
  const f = make(); f.selected.isOverSizeLimit = () => true
  const first = f.ui.createInstance(f.selected, []); f.state.release(); await first
  const cancel = dialogs.at(-1)[3].fn
  cancel()
  f.ui.proxyDeploymentInProgress = true
  cancel()
  assert.equal(f.ui.proxyDeploymentInProgress, true)
})

test('QA250239 a size-warning send throw releases the pending request', async () => {
  const f = make(); f.selected.isOverSizeLimit = () => true
  const first = f.ui.createInstance(f.selected, []); f.state.release(); await first
  const warning = dialogs.at(-1); const count = dialogs.length
  f.ui.blockchain.deployContractAndLibraries = () => { throw new Error('synthetic send throw') }
  assert.throws(() => warning[2].fn(), /synthetic send throw/)
  await f.ui.createInstance(f.selected, [])
  assert.equal(dialogs.length, count + 1)
})

test('QA250239 duplicate final receipt does not add an instance twice', async () => {
  const f = make(); let registered = 0
  f.ui.registerContractInstance = () => { registered++ }
  const first = f.ui.createInstance(f.selected, []); f.state.release(); await first
  f.callbacks[0].finalCb(null, f.selected, 'address')
  f.callbacks[0].finalCb(null, f.selected, 'address')
  assert.equal(registered, 1)
})

for (const change of ['equivalent', 'equivalent-generation', 'bytecode', 'abi', 'metadata', 'source', 'version', 'in-place']) {
  test('QA250239 recompilation ' + change + ' is checked by content, not object identity', async () => {
    const f = make()
    const artifact = { abi: [], evm: { bytecode: { object: '6000' } }, metadata: 'original' }
    const compiler = {
      languageversion: '0.8.20',
      data: { contracts: { 'Identity.sol': { Identity: artifact } } },
      source: { generation: 1, target: 'Identity.sol', sources: { 'Identity.sol': { content: 'contract Identity {}' } } },
      getData () { return this.data },
      getSourceCode () { return this.source }
    }
    f.selected.compiler = compiler; f.ui.dropdownLogic.compilersArtefacts.__last = compiler
    const first = f.ui.createInstance(f.selected, [])
    const next = change === 'in-place' ? compiler : { ...compiler, data: JSON.parse(JSON.stringify(compiler.data)), source: JSON.parse(JSON.stringify(compiler.source)) }
    if (change === 'bytecode' || change === 'in-place') next.data.contracts['Identity.sol'].Identity.evm.bytecode.object = '6001'
    if (change === 'abi') next.data.contracts['Identity.sol'].Identity.abi.push({ type: 'fallback' })
    if (change === 'metadata') next.data.contracts['Identity.sol'].Identity.metadata = 'changed'
    if (change === 'equivalent-generation') next.source.generation++
    if (change === 'source') next.source.sources['Identity.sol'].content = 'contract Other {}'
    if (change === 'version') next.languageversion = '0.8.21'
    f.ui.dropdownLogic.compilersArtefacts.__last = next
    f.state.release(); await first
    assert.equal(f.state.calls, change.startsWith('equivalent') ? 1 : 0)
  })
}

for (const action of ['deploy', 'upgrade']) {
  for (const timing of ['before-dialog', 'after-dialog']) {
    test(`QA250239 ${action} proxy confirmation ${timing} cannot steal a pending ordinary request`, async () => {
      const f = make(); let first
      // A real asynchronous target inspection now precedes upgrade review.
      f.ui.runView._deploymentExecutionContext = () => ({ contextEpoch: f.state.epoch, provider: 'vm' })
      f.ui.runView._isDeploymentContextCurrent = context => context.contextEpoch === f.state.epoch
      f.ui.blockchain.web3 = () => ({ eth: { getCode: async () => '0x6000', getStorageAt: async () => '0x' + '0'.repeat(24) + 'ab'.repeat(20) } })
      const open = () => action === 'deploy'
        ? f.ui.createProxyInstance(f.selected, [], { inputs: [] }, [])
        : f.ui.createUpgradeInstance(f.selected, [], '0x' + '12'.repeat(20))
      if (timing === 'before-dialog') first = f.ui.createInstance(f.selected, [])
      const count = dialogs.length; const alertCount = alerts.length
      await open()
      if (action === 'upgrade' && timing === 'before-dialog') {
        assert.equal(dialogs.length, count, 'busy manual deployment refuses before target validation or review')
        assert.equal(alerts.length, alertCount + 1)
      } else {
        const proceed = dialogs.at(-1)[2].fn
        if (timing === 'after-dialog') first = f.ui.createInstance(f.selected, [])
        await proceed(); await proceed()
      }
      assert.equal(f.ui.proxyDeploymentInProgress, false, 'rejected proxy approval must not leave the proxy busy')
      f.state.release(); await first
      assert.equal(f.state.calls, 1)
      f.callbacks[0].finalCb(null, f.selected, 'address')
      await f.ui.createInstance(f.selected, [])
      assert.equal(f.state.calls, 2, 'ordinary success must still permit a fresh explicit deployment')
    })
  }
}
