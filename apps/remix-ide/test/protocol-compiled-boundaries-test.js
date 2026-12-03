'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const solc = require('solc')
const { scanCompilationArtifacts, createProtocolCapabilitySnapshot, evaluateDeploymentCompatibility } = require('../src/app/lib/prague-osaka-compatibility')

const shapes = {
  factory: n => `contract Child { uint public v = ${n}; } contract Parent { function make() external returns(address) { return address(new Child()); } }`,
  create2: n => `contract Child { uint public v = ${n}; } contract Parent { function make() external returns(address a) { bytes memory code = type(Child).creationCode; assembly { a := create2(0, add(code,32), mload(code), 0) } } }`,
  string: n => `contract Parent { function text() external pure returns(string memory) { return "${'QA MARKER ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 '.repeat(5)}${n}\\x1e END"; } }`,
  combined: n => `contract Child {uint public v = ${n};} contract Parent {string public text = "${'QA MARKER ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 '.repeat(5)}${n}\\x1e END"; function make() external returns(address) {return address(new Child());} }`
}

function deploymentBoundaryFunction (relative, name, method = false, scope = {}) {
  const ts = require('typescript')
  const file = path.resolve(__dirname, relative)
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const matches = []
  function visit (node) {
    if ((method ? ts.isMethodDeclaration(node) : ts.isFunctionDeclaration(node)) && node.name?.getText(ast) === name) matches.push(node)
    ts.forEachChild(node, visit)
  }
  visit(ast); assert.equal(matches.length, 1, 'load the actual production function ' + name)
  const node = matches[0]
  const code = method ? 'function (' + node.parameters.map(p => p.getText(ast)).join(',') + ') ' + node.body.getText(ast) : node.getText(ast)
  return require('node:vm').compileFunction('return (' + code + ')', Object.keys(scope))(...Object.values(scope))
}
for (const entry of ['manual', 'Recorder', 'library']) {
  test('QA251 #29 original ' + entry + ' producer data reaches actual scanner', async () => {
    const protocol = require('../src/app/lib/prague-osaka-compatibility')
    const scans = []
    const scan = deploymentBoundaryFunction('../src/app/udapp/deployment-compatibility.js', 'scanDeploymentBytecode', false, {
      extractBytecodeObject: protocol.extractBytecodeObject,
      scanCompilationArtifacts: args => { scans.push(args); return protocol.scanCompilationArtifacts(args) }
    })
    const createContract = deploymentBoundaryFunction('../src/blockchain/blockchain.js', 'createContract', true, { compilerSnapshot: () => ({}), inheritExternalPluginTransaction () {} })
    const { EventManager, loadRecorderModel } = require('./helpers/recorder-model-fixture')
    require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
    const format = require('../../../libs/remix-lib/src/execution/txFormat.ts')
    const noop = () => {}
    for (const blocked of [false, true]) {
      const creation = { object: blocked ? '1e00' : '00', sourceMap: '0:1:0' }
      const runtime = { object: '00', sourceMap: '2:1:0' }
      let payload
      if (entry === 'manual') {
        const selected = { name: 'Probe', abi: [], bytecodeLinkReferences: {}, deployedBytecode: runtime.object, object: { evm: { bytecode: creation, deployedBytecode: runtime } } }
        createContract.call({ runTx: args => { payload = args.data } }, selected, { dataHex: creation.object, contractBytecode: creation.object }, noop, noop, noop, noop, null, noop)
      } else if (entry === 'Recorder') {
        const blockchain = { event: new EventManager(), getAccounts: cb => cb(null, ['sender']), runTx: (...args) => { payload = args[0].data; args[4](null, {}, 'contract') } }
        const recorder = new (loadRecorderModel())(blockchain)
        blockchain.event.trigger('initiatingTransaction', [1, { from: 'sender' }, { contractName: 'Probe', contractABI: [], contractBytecode: creation.object, creationSourceMap: creation.sourceMap, deployedBytecode: runtime, funArgs: [], funAbi: { type: 'constructor' } }])
        await new Promise((resolve, reject) => recorder.runScenario(JSON.stringify(recorder.getAll()), noop, noop, noop, noop, noop, noop, null, error => error ? reject(error) : resolve()))
      } else {
        await new Promise((resolve, reject) => format.deployLibrary('LibU.sol:LibU', 'LibU', { evm: { bytecode: creation, deployedBytecode: runtime }, abi: [] }, {}, error => error ? reject(error) : resolve(), noop, (tx, cb) => {
          payload = tx.data; cb(null, { receipt: { contractAddress: '0x' + '1'.repeat(40) } })
        }))
      }
      assert.ok(payload, 'actual producer dispatch occurred')
      const result = scan(payload)
      assert.deepEqual(scans.at(-1), { creationBytecode: creation, runtimeBytecode: runtime }, 'exact compiler boundaries cross the producer/scanner boundary')
      assert.equal(result.dependencies.some(d => d.id === 'clz'), blocked)
    }
  })
}

test('QA204 real compiler source-map boundaries exclude child metadata and string data', () => {
  const compilers = process.env.TRONIDE_QA_COMPILERS
    ? JSON.parse(process.env.TRONIDE_QA_COMPILERS).map(filename => solc.setupMethods(require(path.resolve(filename))))
    : [solc]
  const variants = Number(process.env.TRONIDE_QA_PROTOCOL_VARIANTS || 3)
  assert.ok(Number.isInteger(variants) && variants > 0 && variants <= 100)
  const result = []
  for (const compiler of compilers) {
    for (const enabled of [false, true]) {
      for (const [shape, make] of Object.entries(shapes)) {
        for (let n = 1; n <= variants; n++) {
          const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n' + make(n)
          const output = JSON.parse(compiler.compile(JSON.stringify({ language: 'Solidity', sources: { 'Boundary.sol': { content: source } }, settings: { optimizer: { enabled, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['evm.bytecode', 'evm.deployedBytecode'] } } } })))
          assert.deepEqual((output.errors || []).filter(error => error.severity === 'error'), [], compiler.version() + ' ' + shape)
          for (const artifact of Object.values(output.contracts['Boundary.sol'])) {
            const scan = scanCompilationArtifacts({ creationBytecode: artifact.evm.bytecode, runtimeBytecode: artifact.evm.deployedBytecode })
            assert.deepEqual(scan.dependencies, [], `${compiler.version()} ${shape} optimize=${enabled} variant=${n}`)
            assert.equal(evaluateDeploymentCompatibility(scan, createProtocolCapabilitySnapshot({ provider: 'vm' })).compatible, true, 'ordinary compiler artifacts are not falsely blocked by an analysis limit')
          }
        }
        result.push({ compiler: compiler.version(), shape, optimized: enabled, variants, falsePositives: 0 })
      }
    }
  }
  if (process.env.TRONIDE_QA_PROTOCOL_REPORT) fs.writeFileSync(process.env.TRONIDE_QA_PROTOCOL_REPORT, JSON.stringify(result, null, 2))
})

test('QA204 executable CLZ and precompile dependencies still block unsupported VM deployments', () => {
  const snapshot = createProtocolCapabilitySnapshot({ provider: 'vm' })
  for (const object of ['5f1e', '60006000600060006101005afa']) {
    const scan = scanCompilationArtifacts({ creationBytecode: { object, sourceMap: Array(object.length / 2).fill('').join(';') } })
    // An intentionally unusable map must never truncate the conservative scan.
    assert.equal(evaluateDeploymentCompatibility(scan, snapshot).compatible, false)
  }
  assert.equal(scanCompilationArtifacts({ creationBytecode: { object: '1e00', sourceMap: '0:1:0' } }).dependencies[0].id, 'clz')
})


test('QA204 mapless legacy recording scans stop before embedded runtime data', () => {
  for (const shape of ['factory', 'string']) for (const enabled of [false, true]) for (let n = 1; n <= 10; n++) {
    const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Legacy.sol': { content: 'pragma solidity ^0.8.0;' + shapes[shape](n) } }, settings: { optimizer: { enabled, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['evm.bytecode', 'evm.deployedBytecode'] } } } })))
    assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
    for (const artifact of Object.values(output.contracts['Legacy.sol'])) {
      assert.deepEqual(scanCompilationArtifacts({ creationBytecode: artifact.evm.bytecode.object }).dependencies, [], shape + ' optimize=' + enabled + ' variant=' + n)
    }
  }
  assert.equal(scanCompilationArtifacts({ creationBytecode: '1e00' }).dependencies[0].id, 'clz')
  assert.equal(scanCompilationArtifacts({ creationBytecode: '60006000600060006101005afa' }).dependencies[0].id, 'p256')
})


test('QA204 actual Recorder producer/replay and automatic library deployment carry compiler boundaries', async () => {
  const { EventManager, loadRecorderModel } = require('./helpers/recorder-model-fixture')
  const Recorder = loadRecorderModel()
  const submitted = []
  const blockchain = { event: new EventManager(), getAccounts: cb => cb(null, ['sender']), runTx: (...args) => { submitted.push(args[0]); args[4](null, {}, 'contract') } }
  const recorder = new Recorder(blockchain)
  const bytecode = { object: '600000', sourceMap: '0:1:0;1:1:0' }
  const runtime = { object: '600100', sourceMap: '2:1:0;3:1:0' }
  blockchain.event.trigger('initiatingTransaction', [1, { from: 'sender' }, { contractName: 'Example', contractABI: [], contractBytecode: bytecode.object, creationSourceMap: bytecode.sourceMap, deployedBytecode: runtime, funArgs: [], funAbi: { type: 'constructor' } }])
  const scenario = JSON.parse(JSON.stringify(recorder.getAll()))
  assert.equal(scenario.transactions[0].record.creationSourceMap, bytecode.sourceMap)
  assert.deepEqual(scenario.transactions[0].record.deployedBytecode, runtime)
  const noop = () => {}
  await new Promise((resolve, reject) => recorder.runScenario(JSON.stringify(scenario), noop, noop, noop, noop, noop, noop, null, error => error ? reject(error) : resolve()))
  assert.equal(submitted[0].data.creationSourceMap, bytecode.sourceMap)
  assert.deepEqual(submitted[0].data.deployedBytecode, runtime)
  require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
  const format = require('../../../libs/remix-lib/src/execution/txFormat.ts')
  await new Promise((resolve, reject) => format.deployLibrary.call(format, 'LibU.sol:LibU', 'LibU', { evm: { bytecode, deployedBytecode: runtime }, abi: [] }, {}, error => error ? reject(error) : resolve(), noop, (tx, cb) => {
    assert.equal(tx.data.creationSourceMap, bytecode.sourceMap)
    assert.deepEqual(tx.data.deployedBytecode, runtime)
    cb(null, { receipt: { contractAddress: '0x' + '1'.repeat(40) } })
  }))
})


test('QA204 adding deployment metadata never requires evm artifacts for ABI-only reads and writes', async () => {
  require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
  const format = require('../../../libs/remix-lib/src/execution/txFormat.ts')
  for (const mutability of ['view', 'nonpayable']) {
    const abi = { type: 'function', name: 'probe', inputs: [], outputs: [], stateMutability: mutability }
    const encoded = await new Promise((resolve, reject) => format.buildData.call(format, 'AbiOnly', { abi: [abi] }, {}, false, abi, '', (error, data) => error ? reject(error) : resolve(data)))
    assert.equal(encoded.dataHex, require('web3').utils.sha3('probe()').slice(0, 10))
    assert.equal(encoded.creationSourceMap, undefined)
    assert.equal(encoded.deployedBytecode, undefined)
  }
})

function protocolTemplates () {
  require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
  return require('../../../libs/remix-lib/src/workspace/tronTemplates.ts').TRON_TEMPLATES.find(t => t.id === 'prague-osaka-compatibility').files.filter(f => f.path.startsWith('contracts/'))
}

test('QA259 real templates retain call-target detection with optimization enabled and disabled', () => {
  const compilers = process.env.TRONIDE_QA_COMPILERS ? JSON.parse(process.env.TRONIDE_QA_COMPILERS).map(filename => solc.setupMethods(require(path.resolve(filename)))) : [solc]
  const variants = Number(process.env.TRONIDE_QA_PROTOCOL_VARIANTS || 3)
  const snapshot = createProtocolCapabilitySnapshot({ provider: 'vm' })
  for (const compiler of compilers) for (const enabled of [false, true]) for (const file of protocolTemplates()) for (let n = 1; n <= variants; n++) {
    const content = file.content.replace('^0.8.20', '^0.8.0').replace(/contract (P256Verifier|PragueHistory) \{/, '$& uint public marker = ' + n + ';')
    const output = JSON.parse(compiler.compile(JSON.stringify({ language: 'Solidity', sources: { [file.path]: { content } }, settings: { optimizer: { enabled, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['evm.bytecode', 'evm.deployedBytecode'] } } } })))
    assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
    for (const artifact of Object.values(output.contracts[file.path])) {
      const scan = scanCompilationArtifacts({ creationBytecode: artifact.evm.bytecode, runtimeBytecode: artifact.evm.deployedBytecode })
      const feature = file.path.includes('P256') ? 'p256' : 'history'
      assert.ok(scan.dependencies.some(d => d.id === feature), `${compiler.version()} ${file.path} optimized=${enabled} variant=${n}`)
      assert.equal(evaluateDeploymentCompatibility(scan, snapshot).compatible, false)
    }
  }
})

test('QA259 nearby targets and address-valued call data are not unsupported dependencies', () => {
  const { scanBytecode } = require('../src/app/lib/prague-osaka-compatibility')
  for (const target of [255n, 256n, 257n, BigInt('0xF90827F1C53a10cb7A02335B175320002935') - 1n, BigInt('0xF90827F1C53a10cb7A02335B175320002935'), BigInt('0xF90827F1C53a10cb7A02335B175320002935') + 1n]) {
    const hex = target.toString(16).padStart(40, '0')
    const expected = target === 256n ? ['p256'] : hex === '0000f90827f1c53a10cb7a02335b175320002935' ? ['history'] : []
    assert.deepEqual(scanBytecode('600060006000600073' + hex + '5afa').matches.map(m => m.feature), expected)
    // A length literal is not a target; the actual call address is 0x42.
    assert.deepEqual(scanBytecode('73' + hex + '60006000600060425afa').matches, [])
  }
})

test('QA259 jump-return helpers retain only the actual constant call target', () => {
  const { scanBytecode } = require('../src/app/lib/prague-osaka-compatibility')
  // 0..7 four arguments; 8..10 target; 11..13 return=18;
  // 14..16 helper=22; 17 JUMP; 18 return/JUMPDEST; 22 helper/JUMPDEST.
  for (const target of [255, 256, 257]) {
    const code = '600060006000600061' + target.toString(16).padStart(4, '0') + '610012610016565b5afa005b56'
    assert.deepEqual(scanBytecode(code).matches.map(m => m.feature), target === 256 ? ['p256'] : [])
  }
  // Build the history address mask arithmetically, as optimized solc does.
  const history = '71f90827f1c53a10cb7a02335b1753200029356001600160a01b0316'
  assert.deepEqual(scanBytecode('6000600060006000' + history + '5afa').matches.map(m => m.feature), ['history'])
  // The literal 256 is used only as input size; jumping must not make it a target.
  assert.deepEqual(scanBytecode('6101006000600060006042610012610016565b5afa005b56').matches, [])
})
