'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { compileFunction } = require('node:vm')
const root = path.resolve(__dirname, '../../..')
const req = Module.createRequire(root + '/package.json')
const ts = req('typescript')
const fixture = root + '/apps/remix-ide/test/qa259-library-operation-test.js'
const source = fs.readFileSync(fixture, 'utf8')
const boundary = source.indexOf("\ntest('QA259 operation Cancel")
assert.ok(boundary > 0)
const subject = new Module(fixture, module)
subject.filename = fixture
subject.paths = Module._nodeModulePaths(path.dirname(fixture))
subject._compile(source.slice(0, boundary) + '\nmodule.exports={make,txFormat}', fixture)
const { make, txFormat } = subject.exports
const security = req(root + '/apps/remix-ide/src/blockchain/transaction-network-security')
const status = req(root + '/apps/remix-ide/src/app/ui/transaction-status')
const panelFile = root + '/apps/remix-ide/src/app/udapp/run-tab.js'
const panel = fs.readFileSync(panelFile, 'utf8')
const ast = ts.createSourceFile(panelFile, panel, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
let deploy
function visit (n) {
  if (ts.isMethodDeclaration(n) && n.name.getText(ast) === 'aiDeploy') deploy = n.getText(ast)
  ts.forEachChild(n, visit)
}
visit(ast)
assert.ok(deploy)
const method = compileFunction('return ({' + deploy + '}).aiDeploy', [
  'requireUserPermission',
  'AI_WALLET_WRITE_TIMEOUT_MS',
  'normalizeTronContractAddress',
  'transactionStatus',
  'loadAITransactionIntelligence',
  'markExternalPluginTransaction'
])(
  async () => {},
  1000,
  (x) => x,
  status,
  async () => ({ sanitizeAIErrorMessage: (e) => String(e.message || e), createAITransactionEnvironmentFingerprint: (e) => e }),
  security.markExternalPluginTransaction
)
const addr = '0x' + 'ab'.repeat(20)
const hash = 'cd'.repeat(32)
function setup () {
  const f = make()
  f.selected.bytecodeObject = f.selected.object.evm.bytecode.object
  f.selected.contract = { file: 'Root.sol' }
  const sent = []
  f.chain.runTx = (args, _confirm, _continue, _prompt, done) => {
    sent.push(args)
    done(null, { transactionHash: hash, receipt: { status: true } }, addr)
  }
  return { ...f, sent }
}
async function explicit (meta) {
  const f = setup()
  const before = JSON.stringify(f.contracts)
  const metadata = { autoDeployLib: false, linkReferences: { 'One.sol': { One: addr } } }
  const result = await new Promise((resolve) =>
    f.chain.deployContractWithLibrary(
      f.selected,
      '7',
      metadata,
      f.contracts,
      { statusCb: () => {}, finalCb: (...r) => resolve(r) },
      () => {},
      meta
    )
  )
  return { f, before, result }
}
const meta = () =>
  security.markExternalPluginTransaction({
    from: 'explicit-account',
    value: '0',
    tokenId: '0',
    tokenValue: '0',
    cancelState: { isCancelled: () => false },
    resourceEstimate: { expiresAt: 1000 },
    environmentFingerprint: { provider: 'vm' },
    compatibilityApprovalExpiresAt: 1000
  })
for (const field of [
  'from',
  'value',
  'tokenId',
  'tokenValue',
  'cancelState',
  'resourceEstimate',
  'environmentFingerprint',
  'compatibilityApprovalExpiresAt'
]) {
  test('QA275 explicit linker preserves per-call ' + field + ' rather than panel defaults', async () => {
    const input = meta()
    const { f, result, before } = await explicit(input)
    assert.equal(result[0], null)
    assert.equal(f.sent.length, 1)
    assert.equal(f.sent[0][field], input[field])
    assert.equal(JSON.stringify(f.contracts), before)
    assert.equal(result[3].transactionHash, hash)
  })
}
test('QA275 explicit linker preserves external plugin provenance', async () => {
  const { f } = await explicit(meta())
  assert.equal(security.isExternalPluginTransaction(f.sent[0]), true)
})
test('QA275 legacy manual explicit linker omits overrides without changing saved compilation', async () => {
  const { f, result, before } = await explicit(undefined)
  assert.equal(result[0], null)
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0].value == null, true)
  assert.equal(f.sent[0].from == null, true)
  assert.equal(JSON.stringify(f.contracts), before)
})
async function ai (metadata, blocked = false) {
  const f = setup()
  const calls = []
  const original = f.chain.deployContractWithLibrary.bind(f.chain)
  f.chain.deployContractWithLibrary = (...args) => {
    calls.push('explicit')
    return original(...args)
  }
  f.chain.deployContractAndLibraries = (selected, args, metadata, contracts, callbacks) => {
    calls.push('auto')
    callbacks.finalCb(null, selected, addr, { transactionHash: hash })
  }
  const tx = meta()
  const target = {
    blockchain: f.chain,
    _assertReviewModeAllowsChainWrite: () => {
      if (blocked) throw Error('Review mode')
    },
    _createAITransactionCancelState: () => tx.cancelState,
    _assertAITransactionActive: () => {},
    _assertExternalTransactionNetworkAllowed: async () => true,
    _aiAssertApprovalSnapshot: async () => ({
      from: tx.from,
      environment: tx.environmentFingerprint,
      resourceEstimate: tx.resourceEstimate,
      target: { libraryDeployment: metadata?.autoDeployLib === false ? metadata : null }
    }),
    _aiSelectedContract: () => f.selected,
    _aiTxMeta: () => ({ ...tx }),
    _aiResolveFrom: async () => tx.from,
    _aiDropdownLogic: () => ({ getCompilerContracts: () => f.contracts }),
    _aiEncodeArgs: () => '7',
    _deploymentExecutionContext: () => ({}),
    _isDeploymentContextCurrent: () => false,
    call: async () => metadata,
    logCallback: () => {}
  }
  const before = JSON.stringify(f.contracts)
  const result = await method.call(target, {
    contractName: 'Root',
    sourceFile: 'Root.sol',
    args: ['7'],
    approvalSnapshot: { resourceEstimate: { expiresAt: 1000 } },
    approvalDeadline: 1000
  })
  return { f, tx, calls, result, before }
}
for (const metadata of [null, { autoDeployLib: true }, { autoDeployLib: false, linkReferences: { 'One.sol': { One: addr } } }]) {
  test('QA275 actual AI deployment dispatch respects ' + JSON.stringify(metadata), async () => {
    const { f, calls, result, before, tx } = await ai(metadata)
    assert.equal(result.ok, true)
    assert.deepEqual(calls, [metadata?.autoDeployLib === false ? 'explicit' : 'auto'])
    assert.equal(JSON.stringify(f.contracts), before)
    if (metadata?.autoDeployLib === false) {
      assert.equal(f.sent.length, 1)
      assert.equal(f.sent[0].from, tx.from)
      assert.equal(f.sent[0].value, '0')
      assert.equal(security.isExternalPluginTransaction(f.sent[0]), true)
      const slot = f.selected.bytecodeLinkReferences['One.sol'].One[0]
      assert.equal(f.sent[0].data.dataHex.slice(slot.start * 2, (slot.start + slot.length) * 2), addr.slice(2))
    }
  })
}
test('QA275 AI Review refusal precedes both deployment paths', async () => {
  const { calls, result } = await ai({ autoDeployLib: false, linkReferences: { 'One.sol': { One: addr } } }, true)
  assert.deepEqual(calls, [])
  assert.equal(result.code, 'NOT_READY')
  assert.equal(result.nothingSent, true)
})

for (const links of [undefined, { 'One.sol': {} }, { 'One.sol': { One: '<address>' } }]) {
  test('QA275 AI invalid explicit links refuse before any transaction ' + JSON.stringify(links), async () => {
    let response
    await assert.doesNotReject(async () => { response = await ai({ autoDeployLib: false, linkReferences: links }) }, 'A proven preflight rejection must resolve NOT_READY, not reject as an unknown submission')
    const { f, calls, result } = response
    assert.deepEqual(calls, ['explicit'])
    assert.equal(f.sent.length, 0)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'NOT_READY')
    assert.equal(result.nothingSent, true)
  })
}
test('QA275 actual explicit linker post-entry transport error remains unknown', async () => {
  const f = setup()
  f.chain.runTx = (_a, _b, _c, _d, done) => done(new Error('transport interrupted'))
  const result = await new Promise((resolve) =>
    f.chain.deployContractWithLibrary(
      f.selected,
      '7',
      { linkReferences: { 'One.sol': { One: addr } } },
      f.contracts,
      { statusCb: () => {}, finalCb: (...r) => resolve(r) },
      () => {},
      meta()
    )
  )
  assert.ok(result[0])
  assert.equal(status.isPreflightRejectedBeforeBroadcast(result[3]), false)
})
for (const firstError of [true, false]) {
  test('QA275 duplicate explicit link callback cannot submit twice firstError=' + firstError, async () => {
    const f = setup()
    const original = txFormat.encodeConstructorCallAndLinkLibraries
    let callback
    const results = []
    txFormat.encodeConstructorCallAndLinkLibraries = (...a) => {
      callback = a.at(-1)
    }
    try {
      f.chain.deployContractWithLibrary(
        f.selected,
        '7',
        { linkReferences: { 'One.sol': { One: addr } } },
        f.contracts,
        { statusCb: () => {}, finalCb: (...r) => results.push(r) },
        () => {},
        meta()
      )
      callback(firstError ? new Error('link rejected') : null, { dataHex: '6000' })
      callback(null, { dataHex: '6000' })
      assert.equal(f.sent.length, firstError ? 0 : 1)
      assert.equal(results.length, 1)
    } finally {
      txFormat.encodeConstructorCallAndLinkLibraries = original
    }
  })
}
test('QA275 duplicate explicit link callback cannot resubmit a pending constructor', () => {
  const f = setup()
  const original = txFormat.encodeConstructorCallAndLinkLibraries
  let callback
  const sent = []
  const finished = []
  f.chain.runTx = (args) => sent.push(args)
  txFormat.encodeConstructorCallAndLinkLibraries = (...a) => {
    callback = a.at(-1)
  }
  try {
    f.chain.deployContractWithLibrary(
      f.selected,
      '7',
      { linkReferences: { 'One.sol': { One: addr } } },
      f.contracts,
      { statusCb: () => {}, finalCb: (...r) => finished.push(r) },
      () => {},
      meta()
    )
    callback(null, { dataHex: '6000' })
    callback(null, { dataHex: '6000' })
    assert.equal(sent.length, 1)
    assert.equal(finished.length, 0)
  } finally {
    txFormat.encodeConstructorCallAndLinkLibraries = original
  }
})

test('QA275 same-named configured libraries stay bound to their own source and never alter the compilation', async () => {
  const f = make({ contract: 'Aliases' })
  const before = JSON.stringify(f.contracts)
  const linked = { 'TwinA.sol': { Twin: addr }, 'TwinB.sol': { Twin: '0x' + 'ef'.repeat(20) } }
  const sent = []
  f.chain.runTx = (args, _confirm, _continue, _prompt, done) => { sent.push(args); done(null, { transactionHash: hash, receipt: { status: true } }, addr) }
  const result = await new Promise(resolve => f.chain.deployContractWithLibrary(f.selected, '', { autoDeployLib: false, linkReferences: linked }, f.contracts, { statusCb: () => {}, finalCb: (...r) => resolve(r) }, () => {}, meta()))
  assert.equal(result[0], null)
  assert.equal(sent.length, 1)
  for (const [file, libs] of Object.entries(linked)) {
    for (const slot of f.selected.bytecodeLinkReferences[file].Twin) {
      assert.equal(sent[0].data.dataHex.slice(slot.start * 2, (slot.start + slot.length) * 2), libs.Twin.slice(2))
    }
  }
  assert.equal(JSON.stringify(f.contracts), before)
})
