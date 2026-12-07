'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const solc = require('solc')
const { scanCompilationArtifacts, evaluateDeploymentCompatibility, FEATURE_DEFINITIONS } = require('../src/app/lib/prague-osaka-compatibility')
const source = fs.readFileSync(path.join(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
const incomplete = { dependencies: [], workLimitReached: true }
const active = { prague: { status: 'active' }, osaka: { status: 'active' } }
const vm = { prague: { status: 'unsupported' }, osaka: { status: 'unsupported' } }
function method (name, bindings) {
  const start = source.search(new RegExp('\n  (?:async )?' + name + ' \\(')) + 1
  const end = source.slice(start + 1).search(/\n {2}(?:async )?[A-Za-z_$][\w$]* \(/)
  assert.ok(start > 0 && end > 0)
  return require('node:vm').runInNewContext('({' + source.slice(start, start + 1 + end) + '\n})', { ...bindings, loadDeploymentCompatibility: async () => require('./helpers/deployment-compatibility-fixture').deploymentCompatibilityFixture(bindings) })[name]
}
for (const prague of ['active', 'inactive', 'unknown', 'unsupported', 'checking', undefined]) {
  test(`QA259 consent policy respects both upgrade states prague=${prague}`, () => {
    for (const osaka of ['active', 'inactive', 'unknown', 'unsupported', 'checking', undefined]) {
      const result = evaluateDeploymentCompatibility(incomplete, { prague: { status: prague }, osaka: { status: osaka } })
      assert.deepEqual(result.blockers, [], 'incomplete analysis is not a known incompatibility')
      assert.equal(result.requiresConfirmation, !(prague === 'active' && osaka === 'active'))
      assert.equal(result.compatible, prague === 'active' && osaka === 'active')
      assert.ok(result.warnings.some(w => w.feature === 'analysis-limit'))
    }
  })
}
for (const feature of ['p256', 'history', 'clz']) {
  test(`QA259 known ${feature} blocker cannot be overridden as analysis uncertainty`, () => {
    const result = evaluateDeploymentCompatibility({ ...incomplete, dependencies: [FEATURE_DEFINITIONS[feature]] }, vm)
    assert.equal(result.compatible, false); assert.equal(result.requiresConfirmation, false)
    assert.equal(result.blockers[0].feature, feature)
  })
}
function compile (content, optimized) {
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Vault.sol': { content } }, settings: { optimizer: { enabled: optimized, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['evm.bytecode', 'evm.deployedBytecode'] } } } })))
  assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
  const artifact = Object.values(output.contracts['Vault.sol'])[0].evm
  return scanCompilationArtifacts({ creationBytecode: artifact.bytecode, runtimeBytecode: artifact.deployedBytecode })
}
for (const callers of [29, 30, 31]) {
  test(`QA259 ordinary shared-transfer vault with ${callers} callers can proceed without false protocol blockers`, () => {
    const content = 'pragma solidity >=0.8.0; contract QaVault { uint public value=259; function _safeTransfer(address token,address to,uint amount) internal { (bool ok,bytes memory ret)=token.call(abi.encodeWithSelector(bytes4(0xa9059cbb),to,amount)); require(ok,"transfer failed"); require(ret.length==0 || abi.decode(ret,(bool)),"bad return"); } ' + Array.from({ length: callers }, (_, i) => `function payout${i}(address t,address to,uint a) external { _safeTransfer(t,to,a); }`).join(' ') + ' }'
    for (const optimized of [false, true]) {
      const scan = compile(content, optimized)
      assert.deepEqual(scan.dependencies, [])
      assert.deepEqual(evaluateDeploymentCompatibility(scan, vm).blockers, [])
      assert.equal(evaluateDeploymentCompatibility(scan, active).compatible, true)
      assert.equal(evaluateDeploymentCompatibility(scan, vm).requiresConfirmation, scan.workLimitReached)
    }
  })
}
test('QA259 recursion plus ordinary external transfer is not a definite protocol blocker', () => {
  for (const optimized of [false, true]) {
    const scan = compile('pragma solidity >=0.8.0; contract FibPay { function fib(uint x) public pure returns(uint) {return x<2?x:fib(x-1)+fib(x-2);} function pay(address payable to) external payable {to.transfer(msg.value);} }', optimized)
    assert.deepEqual(scan.dependencies, []); assert.deepEqual(evaluateDeploymentCompatibility(scan, vm).blockers, [])
    assert.equal(evaluateDeploymentCompatibility(scan, active).compatible, true)
  }
})
// Execute the actual lazy confirmation module with only its DOM/modal boundary replaced.
function confirmation (onPrompt) {
  const filename = path.join(__dirname, '../src/app/udapp/protocol-analysis-confirmation.js')
  const Module = require('node:module'); const ts = require('typescript')
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = m.require.bind(m)
  m.require = name => {
    if (name === '../ui/modaldialog') return (_title, _body, ok, cancel) => onPrompt(ok.fn, cancel.fn)
    if (name.endsWith('/i18n/dom')) return { html: () => ({}), i18nText: x => x }
    return normal(name)
  }
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, filename)
  return m.exports
}
async function guard ({ scan = incomplete, snapshot = vm, accept = true, phase, cancel = false, loadError = false, now = 1000, expiresAt, expireInDialog = false, replaceWallet = false, checkedAt } = {}) {
  let wallet = {}; let clock = now
  let context = 'original'; let cancelled = false; let prompts = 0; let callbacks = 0; let failure; const capabilityForces = []
  const bindings = {
    Date: { now: () => clock },
    ...require('../../../libs/remix-ui/i18n/messages'),
    evaluateDeploymentCompatibility,
    formatDeploymentCompatibilityMessage: result => 'Deployment blocked: ' + result.blockers.map(b => b.message).join(' '),
    uiMessage: value => value,
    toaster: () => {},
    loadProtocolConfirmation: async () => {
      if (loadError) throw new Error('chunk unavailable')
      if (phase === 'load') context = 'changed'
      return confirmation((ok, dismiss) => { prompts++; if (phase === 'dialog') context = 'changed'; if (cancel) cancelled = true; if (expireInDialog) clock = expiresAt + 1; if (replaceWallet) wallet = {}; (accept ? ok : dismiss)() })
    }
  }
  const target = {
    blockchain: { web3: () => wallet },
    _protocolCapabilities: checkedAt === undefined ? undefined : { checkedAt },
    _deploymentBytecodeScan: () => scan,
    _deploymentCompatibilityContext: () => context,
    _setProtocolCompatibilityMessage: () => {},
    _deploymentCompatibilityUiMessage: items => items.map(i => i.message).join(' '),
    _requestProtocolCapabilities: async (force) => { capabilityForces.push(force); if (phase === 'probe') context = 'changed'; return snapshot }
  }
  await new Promise(resolve => method('_validateDeploymentCompatibility', bindings).call(target, { contractName: 'QaVault' }, error => { callbacks++; failure = error; resolve() }, { isCancelled: () => cancelled }, expiresAt))
  await new Promise(resolve => setImmediate(resolve)); return { failure, prompts, callbacks, capabilityForces }
}
test('QA259 central guard waits for explicit per-attempt consent and respects cancellation', async () => {
  for (const accept of [false, true, false]) {
    const result = await guard({ accept }); assert.equal(result.prompts, 1); assert.equal(result.callbacks, 1)
    assert.equal(Boolean(result.failure), !accept)
    if (!accept) assert.match(result.failure.message, /cancel|not submitted|nothing.*sent/i)
  }
})
test('QA259 fully activated environment and complete plain artifacts need no override', async () => {
  for (const options of [{ snapshot: active }, { scan: { dependencies: [], workLimitReached: false } }]) {
    const result = await guard(options); assert.equal(result.prompts, 0); assert.equal(result.failure, null)
  }
})
test('QA259 known unsupported dependency never opens the uncertainty override', async () => {
  const result = await guard({ scan: { ...incomplete, dependencies: [FEATURE_DEFINITIONS.p256] } })
  assert.equal(result.prompts, 0); assert.match(result.failure.message, /P-256/)
})
for (const phase of ['probe', 'load', 'dialog']) {
  test(`QA259 context changed during ${phase} cannot submit after stale consent`, async () => {
    const result = await guard({ phase }); assert.equal(result.callbacks, 1); assert.match(result.failure.message, /changed|cancelled/i)
  })
}
test('QA259 cancellation during confirmation cannot revive a cancelled AI or Recorder operation', async () => {
  const result = await guard({ cancel: true }); assert.equal(result.prompts, 1); assert.match(result.failure.message, /changed|cancelled/i)
})
test('QA259 missing confirmation UI fails closed and the next attempt can retry', async () => {
  const failed = await guard({ loadError: true }); assert.equal(failed.prompts, 0); assert.match(failed.failure.message, /chunk unavailable/)
  const next = await guard(); assert.equal(next.failure, null); assert.equal(next.prompts, 1)
})

test('QA259 attempt identity includes provider, network, endpoint, workspace, account and actual artifact', () => {
  const execution = { provider: 'injected', network: { id: 'nile' }, contextEpoch: 1, vmProfile: null, workspace: 'qa' }
  let account = 'accountA'; let key = 'endpointA'
  const read = method('_deploymentCompatibilityContext', { $: () => ({ val: () => account }) })
  const target = { _deploymentExecutionContext: () => execution, _protocolCapabilityContextKey: () => key }
  const data = { contractName: 'QaVault', dataHex: '00', contractBytecode: '00', deployedBytecode: { object: '00', sourceMap: '0:1:0' } }
  const original = read.call(target, data)
  for (const field of ['provider', 'network', 'contextEpoch', 'vmProfile', 'workspace']) {
    const before = execution[field]; execution[field] = 'changed'; assert.notEqual(read.call(target, data), original, field); execution[field] = before
  }
  account = 'accountB'; assert.notEqual(read.call(target, data), original); account = 'accountA'
  key = 'endpointB'; assert.notEqual(read.call(target, data), original); key = 'endpointA'
  for (const field of ['contractName', 'dataHex', 'contractBytecode', 'deployedBytecode', 'creationSourceMap', 'runtimeSourceMap']) {
    assert.notEqual(read.call(target, { ...data, [field]: 'changed' }), original, field)
  }
  assert.equal(read.call(target, data), original)
})

test('QA259 actual confirmation dialog resolves accept, Cancel, Escape, close and backdrop safely', async () => {
  const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa259.invalid' })
  const keys = ['window', 'document', 'Element', 'Node', 'HTMLElement', 'MutationObserver']
  const previous = keys.map(key => global[key]); keys.forEach(key => { global[key] = dom.window[key] })
  const Module = require('node:module'); const ts = require('typescript')
  const readModule = (relative, overrides = {}) => {
    const file = path.join(__dirname, '../src/app', relative)
    const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file))
    const normal = m.require.bind(m); m.require = name => Object.hasOwn(overrides, name) ? overrides[name] : normal(name)
    m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, file)
    return m.exports
  }
  try {
    const modal = readModule('ui/modaldialog.js', { './styles/modaldialog-styles': {} })
    const { confirmIncompleteDeployment } = readModule('udapp/protocol-analysis-confirmation.js', { '../ui/modaldialog': modal })
    for (const action of ['accept', 'cancel', 'escape', 'close', 'backdrop']) {
      let checked = 0
      const pending = confirmIncompleteDeployment('<img src=x onerror=alert(1)>', () => { checked++ })
      const container = document.querySelector('[data-id="modalDialogContainer"]')
      assert.ok(container); assert.equal(checked, 1)
      assert.equal(container.querySelector('img'), null, 'contract names are text, not executable markup')
      assert.match(container.textContent, /this deployment only/)
      const completed = action === 'accept' ? pending : assert.rejects(pending, /cancelled.*Nothing was sent/)
      if (action === 'escape') container.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
      else if (action === 'backdrop') container.click()
      else container.querySelector(action === 'accept' ? '#modal-footer-ok' : action === 'cancel' ? '#modal-footer-cancel' : '#modal-close').click()
      await completed; assert.equal(checked, 2); assert.equal(document.querySelector('[data-id="modalDialogContainer"]'), null)
    }
  } finally { keys.forEach((key, index) => { global[key] = previous[index] }); dom.window.close() }
})

for (const now of [999, 1000, 1001]) {
  test(`QA259 approved expiry1000 at time${now} preserves the existing inclusive boundary`, async () => {
    const result = await guard({ now, expiresAt: 1000 })
    assert.equal(Boolean(result.failure), now > 1000, result.failure?.message)
    assert.equal(result.prompts, now > 1000 ? 0 : 1)
  })
}
test('QA259 expiry or same-endpoint provider replacement during consent requires a fresh attempt', async () => {
  for (const options of [{ expireInDialog: true, expiresAt: 1000 }, { replaceWallet: true }]) {
    const result = await guard(options); assert.equal(result.prompts, 1); assert.match(result.failure.message, /expired|changed/)
  }
})

for (const age of [59999, 60000, 60001]) {
  test(`QA259 moved guard preserves60000ms capability cache boundary atage${age}`, async () => {
    const result = await guard({ now: 1000 + age, checkedAt: 1000 })
    assert.equal(result.failure, null)
    assert.deepEqual(result.capabilityForces, [age > 60000])
  })
}

// QA251 #51: no-confirmation branches have no later modal guard to mask a
// missing post-probe check. Hold the probe itself, not a timer or consent UI.
async function unconfirmedProbe (kind, change) {
  let wallet = {}; let account = 'accountA'; let cancelled = false
  let callbacks = 0; let confirmationLoads = 0; let releaseProbe; let enteredProbe
  const entered = new Promise(resolve => { enteredProbe = resolve })
  const response = new Promise(resolve => { releaseProbe = resolve })
  const context = { provider: 'injected', network: { id: 'nile' }, contextEpoch: 1, workspace: 'owned', vmProfile: null }
  const scan = kind === 'active'
    ? incomplete
    : { dependencies: [FEATURE_DEFINITIONS.modexp], workLimitReached: false }
  const snapshot = kind === 'active' ? active : { prague: { status: 'unknown' }, osaka: { status: 'unknown' } }
  const policy = evaluateDeploymentCompatibility(scan, snapshot)
  assert.equal(policy.requiresConfirmation, false)
  assert.equal(policy.compatible, true)
  if (kind === 'warnings') assert.ok(policy.warnings.length > 0)
  const bindings = {
    ...require('../../../libs/remix-ui/i18n/messages'),
    $: () => ({ val: () => account }),
    evaluateDeploymentCompatibility,
    formatDeploymentCompatibilityMessage: () => 'unexpected blocker',
    uiMessage: value => value,
    toaster: () => {},
    loadProtocolConfirmation: async () => { confirmationLoads++; assert.fail('this branch must not load confirmation UI') }
  }
  const target = {
    blockchain: { web3: () => wallet },
    _deploymentExecutionContext: () => context,
    _protocolCapabilityContextKey: () => 'same-endpoint',
    _deploymentCompatibilityContext: method('_deploymentCompatibilityContext', bindings),
    _deploymentBytecodeScan: () => scan,
    _deploymentCompatibilityUiMessage: items => items.map(item => item.message).join(' '),
    _setProtocolCompatibilityMessage: () => {},
    _requestProtocolCapabilities: () => { enteredProbe(); return response }
  }
  const pending = new Promise(resolve => method('_validateDeploymentCompatibility', bindings).call(target,
    { contractName: 'NoConfirm', dataHex: '00' }, (error, approval) => { callbacks++; resolve({ error, approval }) }, { isCancelled: () => cancelled }))
  await entered
  assert.equal(callbacks, 0, 'cannot authorize while the capability probe is pending')
  if (change === 'provider') context.provider = 'web3'
  if (change === 'wallet') wallet = {}
  if (change === 'account') account = 'accountB'
  if (change === 'cancel') cancelled = true
  releaseProbe(snapshot)
  const result = await pending
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(callbacks, 1)
  assert.equal(confirmationLoads, 0)
  return result
}

for (const kind of ['active', 'warnings']) {
  for (const change of ['provider', 'wallet', 'account', 'cancel']) {
    test(`QA251 #51 ${kind} no-confirm probe rejects ${change} change and permits a fresh stable attempt`, async () => {
      const stale = await unconfirmedProbe(kind, change)
      assert.ok(stale.error, 'a successful capability reply cannot approve an obsolete attempt')
      assert.match(stale.error.message, /context changed|cancelled/)
      assert.match(stale.error.message, /Nothing was sent/)
      assert.equal(stale.approval, undefined)
      const fresh = await unconfirmedProbe(kind, 'stable')
      assert.equal(fresh.error, null)
      assert.equal(fresh.approval.acknowledged, false)
      assert.doesNotThrow(() => fresh.approval.assertCurrent())
    })
  }
}
