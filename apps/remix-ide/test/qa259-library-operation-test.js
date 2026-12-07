'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const Module = require('node:module')
const ts = require('typescript')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const txFormat = require('../../../libs/remix-lib/src/execution/txFormat.ts')
const solc = require('solc')
const compatibility = require('../src/app/lib/prague-osaka-compatibility')
const messages = require('../../../libs/remix-ui/i18n/messages')
const status = require('../src/app/ui/transaction-status')
const original = fs.readFileSync(path.resolve(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
const panel = fs.readFileSync(path.resolve(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
const moduleRoot = path.resolve(__dirname, '../src')
function method (name, bindings) {
  const start = panel.search(new RegExp('\n  (?:async )?' + name + ' \\(')) + 1
  const end = panel.slice(start + 1).search(/\n {2}(?:async )?[A-Za-z_$][\w$]* \(/)
  assert.ok(start > 0 && end > 0)
  return vm.runInNewContext('({' + panel.slice(start, start + 1 + end) + '\n})', bindings)[name]
}
const stubs = {}
for (const match of original.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
stubs['ethereumjs-util'] = require('ethereumjs-util')
stubs.async = require('async')
stubs['../app/lib/workspace-output-scopes'] = require('../src/app/lib/workspace-output-scopes')
stubs['@remix-project/remix-lib'] = { execution: { runtimeFacade: {}, txFormat }, helpers: {} }
for (const file of ['../app/ui/transaction-status', '../app/tabs/runTab/model/recorded-compiler', './transaction-network-security', '../app/lib/transaction-attempt-context']) stubs[file] = require(path.resolve(moduleRoot, 'blockchain', file))
if (fs.existsSync(path.join(moduleRoot, 'blockchain/deployment-operation-context.js'))) stubs['./deployment-operation-context'] = require(path.join(moduleRoot, 'blockchain/deployment-operation-context.js'))
const filename = path.join(moduleRoot, 'blockchain/blockchain.js')
const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename))
let rejectOperationLoad = false
let operationLoads = 0
const normal = m.require.bind(m); m.require = name => {
  if (name === './deployment-operation.js') operationLoads++
  if (name === './deployment-operation.js' && rejectOperationLoad) throw new Error('operation chunk unavailable')
  return Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
}
m._compile(ts.transpileModule(original, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, filename)
const Blockchain = m.exports
const sources = {
  'One.sol': 'pragma solidity ^0.8.0; library One { function a() public pure returns(uint) { return 1; } }',
  'Two.sol': 'pragma solidity ^0.8.0; library Two { function b() public view returns(uint) { (bool ok,)=address(0x100).staticcall(""); return ok?2:0; } }',
  'TwinA.sol': 'pragma solidity ^0.8.0; library Twin { function a() public pure returns(uint) {return 1;} }',
  'TwinB.sol': 'pragma solidity ^0.8.0; library Twin { function a() public pure returns(uint) {return 2;} }',
  'Outer.sol': 'pragma solidity ^0.8.0; import "./One.sol"; library Outer {function a() public view returns(uint){return One.a()+2;}}',
  'Nested.sol': 'pragma solidity ^0.8.0; import "./Outer.sol"; import "./One.sol"; contract Nested {uint public v;constructor(){v=Outer.a()+One.a();}}',
  'Aliases.sol': 'pragma solidity ^0.8.0; import {Twin as A} from "./TwinA.sol"; import {Twin as B} from "./TwinB.sol"; contract Aliases {uint public v; constructor(){v=A.a()+B.a();}}',
  'Root.sol': 'pragma solidity ^0.8.0; import "./One.sol"; contract Root { uint public v; constructor(uint initial) { v=One.a()+initial; } function fib(uint x) public pure returns(uint) { return x<2?x:fib(x-1)+fib(x-2); } function pay(address payable to) external payable { to.transfer(msg.value); } }',
  'Known.sol': 'pragma solidity ^0.8.0; import "./One.sol"; contract Known { constructor() { One.a(); (bool ok,)=address(0x100).staticcall(""); require(ok); } }',
  'Graph.sol': 'pragma solidity ^0.8.0; import "./One.sol"; import "./Two.sol"; contract Graph { uint public v; constructor(){v=One.a()+Two.b();} }'
}
const compiled = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: Object.fromEntries(Object.entries(sources).map(([name, content]) => [name, { content }])), settings: { evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } } })))
assert.deepEqual((compiled.errors || []).filter(error => error.severity === 'error'), [])
function make (options = {}) {
  const contracts = JSON.parse(JSON.stringify(compiled.contracts))
  const name = options.contract || 'Root'
  const object = contracts[name + '.sol'][name]
  const selected = { name, object, abi: object.abi, deployedBytecode: object.evm.deployedBytecode, bytecodeLinkReferences: object.evm.bytecode.linkReferences, getConstructorInterface: () => object.abi.find(abi => abi.type === 'constructor') || { type: 'constructor', inputs: [] } }
  const chain = Object.create(Blockchain.prototype)
  const context = { provider: 'vm', contextEpoch: 1, workspace: 'owned', network: { id: 'nile' }, vmProfile: 'tron' }
  let wallet = {}; let account = 'accountA'; let clock = options.now ?? 999
  const prompts = []; const sent = []; const toast = []; const calls = []; const libraryApprovals = []; let probes = 0
  const target = {
    blockchain: chain,
    _deploymentExecutionContext: () => context,
    _protocolCapabilityContextKey: () => 'owned-endpoint',
    _deploymentCompatibilityUiMessage: items => items.map(item => item.message).join(' '),
    _setProtocolCompatibilityMessage: () => {},
    _requestProtocolCapabilities: async () => {
      if (options.duringProbe) options.duringProbe(context)
      probes++
      return options.capabilities ? options.capabilities(probes) : { prague: { status: 'unsupported' }, osaka: { status: 'unsupported' } }
    }
  }
  const bindings = {
    Date: { now: () => clock },
    $: () => ({ val: () => account }),
    ...messages,
    ...compatibility,
    uiMessage: text => text,
    toaster: value => toast.push(typeof value === 'string' ? value : messages.englishMessage(value)),
    loadProtocolConfirmation: async () => ({
      confirmIncompleteDeployment: async (contract, assertCurrent) => {
        assertCurrent(); prompts.push({ contract, sent: sent.length })
        if (options.duringDialog) options.duringDialog({ context, selected, contracts })
        assertCurrent()
        if (options.accept === false) throw messages.uiError('Deployment cancelled. Nothing was sent.')
      }
    })
  }
  target._deploymentCompatibilityContext = method('_deploymentCompatibilityContext', bindings)
  // The production guard may move to a lazy file. Execute that file, not a
  // copied implementation; only capability/UI/time boundaries are replaced.
  const guardFile = path.join(moduleRoot, 'app/udapp/deployment-compatibility.js')
  let validate
  if (fs.existsSync(guardFile)) {
    const guardModule = { exports: {} }
    const requireGuard = Module.createRequire(guardFile)
    const read = name => {
      if (name === './protocol-analysis-confirmation.js') return { confirmIncompleteDeployment: async (...args) => (await bindings.loadProtocolConfirmation()).confirmIncompleteDeployment(...args) }
      if (name === '../ui/tooltip') return bindings.toaster
      return requireGuard(name)
    }
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(guardFile, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, { module: guardModule, exports: guardModule.exports, require: read, Date: bindings.Date, console, Promise })
    target._deploymentBytecodeScan = guardModule.exports.scanDeploymentBytecode
    validate = guardModule.exports.validateDeploymentCompatibility
  } else {
    target._deploymentBytecodeScan = method('_deploymentBytecodeScan', bindings)
    validate = method('_validateDeploymentCompatibility', bindings)
  }
  chain.web3 = () => wallet
  chain.transactionContextAPI = {
    confirmAutomaticLibraryDeployment: async (plan, assertCurrent) => {
      assertCurrent()
      libraryApprovals.push({ ...plan, sent: sent.length })
      if (options.duringLibraryApproval) await options.duringLibraryApproval({ context, selected, contracts, setAccount: value => { account = value } })
      assertCurrent()
      if (options.acceptLibraries === false) throw messages.uiError('Deployment cancelled. Nothing was sent.')
    },
    getReviewContext: () => ({ enabled: false, provider: context.provider, workspace: context.workspace, generation: context.contextEpoch }),
    getDeploymentCompatibilityContext: () => target._deploymentCompatibilityContext(),
    validateDeploymentCompatibility: (data, done, cancel, expires) => { calls.push(data.contractName); return validate.call(target, data, done, cancel, expires) }
  }
  chain.runTx = (args, _confirm, _continue, _prompt, done) => {
    if (options.beforeValidate) options.beforeValidate({ args, sent, contracts })
    chain.transactionContextAPI.validateDeploymentCompatibility(args.data, error => {
      if (error) return done(error, { compatibilityRejected: true, broadcastStarted: false, nothingSent: true })
      sent.push({ name: args.data.contractName, data: args.data, prompts: prompts.length })
      if (options.afterSend) options.afterSend({ context, sent, setClock: value => { clock = value }, setWallet: value => { wallet = value }, setAccount: value => { account = value } })
      const result = { transactionHash: String(sent.length).repeat(64), receipt: { status: true, contractAddress: '0x' + String(sent.length).repeat(40) } }
      if (options.alterResult) options.alterResult(result, sent)
      done(null, result)
    }, args.cancelState, args.compatibilityApprovalExpiresAt)
  }
  return {
    chain,
    target,
    selected,
    contracts,
    prompts,
    libraryApprovals,
    sent,
    calls,
    toast,
    context,
    setAccount: value => { account = value },
    run: (args = name === 'Root' ? '7' : '', expiresAt = options.expiresAt) => {
      const metadata = options.txMeta || {}
      metadata.compatibilityApprovalExpiresAt = expiresAt
      return new Promise(resolve => chain.deployContractAndLibraries(selected, args, null, contracts, { statusCb: () => {}, finalCb: (...result) => resolve(result) }, undefined, metadata))
    },
    validate: data => new Promise(resolve => chain.transactionContextAPI.validateDeploymentCompatibility(data, error => resolve(error)))
  }
}
test('QA259 operation Cancel before main consent sends no library or constructor and has no-submission proof', async () => {
  const f = make({ accept: false }); const result = await f.run()
  assert.ok(result[0]); assert.equal(f.prompts.length, 1)
  assert.equal(f.sent.length, 0, 'Cancel must precede the first fee-bearing library transaction')
  assert.equal(f.prompts[0].sent, 0)
  assert.equal(status.isCompatibilityRejectedBeforeBroadcast(result[3]), true)
})
test('QA259 operation approval is before first library, prompts once, and preserves exact constructor arguments', async () => {
  const f = make(); const result = await f.run()
  assert.equal(result[0], null)
  assert.equal(f.prompts.length, 1)
  assert.equal(f.prompts[0].sent, 0)
  assert.deepEqual(f.sent.map(tx => tx.name), ['One', 'Root'])
  assert.ok(f.sent.every(tx => tx.prompts === 1))
  assert.ok(f.sent[1].data.dataHex.endsWith('7'.padStart(64, '0')))
})
test('QA259 known main dependency refuses before any linked library fee and never offers override', async () => {
  const f = make({ contract: 'Known' }); const result = await f.run()
  assert.match(String(result[0]), /P-256/); assert.equal(f.sent.length, 0); assert.equal(f.prompts.length, 0)
})
test('QA259 later known library dependency preflights the graph before any earlier plain library fee', async () => {
  const f = make({ contract: 'Graph' }); const result = await f.run()
  assert.match(String(result[0]), /P-256/); assert.equal(f.sent.length, 0)
})
for (const field of ['provider', 'network', 'contextEpoch', 'workspace', 'vmProfile']) {
  test(`QA259 operation context ${field} changed in consent cannot send a library`, async () => {
    const f = make({ duringDialog: ({ context }) => { context[field] = 'changed' } }); const result = await f.run()
    assert.ok(result[0]); assert.equal(f.sent.length, 0)
    assert.equal(status.isCompatibilityRejectedBeforeBroadcast(result[3]), true)
  })
}
for (const now of [999, 1000, 1001]) {
  test(`QA259 operation expiry1000 at${now} preserves inclusive approval boundary`, async () => {
    const f = make({ now, expiresAt: 1000 }); const result = await f.run()
    assert.equal(Boolean(result[0]), now > 1000)
    assert.equal(f.sent.length, now > 1000 ? 0 : 2)
  })
}
test('QA259 context change after first library preserves prior effect and never claims whole operation sent nothing', async () => {
  const f = make({ afterSend: ({ context, sent }) => { if (sent.length === 1) context.contextEpoch++ } }); const result = await f.run()
  assert.ok(result[0]); assert.equal(f.sent.length, 1)
  assert.equal(result[3]?.priorTransactions, true)
  assert.equal(status.isCompatibilityRejectedBeforeBroadcast(result[3]), false)
  assert.match(String(result[0]), /earlier|already|previous/i)
  assert.ok(f.toast.every(message => !/Nothing was sent\.(?!.*earlier|.*already|.*previous)/i.test(message)))
})
test('QA259 later operation and copied transaction data cannot reuse a previous operation consent', async () => {
  const f = make(); assert.equal((await f.run())[0], null)
  const data = f.sent.at(-1).data
  const count = f.prompts.length
  await f.validate(data)
  assert.equal(f.prompts.length, count + 1, 'same object replay must need fresh consent')
  await f.validate({ ...data, compatibilityApproved: true })
  assert.equal(f.prompts.length, count + 2, 'clones and serializable properties cannot bypass consent')
  assert.equal((await f.run())[0], null)
  assert.equal(f.prompts.length, count + 3, 'new operation must be acknowledged again')
})

test('QA259 source artifact changed during risk confirmation rejects before all library fees', async () => {
  const f = make({ duringDialog: ({ selected }) => { selected.object.evm.bytecode.object = '60006000' } })
  const result = await f.run()
  assert.ok(result[0]); assert.equal(f.sent.length, 0)
  assert.equal(status.isCompatibilityRejectedBeforeBroadcast(result[3]), true)
})
for (const change of ['argument', 'opcode']) {
  test(`QA259 linked main ${change} mutation cannot reuse the operation acknowledgement`, async () => {
    const f = make({
      beforeValidate: ({ args }) => {
        if (args.data.contractName !== 'Root') return
        if (change === 'argument') args.data.dataHex = args.data.dataHex.slice(0, -64) + '9'.padStart(64, '0')
        else args.data.dataHex = '61' + args.data.dataHex.slice(2)
      }
    })
    const result = await f.run()
    assert.ok(result[0]); assert.equal(f.sent.length, 1)
    assert.equal(result[3]?.priorTransactions, true)
    assert.equal(result[3]?.libraryTransactions[0].transactionHash, '1'.repeat(64))
  })
}
for (const change of ['wallet', 'account', 'expiry']) {
  test(`QA259 ${change} changed after a library keeps its hash and stops the main`, async () => {
    const f = make({
      expiresAt: 1000,
      afterSend: ({ sent, setWallet, setAccount, setClock }) => {
        if (sent.length !== 1) return
        if (change === 'wallet') setWallet({})
        else if (change === 'account') setAccount('accountB')
        else setClock(1001)
      }
    })
    const result = await f.run()
    assert.ok(result[0]); assert.equal(f.sent.length, 1)
    assert.equal(result[3]?.priorTransactions, true)
    assert.equal(result[3]?.libraryTransactions[0].transactionHash, '1'.repeat(64))
    assert.equal(status.isCompatibilityRejectedBeforeBroadcast(result[3]), false)
  })
}
test('QA259/271 each separately acknowledged deployment gets fresh operation-scoped libraries', async () => {
  const f = make()
  assert.equal((await f.run())[0], null)
  assert.equal((await f.run())[0], null)
  assert.deepEqual(f.sent.map(tx => tx.name), ['One', 'Root', 'One', 'Root'])
  assert.equal(f.prompts.length, 2)
})
test('QA259 identical short library names remain bound to their exact compilation objects', async () => {
  const f = make({ contract: 'Aliases' }); const result = await f.run()
  assert.equal(result[0], null)
  assert.deepEqual(f.sent.map(tx => tx.name), ['Twin', 'Twin', 'Aliases'])
  assert.notEqual(f.sent[0].data.dataHex, f.sent[1].data.dataHex)
  assert.equal(f.prompts.length, 0)
})
test('QA259 copied ABI from another same-named library cannot obtain that library consent', async () => {
  const f = make({
    contract: 'Aliases',
    beforeValidate: ({ args, contracts }) => {
      if (args.data.contractName === 'Twin') args.data.contractABI = contracts['TwinB.sol'].Twin.abi
    }
  })
  const result = await f.run()
  assert.ok(result[0]); assert.equal(f.sent.length, 0)
})

test('QA259 provider context captured before lazy loading cannot silently move to a later environment', async () => {
  const f = make(); const pending = f.run(); f.context.contextEpoch++
  const result = await pending
  assert.ok(result[0]); assert.equal(f.sent.length, 0)
  assert.equal(status.isCompatibilityRejectedBeforeBroadcast(result[3]), true)
})
test('QA259 library operation retains the actual private external-plugin network provenance marker', async () => {
  const security = require('../src/blockchain/transaction-network-security')
  const txMeta = security.markExternalPluginTransaction({ value: '0' })
  const f = make({ txMeta, beforeValidate: ({ args }) => assert.equal(security.isExternalPluginTransaction(args), true) })
  assert.equal((await f.run())[0], null)
  assert.equal(f.sent.length, 2)
})
test('QA259 opaque raw constructor tail is preserved without ABI re-encoding', async () => {
  const f = make(); const raw = '7'.padStart(64, '0') + '0100'
  assert.equal((await f.run('raw:0x' + raw))[0], null)
  assert.ok(f.sent.at(-1).data.dataHex.endsWith(raw))
  assert.equal(f.sent.at(-1).data.rawConstructorArgs, '0x' + raw)
})
test('QA259 forged linked address cannot replace the address returned for this operation library', async () => {
  const f = make({
    beforeValidate: ({ args, contracts }) => {
      if (args.data.contractName !== 'Root') return
      const reference = contracts['Root.sol'].Root.evm.bytecode.linkReferences['One.sol'].One[0]
      const start = reference.start * 2
      args.data.dataHex = args.data.dataHex.slice(0, start) + '99'.repeat(reference.length) + args.data.dataHex.slice(start + reference.length * 2)
    }
  })
  const result = await f.run()
  assert.ok(result[0]); assert.equal(f.sent.length, 1)
  assert.equal(result[3].libraryTransactions[0].library, 'One.sol:One')
})
test('QA259 unexpected runner throw settles conservatively without inventing a no-broadcast proof', async () => {
  const f = make(); let calls = 0
  f.chain.runTx = () => { calls++; throw new Error('runner returned no submission evidence') }
  const result = await f.run()
  assert.ok(result[0]); assert.equal(calls, 1)
  assert.equal(status.isCompatibilityRejectedBeforeBroadcast(result[3]), false)
  assert.equal(result[3].priorTransactions, true)
})

for (const bytes of [19, 20, 21]) {
  test(`QA259/271 ${bytes}-byte compiler cache metadata is not an explicit linked address`, async () => {
    const f = make(); f.contracts['One.sol'].One.address = Buffer.from('11'.repeat(bytes), 'hex')
    const result = await f.run()
    assert.equal(result[0], null)
    assert.deepEqual(f.sent.map(tx => tx.name), ['One', 'Root'])
    assert.equal(f.contracts['One.sol'].One.address.toString('hex'), '11'.repeat(bytes))
  })
}

test('QA259 operation loader rejection proves no submission and a later attempt can retry', async () => {
  const f = make()
  try {
    rejectOperationLoad = true
    const failed = await f.run()
    assert.match(String(failed[0]), /operation chunk unavailable/)
    assert.equal(status.isCompatibilityRejectedBeforeBroadcast(failed[3]), true)
    assert.equal(f.sent.length, 0)
  } finally { rejectOperationLoad = false }
  assert.equal((await f.run())[0], null)
  assert.equal(f.sent.length, 2)
})
test('QA259 lazy guard failure crosses actual runTx as before-runner proof without entering the wallet', async () => {
  const f = make(); let entered = 0
  f.chain.txRunner = { rawRun: () => { entered++ } }
  const validate = method('_validateDeploymentCompatibility', { ...messages, loadDeploymentCompatibility: async () => { throw new Error('guard chunk unavailable') } })
  f.chain.transactionContextAPI.validateDeploymentCompatibility = (...args) => validate.call({ _deploymentCompatibilityContext: () => 'stable', blockchain: f.chain }, ...args)
  const result = await new Promise(resolve => Blockchain.prototype.runTx.call(f.chain, { data: {}, useCall: false }, null, null, null, (...args) => resolve(args)))
  assert.match(String(result[0]), /guard chunk unavailable/)
  assert.equal(entered, 0)
  assert.equal(status.isCompatibilityRejectedBeforeBroadcast(result[1]), true)
})
function aiTarget (f) {
  f.selected.bytecodeObject = f.selected.object.evm.bytecode.object
  return {
    blockchain: f.chain,
    logCallback: () => {},
    call: async () => null,
    _assertReviewModeAllowsChainWrite: () => {},
    _createAITransactionCancelState: () => null,
    _assertAITransactionActive: () => {},
    _assertExternalTransactionNetworkAllowed: async () => false,
    _aiAssertApprovalSnapshot: async () => ({ from: 'accountA' }),
    _aiSelectedContract: () => f.selected,
    _aiTxMeta: () => ({ value: '0' }),
    _aiResolveFrom: async () => 'accountA',
    _aiDropdownLogic: () => ({ getCompilerContracts: () => f.contracts }),
    _aiEncodeArgs: () => '7',
    _deploymentExecutionContext: () => f.context
  }
}
const aiBindings = { requireUserPermission: async () => {}, transactionStatus: status, AI_WALLET_WRITE_TIMEOUT_MS: 5000, setTimeout, clearTimeout, loadAITransactionIntelligence: async () => ({ sanitizeAIErrorMessage: error => error.message }) }
test('QA259 actual aiDeploy composed with actual library controller returns NOT_READY not State uncertain on early Cancel', async () => {
  const f = make({ accept: false })
  const result = await method('aiDeploy', aiBindings).call(aiTarget(f), { contractName: 'Root', args: ['7'], approvalDeadline: 1000 })
  assert.equal(result.ok, false); assert.equal(result.code, 'NOT_READY')
  assert.equal(result.phase, 'before_submission'); assert.equal(result.nothingSent, true)
  assert.equal(f.sent.length, 0)
})
test('QA259 actual aiDeploy does not turn partial library effects into a cancelled whole deployment', async () => {
  const f = make({ afterSend: ({ context, sent }) => { if (sent.length === 1) context.contextEpoch++ } })
  await assert.rejects(method('aiDeploy', aiBindings).call(aiTarget(f), { contractName: 'Root', args: ['7'], approvalDeadline: 1000 }), /earlier|already/i)
  assert.equal(f.sent.length, 1)
})

test('QA259 legacy in-place library linking permits only exact known-address intermediate states', async () => {
  const f = make({ contract: 'Aliases' })
  const artifact = f.selected.object.evm.bytecode
  for (const [file, libraries] of Object.entries(artifact.linkReferences)) {
    for (const [library, references] of Object.entries(libraries)) {
      const marker = '__' + (file + ':' + library).padEnd(36, '_') + '__'
      for (const reference of references) artifact.object = artifact.object.slice(0, reference.start * 2) + marker + artifact.object.slice((reference.start + reference.length) * 2)
    }
  }
  artifact.linkReferences = {}
  f.selected.bytecodeLinkReferences = artifact.linkReferences
  const result = await f.run()
  assert.equal(result[0], null)
  assert.deepEqual(f.sent.map(tx => tx.name), ['Twin', 'Twin', 'Aliases'])
})
for (const malformed of ['known-failure', 'missing-address']) {
  test(`QA259 ${malformed} library receipt cannot launch the main or lose its known hash`, async () => {
    const f = make({
      alterResult: (result, sent) => {
        if (sent.length !== 1) return
        if (malformed === 'known-failure') result.receipt.status = false
        else delete result.receipt.contractAddress
      }
    })
    const result = await f.run()
    assert.ok(result[0]); assert.equal(f.sent.length, 1)
    assert.equal(result[3].priorTransactions, true)
    assert.equal(result[3].libraryTransactions[0].transactionHash, '1'.repeat(64))
  })
}

for (const length of [19, 20, 21]) {
  test(`QA259 declared link width${length} follows20-byte producer boundaries before fees`, async () => {
    const f = make(); f.selected.object.evm.bytecode.linkReferences['One.sol'].One[0].length = length
    const result = await f.run()
    assert.equal(Boolean(result[0]), length !== 20)
    assert.equal(f.sent.length, length === 20 ? 2 : 0)
  })
}
for (const start of [-1, 0, 1]) {
  test(`QA259 declared link start${start} tests the zero lower boundary in a synthetic bytecode fixture`, async () => {
    const f = make(); const artifact = f.selected.object.evm.bytecode
    const marker = artifact.object.match(/__\$[a-f0-9]{34}\$__/i)[0]
    artifact.object = '00'.repeat(Math.max(0, start)) + marker + '00'
    artifact.linkReferences['One.sol'].One = [{ start, length: 20 }]
    const result = await f.run()
    assert.equal(Boolean(result[0]), start < 0)
    assert.equal(f.sent.length, start < 0 ? 0 : 2)
  })
}
test('QA259 overlapping declared library ranges are rejected before all submissions', async () => {
  const f = make(); const references = f.selected.object.evm.bytecode.linkReferences['One.sol'].One
  references.push({ start: references[0].start + 1, length: 20 })
  const result = await f.run()
  assert.ok(result[0]); assert.equal(f.sent.length, 0)
})
test('QA259 nested graph reuses a shared library and preserves only producer-generated linking states', async () => {
  const f = make({ contract: 'Nested' }); const result = await f.run()
  assert.equal(result[0], null)
  assert.deepEqual(f.sent.map(tx => tx.name), ['One', 'Outer', 'Nested'])
})

test('QA259 an operation that ended before consuming its data consent cannot lend that acknowledgement to a later call', async () => {
  const f = make(); const originalRun = f.chain.runTx; let retained
  f.chain.runTx = (...args) => {
    if (args[0].data.contractName === 'Root') { retained = args[0].data; throw new Error('bridge stopped before root validator') }
    return originalRun(...args)
  }
  const result = await f.run(); const prompts = f.prompts.length
  assert.ok(result[0]); assert.equal(f.sent.length, 1)
  assert.ok(await f.validate(retained))
  assert.equal(f.prompts.length, prompts, 'stale sidecar is rejected, not silently reused')
})
test('QA259 a newly unsupported actual dependency cannot use earlier compatible operation approval as an override', async () => {
  const f = make({ contract: 'Known', capabilities: probes => ({ prague: { status: probes === 1 ? 'active' : 'unsupported' }, osaka: { status: probes === 1 ? 'active' : 'unsupported' } }) })
  const result = await f.run()
  assert.ok(result[0]); assert.match(String(result[0]), /P-256/)
  assert.equal(f.sent.length, 1); assert.equal(f.prompts.length, 0)
  assert.equal(result[3].priorTransactions, true)
})

for (const width of [35, 36, 37]) {
  test(`QA259 legacy library identity width${width} preserves the existing36-character boundary`, async () => {
    const f = make(); const file = 'x'.repeat(width - 4); const identity = file + ':One'
    f.contracts[file] = { One: f.contracts['One.sol'].One }
    const artifact = f.selected.object.evm.bytecode
    artifact.object = '__' + identity.padEnd(36, '_') + '__' + '00'
    artifact.linkReferences = {}; f.selected.bytecodeLinkReferences = artifact.linkReferences
    const result = await f.run()
    assert.equal(Boolean(result[0]), width > 36)
    assert.equal(f.sent.length, width > 36 ? 0 : 2)
  })
}

test('QA259/271 untrusted cached precompile address is never used as an automatic library target', async () => {
  const f = make({ contract: 'Aliases' })
  f.contracts['TwinB.sol'].Twin.address = '00'.repeat(18) + '0100'
  const result = await f.run()
  assert.equal(result[0], null)
  assert.deepEqual(f.sent.map(tx => tx.name), ['Twin', 'Twin', 'Aliases'])
  const reference = f.selected.object.evm.bytecode.linkReferences['TwinB.sol'].Twin[0]
  assert.equal(f.sent[2].data.dataHex.slice(reference.start * 2, (reference.start + reference.length) * 2), '2'.repeat(40))
})
test('QA259 ambiguous FQN aliases of the same mutable compiler object fail before library fees', async () => {
  const f = make({ contract: 'Aliases' })
  f.contracts['TwinB.sol'].Twin = f.contracts['TwinA.sol'].Twin
  const result = await f.run()
  assert.match(String(result[0]), /Ambiguous automatic library identity/)
  assert.equal(f.sent.length, 0)
})

for (const change of ['context', 'wallet', 'cancel']) {
  test(`QA259 standalone guard lazy-load ${change} transition is rejected against its entry snapshot`, async () => {
    let context = 'original'; let wallet = {}; let cancelled = false; let entered = 0
    const validate = method('_validateDeploymentCompatibility', {
      ...messages,
      loadDeploymentCompatibility: async () => {
        if (change === 'context') context = 'changed'
        if (change === 'wallet') wallet = {}
        if (change === 'cancel') cancelled = true
        return require('./helpers/deployment-compatibility-fixture').deploymentCompatibilityFixture({ ...messages, uiMessage: x => x, toaster: () => {}, ...compatibility })
      }
    })
    const result = await new Promise(resolve => validate.call({ _deploymentCompatibilityContext: () => context, blockchain: { web3: () => wallet }, _deploymentBytecodeScan: () => { entered++; return { dependencies: [], workLimitReached: false } }, _setProtocolCompatibilityMessage: () => {} }, {}, resolve, { isCancelled: () => cancelled }))
    assert.match(result.message, /context changed|cancelled/)
    assert.equal(entered, 0)
  })
}

test('QA259 a main guard lazy-load context switch after a library retains partial effects without a false nothing-sent toast', async () => {
  const f = make(); const core = f.chain.transactionContextAPI.validateDeploymentCompatibility
  const validate = method('_validateDeploymentCompatibility', {
    ...messages,
    loadDeploymentCompatibility: async () => {
      if (f.sent.length === 1) f.context.contextEpoch++
      return { validateDeploymentCompatibility: core }
    }
  })
  f.chain.transactionContextAPI.validateDeploymentCompatibility = (...args) => validate.call(f.target, ...args)
  const result = await f.run()
  assert.ok(result[0]); assert.equal(f.sent.length, 1)
  assert.equal(result[3].priorTransactions, true)
  assert.equal(result[3].libraryTransactions[0].transactionHash, '1'.repeat(64))
  assert.ok(f.toast.every(message => !message.includes('Nothing was sent.')))
})

for (const change of ['account', 'nested-metadata', 'cancel']) {
  test(`QA251 #55 actual library entry rejects ${change} during chunk loading before any send, then retries`, async () => {
    let cancelled = false
    const txMeta = { value: '0', resourceEstimate: { resource: 'energy', limit: '100000' }, cancelState: { isCancelled: () => cancelled } }
    const f = make({ txMeta })
    const compiledBefore = JSON.stringify(f.contracts)
    const sentArgs = []; const realRunner = f.chain.runTx.bind(f.chain)
    f.chain.runTx = (...args) => { sentArgs.push(args[0]); return realRunner(...args) }
    const loads = operationLoads
    const pending = f.run()
    assert.equal(operationLoads, loads, 'the entry returned while its dynamic import is still pending')
    assert.equal(f.calls.length, 0, 'no compatibility/consent call has started yet')
    assert.equal(f.sent.length, 0)
    if (change === 'account') f.setAccount('accountB')
    if (change === 'nested-metadata') txMeta.resourceEstimate.limit = '200000'
    if (change === 'cancel') cancelled = true
    const result = await pending
    assert.equal(operationLoads, loads + 1, 'execute the real controller after the lazy import settles')
    assert.ok(result[0], 'an obsolete request must not reach library planning or sending')
    assert.match(String(result[0]), /context changed|cancelled/)
    assert.equal(status.isCompatibilityRejectedBeforeBroadcast(result[3]), true)
    assert.equal(result[3].nothingSent, true)
    assert.deepEqual(f.sent, []); assert.deepEqual(sentArgs, [])
    assert.deepEqual(f.calls, []); assert.deepEqual(f.prompts, [])
    assert.equal(JSON.stringify(f.contracts), compiledBefore)

    // Same real producer, same newly selected account/metadata, but a fresh
    // snapshot. A guard that simply rejects every load must fail this control.
    cancelled = false
    const next = await f.run()
    assert.equal(next[0], null)
    assert.deepEqual(f.sent.map(tx => tx.name), ['One', 'Root'])
    assert.equal(sentArgs.length, 2)
    const slot = f.selected.object.evm.bytecode.linkReferences['One.sol'].One[0]
    assert.equal(f.sent[1].data.dataHex.slice(slot.start * 2, (slot.start + slot.length) * 2), '1'.repeat(40))
    assert.equal(JSON.stringify(f.contracts), compiledBefore)
  })
}

test('QA251 #55 a caller top-level metadata edit does not change the captured library payment', async () => {
  const txMeta = { value: '3', tokenId: '0x0', tokenValue: '0x0' }
  const f = make({ txMeta }); const payments = []; const realRunner = f.chain.runTx.bind(f.chain)
  f.chain.runTx = (...args) => { payments.push(args[0].value); return realRunner(...args) }
  const loads = operationLoads; const pending = f.run()
  assert.equal(operationLoads, loads)
  txMeta.value = '9'
  assert.equal((await pending)[0], null)
  assert.equal(operationLoads, loads + 1)
  assert.deepEqual(f.sent.map(tx => tx.name), ['One', 'Root'])
  assert.deepEqual(payments, ['0', '3'], 'library value is zero and main value is the approved snapshot')
})
