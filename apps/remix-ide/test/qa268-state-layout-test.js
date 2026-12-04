'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
createRequire(path.resolve(__dirname, '../../../libs/remix-debug/package.json'))('tsconfig-paths/register')
const { SolidityProxy } = require('../../../libs/remix-debug/src/solidity-decoder/solidityProxy.ts')
const { extractStatesDefinitions } = require('../../../libs/remix-debug/src/solidity-decoder/astHelper.ts')
const solc = require('solc')
function compile (sources) {
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: Object.fromEntries(Object.entries(sources).map(([file, content]) => [file, { content: 'pragma solidity ^0.8.0; ' + content }])), settings: { outputSelection: { '*': { '': ['ast'], '*': ['abi', 'evm.deployedBytecode', 'evm.bytecode'] } } } })))
  assert.deepEqual((output.errors || []).filter(error => error.severity === 'error'), [])
  return output
}
const simple = compile({
  'A.sol': 'contract Twin { address public owner; uint public alpha; }',
  'B.sol': 'contract Twin { bool public flag; uint8 public beta; string public label; }'
})
const typed = compile({
  'A.sol': 'contract ParentA { struct Pair {uint alpha;} enum Mode {A0,A1} } contract Twin is ParentA {Pair public pair; Mode public mode;}',
  'B.sol': 'contract ParentB { struct Pair {bool flag; uint8 beta;} enum Mode {B0,B1,B2} } contract Twin is ParentB {Pair public pair; Mode public mode;}'
})
function proxyFor (output, reverse) {
  const contracts = reverse ? Object.fromEntries(Object.entries(output.contracts).reverse()) : output.contracts
  const sources = reverse ? Object.fromEntries(Object.entries(output.sources).reverse()) : output.sources
  const proxy = new SolidityProxy({ getCurrentCalledAddressAt: index => index === 0 ? '0x' + '11'.repeat(20) : '0x' + '22'.repeat(20), getCode: async address => ({ bytecode: contracts[address.endsWith('11') ? 'A.sol' : 'B.sol'].Twin.evm.deployedBytecode.object }) })
  proxy.reset({ contracts, sources })
  return proxy
}
for (const reverse of [false, true]) {
  for (const [file, index, names, types] of [['A.sol', 0, ['owner', 'alpha'], ['address', 'uint256']], ['B.sol', 1, ['flag', 'beta', 'label'], ['bool', 'uint8', 'string']]]) {
    test(`QA268 ${file}:Twin keeps source-qualified state layout and cache, reverse=${reverse}`, async () => {
      const p = proxyFor(simple, reverse)
      for (const step of [1 - index, index, 1 - index, index]) await p.extractStateVariablesAt(step)
      const vars = await p.extractStateVariablesAt(index)
      assert.deepEqual(vars.map(v => v.name), names)
      assert.deepEqual(vars.map(v => v.type.typeName), types)
      assert.equal((await p.contractObjectAt(index)).contract, simple.contracts[file].Twin)
      assert.equal((await p.contractObjectAt(index)).file, file)
      assert.equal((await p.extractStateVariablesAt(index)), vars, 'own source identity uses its cached layout')
    })
  }
}
for (const reverse of [false, true]) {
  for (const [file, index, members, enumValues] of [['A.sol', 0, ['alpha'], ['A0', 'A1']], ['B.sol', 1, ['flag', 'beta'], ['B0', 'B1', 'B2']]]) {
    test(`QA268 ${file}:Twin inherits its own struct and enum definitions, reverse=${reverse}`, async () => {
      const vars = await proxyFor(typed, reverse).extractStateVariablesAt(index)
      assert.deepEqual(vars.map(v => v.name), ['pair', 'mode'])
      assert.deepEqual(vars[0].type.members.map(member => member.name), members)
      assert.deepEqual(vars[1].type.enumDef.members.map(member => member.name), enumValues)
      assert.equal(vars[1].type.decodeValue('01'), enumValues[1])
    })
  }
}
test('QA268 bare legacy aliases remain only for unique contracts, never an arbitrary same-name winner', () => {
  const states = extractStatesDefinitions(simple.sources)
  assert.ok(states['A.sol:Twin']); assert.ok(states['B.sol:Twin'])
  assert.equal(states.Twin, undefined)
  const unique = compile({ 'Only.sol': 'contract Only {uint public value;}' })
  const one = extractStatesDefinitions(unique.sources)
  assert.equal(one.Only, one['Only.sol:Only'])
})
test('QA268 reset invalidates earlier source-qualified layouts', async () => {
  const p = proxyFor(simple, false)
  await p.extractStateVariablesAt(0)
  p.reset({ sources: typed.sources, contracts: typed.contracts })
  p.getCode = async () => ({ bytecode: typed.contracts['A.sol'].Twin.evm.deployedBytecode.object })
  assert.deepEqual((await p.extractStateVariablesAt(0)).map(v => v.name), ['pair', 'mode'])
})
const { parseType } = require('../../../libs/remix-debug/src/solidity-decoder/decodeInfo.ts')
const own = compile({
  'A.sol': 'contract Twin { struct Pair {uint alpha;} enum Mode {A0,A1} Pair public pair; Mode public mode; }',
  'B.sol': 'contract Twin { struct Pair {bool flag; uint8 beta;} enum Mode {B0,B1,B2} Pair public pair; Mode public mode; }'
})
for (const [file, index, members, modes] of [['A.sol', 0, ['alpha'], ['A0', 'A1']], ['B.sol', 1, ['flag', 'beta'], ['B0', 'B1', 'B2']]]) {
  test(`QA268 ${file}:Twin resolves own state and memory parameter struct/enum without bare aliases`, async () => {
    const proxy = proxyFor(own, false)
    const vars = await proxy.extractStateVariablesAt(index)
    assert.deepEqual(vars.map(v => v.name), ['pair', 'mode'])
    assert.deepEqual(vars[0].type.members.map(m => m.name), members)
    const states = proxy.extractStatesDefinitions()
    const memory = parseType('struct Twin.Pair memory', states, file + ':Twin', 'memory')
    assert.deepEqual(memory.members.map(m => m.name), members)
    const enumType = parseType('enum Twin.Mode', states, file + ':Twin', 'memory')
    assert.deepEqual(enumType.enumDef.members.map(m => m.name), modes)
    assert.equal(parseType('struct Twin.Pair memory', states, 'Twin', 'memory'), null)
  })
}
test('QA268 unique legacy names and missing/unknown bytecode do not borrow another layout', async () => {
  const unique = compile({ 'Only.sol': 'contract Only {struct Pair {uint value;} enum Mode {Off,On} Pair public pair; Mode public mode;}' })
  const states = extractStatesDefinitions(unique.sources)
  assert.deepEqual(parseType('struct Only.Pair memory', states, 'Only', 'memory').members.map(m => m.name), ['value'])
  assert.equal(parseType('enum Only.Mode', states, 'Only', 'storage').decodeValue('01'), 'On')
  const proxy = proxyFor(simple, false)
  proxy.getCode = async () => ({ bytecode: '0x00' })
  assert.deepEqual(await proxy.extractStateVariablesAt(0), [])
})
test('QA268 prototype-like legacy contract names are ordinary isolated state keys', () => {
  const output = compile({ 'P.sol': 'contract __proto__ {uint public value;} contract toString {bool public flag;}' })
  const states = extractStatesDefinitions(output.sources)
  assert.equal(Object.getOwnPropertyDescriptor(states, '__proto__').value, states['P.sol:__proto__'])
  assert.equal(states.toString, states['P.sol:toString'])
  assert.equal(Object.getPrototypeOf(states), null)
})
for (const [file, members, modes] of [['A.sol', ['alpha'], ['A0', 'A1']], ['B.sol', ['flag', 'beta'], ['B0', 'B1', 'B2']]]) {
  test(`QA268 ${file}:Twin nested array and mapping decoders keep qualified type context`, () => {
    const states = extractStatesDefinitions(own.sources)
    const key = file + ':Twin'
    const array = parseType('struct Twin.Pair[2]', states, key, 'storage')
    const mapping = parseType('mapping(uint256 => struct Twin.Pair)', states, key, 'storage')
    const enums = parseType('enum Twin.Mode[2]', states, key, 'storage')
    assert.deepEqual(array.underlyingType.members.map(m => m.name), members)
    assert.deepEqual(mapping.valueType.members.map(m => m.name), members)
    assert.deepEqual(enums.underlyingType.enumDef.members.map(m => m.name), modes)
  })
}

const { EventManager } = require('../../../libs/remix-debug/src/eventManager.ts')
const { InternalCallTree } = require('../../../libs/remix-debug/src/solidity-decoder/internalCallTree.ts')
const { TraceManager } = require('../../../libs/remix-debug/src/trace/traceManager.ts')
// Compile both source-identity orders instead of reordering a compiled map:
// source-map file IDs must remain those assigned by that compilation.
const localsOutputs = [false, true].map(reverse => compile(Object.fromEntries([
  'struct Pair {uint alpha;} enum Mode {A0,A1}',
  'struct Pair {bool flag; uint8 beta;} enum Mode {B0,B1,B2}'
].map((definitions, index) => [(index === Number(reverse) ? 'A.sol' : 'B.sol'), `contract Twin {
  ${definitions}
  function inspect(Pair memory inputPair, Mode inputMode) public pure returns (Pair memory outputPair, Mode outputMode) {
    Pair memory localPair = inputPair;
    Mode localMode = inputMode;
    return (localPair, localMode);
  }
}`]))))

async function producedLocals (file, reverse) {
  const localsOutput = localsOutputs[Number(reverse)]
  const contractAst = localsOutput.sources[file].ast.nodes.find(node => node.nodeType === 'ContractDefinition')
  const fn = contractAst.nodes.find(node => node.nodeType === 'FunctionDefinition')
  const localDeclarations = fn.body.statements.filter(node => node.nodeType === 'VariableDeclarationStatement')
  const sourceAt = node => {
    const [start, length, file] = node.src.split(':').map(Number)
    return { start, length, file, jump: '-' }
  }
  // A minimal trace/source-map adapter exercises the actual event-driven AST
  // producer. These are real compiler source ranges, not a VM-execution claim.
  // Neither addParams, parseType, nor the producer's locals output is stubbed.
  const trace = [
    { op: 'PUSH1', source: sourceAt(contractAst) },
    { op: 'JUMPDEST', source: sourceAt(fn) },
    ...localDeclarations.map(node => ({ op: 'PUSH1', source: sourceAt(node.initialValue) })),
    { op: 'STOP', source: sourceAt(fn.body.statements.at(-1)) }
  ].map((step, pc) => ({ ...step, pc, depth: 1, stack: ['00', '20', '01', '40'] }))
  const events = new EventManager()
  const traceManager = new TraceManager({ web3: {} })
  traceManager.trace = trace
  const address = '0x' + (file === 'A.sol' ? '11' : '22').repeat(20)
  traceManager.getCurrentCalledAddressAt = () => address
  const proxy = proxyFor(localsOutput, false)
  proxy.getCurrentCalledAddressAt = () => address
  const tree = new InternalCallTree(events, traceManager, proxy, {}, { includeLocalVariables: true, debugWithGeneratedSources: false })
  tree.extractSourceLocation = async step => trace[step].source
  await new Promise((resolve, reject) => {
    tree.event.register('callTreeReady', resolve)
    tree.event.register('callTreeBuildFailed', reject)
    tree.event.register('callTreeNotReady', reject)
    events.trigger('newTraceLoaded', [trace])
  })
  assert.equal((await proxy.contractObjectAt(0)).qualifiedName, file + ':Twin')
  assert.deepEqual(tree.functionDefinitionsByScope[''].inputs, ['inputPair', 'inputMode'])
  return tree.findScope(3).locals
}

for (const reverse of [false, true]) {
  for (const [index, members, memberTypes, modes] of [
    [0, ['alpha'], ['uint256'], ['A0', 'A1']],
    [1, ['flag', 'beta'], ['bool', 'uint8'], ['B0', 'B1', 'B2']]
  ]) {
    const file = index === Number(reverse) ? 'A.sol' : 'B.sol'
    test(`QA251 #52 actual call-tree input/output/local producers keep ${file}:Twin identity, reverse=${reverse}`, { timeout: 5000 }, async () => {
      const locals = await producedLocals(file, reverse)
      assert.deepEqual(Object.keys(locals).sort(), ['inputMode', 'inputPair', 'localMode', 'localPair', 'outputMode', 'outputPair'])
      for (const name of ['inputPair', 'outputPair', 'localPair']) {
        assert.ok(locals[name].type, name + ' must not lose its source-qualified type')
        assert.deepEqual(locals[name].type.members.map(member => member.name), members)
        assert.deepEqual(locals[name].type.members.map(member => member.type.typeName), memberTypes)
      }
      for (const name of ['inputMode', 'outputMode', 'localMode']) {
        assert.ok(locals[name].type, name + ' must not lose its source-qualified type')
        assert.deepEqual(locals[name].type.enumDef.members.map(member => member.name), modes)
        assert.equal(locals[name].type.decodeValue('01'), modes[1])
      }
    })
  }
}

const ownDefinitions = extractStatesDefinitions(own.sources)
for (const [kind, nodeType, name] of [['struct', 'StructDefinition', 'Pair'], ['enum', 'EnumDefinition', 'Mode']]) {
  const definitions = ['A.sol', 'B.sol'].map(file => ownDefinitions[file + ':Twin'].stateDefinitions.find(node => node.nodeType === nodeType))
  assert.notEqual(definitions[0].id, definitions[1].id, 'the ambiguity fixture contains distinct real declarations')
  for (const lookup of ['scoped', 'legacy']) {
    for (const reverse of [false, true]) {
      for (const count of [0, 1, 2]) {
        test(`QA251 #52 ${lookup} ${kind} lookup requires exactly one definition: count=${count}, reverse=${reverse}`, () => {
          const ordered = reverse ? [...definitions].reverse() : definitions
          const candidates = ordered.slice(0, count)
          // Legacy consumers can supply state maps directly. Vary only their
          // candidate collection; retain the real solc AST nodes and identities.
          const states = { [lookup === 'scoped' ? 'A.sol:Twin' : 'Twin']: { stateDefinitions: candidates } }
          const decoded = parseType(`${kind} Twin.${name}`, states, 'A.sol:Twin', 'memory')
          if (count !== 1) return assert.equal(decoded, null, 'missing or ambiguous types must not choose a source')
          if (kind === 'enum') {
            assert.equal(decoded.enumDef, candidates[0])
          } else {
            assert.deepEqual(decoded.members.map(member => member.name), reverse ? ['flag', 'beta'] : ['alpha'])
            assert.deepEqual(decoded.members.map(member => member.type.typeName), reverse ? ['bool', 'uint8'] : ['uint256'])
          }
        })
      }
    }
  }
  test(`QA251 #52 ambiguous scoped ${kind} must not fall through to a unique legacy alias`, () => {
    const states = {
      'A.sol:Twin': { stateDefinitions: definitions },
      Twin: { stateDefinitions: [definitions[0]] }
    }
    assert.equal(parseType(`${kind} Twin.${name}`, states, 'A.sol:Twin', 'memory'), null)
  })
}
