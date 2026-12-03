'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', esModuleInterop: true } })
const { EventsDecoder } = require('../../../libs/remix-lib/src/execution/eventsDecoder.ts')
const { ethers } = require('ethers')
const solc = require('solc')
const source = {
  'Coin.sol': 'contract Coin { event Transfer(address indexed from,address indexed to,uint value); }',
  'Nft.sol': 'contract Nft { event Transfer(address indexed from,address indexed to,uint indexed tokenId); }',
  'A.sol': 'contract Twin { event Moved(address indexed who,uint amount); }',
  'B.sol': 'contract Twin { event Moved(address who,uint indexed amount); }'
}
const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: Object.fromEntries(Object.entries(source).map(([file, content]) => [file, { content: 'pragma solidity ^0.8.0; ' + content }])), settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode', 'evm.methodIdentifiers'] } } } })))
assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
const contracts = output.contracts
const cases = [
  { file: 'Coin.sol', name: 'Coin', event: 'Transfer', values: ['0x' + '11'.repeat(20), '0x' + '22'.repeat(20), 17] },
  { file: 'Nft.sol', name: 'Nft', event: 'Transfer', values: ['0x' + '33'.repeat(20), '0x' + '44'.repeat(20), 29] },
  { file: 'A.sol', name: 'Twin', event: 'Moved', values: ['0x' + '55'.repeat(20), 43] },
  { file: 'B.sol', name: 'Twin', event: 'Moved', values: ['0x' + '66'.repeat(20), 71] }
]
function fixture (item) {
  const object = contracts[item.file][item.name]
  const abi = new ethers.utils.Interface(object.abi)
  const address = '0x' + (cases.indexOf(item) + 1).toString(16).padStart(40, '0')
  return { artifact: { file: item.file, name: item.name, object }, log: { address, ...abi.encodeEventLog(abi.getEvent(item.event), item.values) } }
}
function decode (logs, compiled, resolveContract = () => null) {
  const decoder = new EventsDecoder({ resolveReceipt: (_tx, done) => done(null, { logs }), resolveContract })
  let callbacks = 0
  const promise = new Promise((resolve, reject) => decoder.parseLogs({}, 'known transaction', compiled, (error, result) => { callbacks++; error ? reject(error) : resolve(result) }))
  return promise.then(result => { assert.equal(callbacks, 1); return result })
}
function correct (actual, item) {
  assert.equal(actual.event, item.event)
  item.values.forEach((value, index) => assert.equal(actual.args[index].toLowerCase(), String(value).toLowerCase()))
}
for (const reverse of [false, true]) {
  for (const item of cases) {
    test(`QA267 known ${item.file} event layout uses emitter identity, reverse=${reverse}`, async () => {
      const f = fixture(item); const compiled = reverse ? Object.fromEntries(Object.entries(contracts).reverse()) : contracts
      const before = JSON.stringify(compiled)
      const result = await decode([f.log], compiled, address => address === f.log.address ? f.artifact : null)
      correct(result.decoded[0], item)
      assert.deepEqual(result.raw, [f.log]); assert.equal(JSON.stringify(compiled), before)
    })
  }
}
for (const item of cases.slice(0, 2)) {
  test(`QA267 unknown ${item.name} emitter still decodes a unique indexed topic-count layout`, async () => {
    const f = fixture(item); const result = await decode([f.log], contracts)
    correct(result.decoded[0], item)
  })
}
for (const item of cases.slice(2)) {
  test(`QA267 unknown ${item.file} emitter with ambiguous equal-arity layouts stays raw`, async () => {
    const f = fixture(item); const result = await decode([f.log], contracts)
    assert.equal(result.decoded[0].event, undefined)
    assert.deepEqual(result.decoded[0], { from: f.log.address, data: f.log.data, topics: f.log.topics })
    assert.deepEqual(result.raw, [f.log])
  })
}
test('QA267 malformed data and anonymous/no-topic logs retain raw evidence without swallowing later valid events', async () => {
  const coin = fixture(cases[0]); const nft = fixture(cases[1])
  const logs = [{ ...coin.log, data: '0x' }, { address: coin.log.address, topics: [], data: '0x1234' }, nft.log]
  const result = await decode(logs, contracts)
  assert.deepEqual(result.raw, logs); assert.equal(result.decoded.length, 3)
  assert.equal(result.decoded[0].event, undefined); assert.deepEqual(result.decoded[0].topics, logs[0].topics)
  assert.equal(result.decoded[1].event, undefined); assert.equal(result.decoded[1].data, '0x1234')
  correct(result.decoded[2], cases[1])
})
test('QA267 one malformed ABI cannot remove unrelated transaction logs', async () => {
  const f = fixture(cases[0])
  const result = await decode([f.log], { 'Bad.sol': { Bad: { abi: [{ type: 'event', name: 'Bad', inputs: [{ type: 'not-a-type' }] }] } }, ...contracts })
  correct(result.decoded[0], cases[0]); assert.deepEqual(result.raw, [f.log])
})
test('QA267 duplicate equivalent ABI candidates do not manufacture ambiguity', async () => {
  const f = fixture(cases[0])
  const result = await decode([f.log], { 'First.sol': { Token: f.artifact.object }, 'Second.sol': { Token: f.artifact.object } })
  correct(result.decoded[0], cases[0])
})

// QA251 #57: a topicless log never reaches anonymous-candidate selection.
// Use the SAME signature and indexed count for anonymous and ordinary ABIs:
// dropping the filter must not let an unrelated anonymous ABI hide a valid log.
const anonymousDefinition = 'event Witness(address indexed who, uint256 value) anonymous'
const ordinaryDefinition = 'event Witness(address indexed who, uint256 value)'
for (const reverse of [false, true]) {
  for (const known of [false, true]) {
    test(`QA251 #57 ordinary event survives a same-signature anonymous candidate, reverse=${reverse}, known=${known}`, async () => {
      const anonymous = { abi: [anonymousDefinition] }; const ordinary = { abi: [ordinaryDefinition] }
      const entries = [['Silent.sol', { Silent: anonymous }], ['Loud.sol', { Loud: ordinary }]]
      const compiled = Object.fromEntries(reverse ? entries.reverse() : entries)
      const iface = new ethers.utils.Interface(ordinary.abi)
      const who = '0x' + '11'.repeat(20)
      const log = { address: '0x' + '22'.repeat(20), ...iface.encodeEventLog(iface.getEvent('Witness'), [who, 73]) }
      const before = JSON.stringify({ compiled, log })
      const result = await decode([log], compiled, () => known ? { file: 'Loud.sol', name: 'Loud', object: ordinary } : null)
      assert.equal(result.decoded[0].event, 'Witness')
      assert.deepEqual(result.decoded[0].args, { 0: who, 1: '73', who, value: '73' })
      assert.deepEqual(result.decoded[0].inputs, [{ name: 'who', type: 'address' }, { name: 'value', type: 'uint256' }])
      assert.deepEqual(result.raw, [log])
      assert.equal(JSON.stringify({ compiled, log }), before)
    })
  }
}
for (const known of [false, true]) {
  test(`QA251 #57 anonymous-only candidates stay raw without hiding a later valid event, known=${known}`, async () => {
    const object = { abi: [anonymousDefinition] }
    const ordinary = new ethers.utils.Interface([ordinaryDefinition])
    const anonymous = new ethers.utils.Interface(object.abi)
    const address = '0x' + '33'.repeat(20); const values = ['0x' + '44'.repeat(20), 91]
    const realAnonymous = { address, ...anonymous.encodeEventLog(anonymous.getEvent('Witness'), values) }
    // Even a signature-looking topic and the ordinary event's topic count may
    // not turn an anonymous ABI into an ordinary candidate. Raw-only checks
    // alone are insufficient: ethers has a second anonymous guard downstream.
    const signatureLooking = { address, ...ordinary.encodeEventLog(ordinary.getEvent('Witness'), values) }
    const compiled = { 'Silent.sol': { Silent: object }, 'Nft.sol': contracts['Nft.sol'] }
    const artifact = { file: 'Silent.sol', name: 'Silent', object }
    const selector = new EventsDecoder({ resolveReceipt: () => {} })
    assert.equal(selector._event(signatureLooking.topics[0].slice(2), selector._eventsABI(compiled), signatureLooking.topics.length, known ? artifact : null), null)
    const later = fixture(cases[1])
    const logs = [realAnonymous, signatureLooking, later.log]
    const before = JSON.stringify({ compiled, logs })
    const result = await decode(logs, compiled, candidate => known && candidate === address ? artifact : null)
    assert.deepEqual(result.raw, logs)
    assert.deepEqual(result.decoded.slice(0, 2), logs.slice(0, 2).map(log => ({ from: log.address, data: log.data, topics: log.topics })))
    correct(result.decoded[2], cases[1])
    assert.equal(JSON.stringify({ compiled, logs }), before)
  })
}
test('QA267 exact cached emitter ABI remains usable after another compilation replaces the artifact list', async () => {
  const f = fixture(cases[0]); const result = await decode([f.log], { 'Nft.sol': contracts['Nft.sol'] }, () => f.artifact)
  correct(result.decoded[0], cases[0]); assert.deepEqual(result.raw, [f.log])
})

const counts = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: Object.fromEntries([0, 1, 2, 3].map(count => [`Count${count}.sol`, { content: 'pragma solidity ^0.8.0; contract Count' + count + ' {event Count(' + ['a', 'b', 'c'].map((name, index) => 'uint ' + (index < count ? 'indexed ' : '') + name).join(',') + ');}' }])), settings: { outputSelection: { '*': { '*': ['abi'] } } } }))).contracts
for (const count of [0, 1, 2, 3]) {
  test(`QA267 indexed count ${count} selects a unique layout without source-order guessing`, async () => {
    const abi = new ethers.utils.Interface(counts[`Count${count}.sol`][`Count${count}`].abi)
    const log = { address: '0x' + '77'.repeat(20), ...abi.encodeEventLog(abi.getEvent('Count'), [17, 29, 43]) }
    const result = await decode([log], counts)
    assert.equal(result.decoded[0].event, 'Count')
    assert.deepEqual([0, 1, 2].map(index => result.decoded[0].args[index]), ['17', '29', '43'])
  })
}
for (const alteration of ['missing-topic', 'extra-topic', 'trailing-data']) {
  test(`QA267 ${alteration} never turns a malformed event into another indexed layout`, async () => {
    const abi = new ethers.utils.Interface(counts['Count2.sol'].Count2.abi)
    const log = { address: '0x' + '77'.repeat(20), ...abi.encodeEventLog(abi.getEvent('Count'), [17, 29, 43]) }
    if (alteration === 'missing-topic') log.topics.pop()
    else if (alteration === 'extra-topic') log.topics.push('0x' + '59'.padStart(64, '0'))
    else log.data += '00'.repeat(32)
    const result = await decode([log], counts)
    assert.equal(result.decoded[0].event, undefined)
    assert.deepEqual(result.raw, [log]); assert.equal(result.decoded[0].data, log.data)
  })
}
test('QA267 valid indexed dynamic hashes and unindexed dynamic data remain decodable', async () => {
  const object = { abi: ['event Words(string indexed topic, string body, uint256[] values)'] }
  const abi = new ethers.utils.Interface(object.abi)
  const log = { address: '0x' + '88'.repeat(20), ...abi.encodeEventLog(abi.getEvent('Words'), ['index words', 'body words', [17, 29]]) }
  const result = await decode([log], { 'Words.sol': { Words: object } })
  assert.equal(result.decoded[0].event, 'Words')
  assert.equal(result.decoded[0].args[1], 'body words')
  assert.deepEqual(result.decoded[0].args[2], ['17', '29'])
  assert.equal(result.decoded[0].args[0].hash, log.topics[1])
})

test('QA267 transaction-bound emitter snapshots survive same-address/provider changes and never leak to a cloned transaction', () => {
  const { TxListener } = require('../../../libs/remix-lib/src/execution/txListener.ts')
  const utils = require('../../../libs/remix-lib/src/util.ts')
  const listener = Object.create(TxListener.prototype); listener._resolvedTransactions = {}
  const first = fixture(cases[2]); const second = fixture(cases[3]); const target = '0x' + 'ab'.repeat(20)
  const a = { hash: 'same-hash-on-separate-VM-snapshots', to: target, input: '0x' }
  const b = { ...a }; const before = JSON.stringify(a)
  listener._resolveFunction(first.artifact, a, false)
  listener._resolveFunction(second.artifact, b, false)
  for (const address of [target, target.replace('0x', '41'), ethers.utils.getAddress(target), utils.addressToBase58(target)]) {
    assert.equal(listener.resolvedTransactionContract(a, address), first.artifact)
    assert.equal(listener.resolvedTransactionContract(b, address), second.artifact)
  }
  assert.equal(listener.resolvedTransactionContract({ ...a }, target), null)
  assert.equal(listener.resolvedTransactionContract(a, '0x' + 'cd'.repeat(20)), null)
  assert.equal(listener.resolvedTransactionContract(a, 'invalid'), null)
  assert.equal(JSON.stringify(a), before, 'no ABI or source attached to serializable transaction records')
})
test('QA267 constructor receipt binds only the created address to its resolved source artifact', async () => {
  const { TxListener } = require('../../../libs/remix-lib/src/execution/txListener.ts')
  const listener = Object.create(TxListener.prototype)
  listener._resolvedTransactions = {}; listener._resolvedContracts = {}
  listener.executionContext = { isVM: () => true, web3: () => ({ currentProvider: {} }) }
  const f = fixture(cases[1]); const tx = { hash: 'constructor', to: null, input: '0x' + f.artifact.object.evm.bytecode.object }
  await new Promise((resolve, reject) => listener._resolveTx(tx, { contractAddress: f.log.address }, (error, value) => error ? reject(error) : resolve(value), { 'Nft.sol': contracts['Nft.sol'] }))
  assert.equal(listener.resolvedTransactionContract(tx, f.log.address).object, f.artifact.object)
  assert.equal(listener.resolvedTransactionContract(tx, '0x' + 'cd'.repeat(20)), null)
  const decoder = new EventsDecoder({ resolveReceipt: (_tx, done) => done(null, { logs: [f.log] }), resolveContract: (address, original) => listener.resolvedTransactionContract(original, address) })
  const result = await new Promise((resolve, reject) => decoder.parseLogs(tx, 'Nft', contracts, (error, logs) => error ? reject(error) : resolve(logs)))
  correct(result.decoded[0], cases[1])
})
test('QA267 known emitter with a malformed layout never falls through to another compiled ABI', async () => {
  const coin = fixture(cases[0]); const nft = fixture(cases[1])
  const forged = { ...nft.log, address: coin.log.address }
  const actual = await decode([forged, coin.log], contracts, () => coin.artifact)
  assert.deepEqual(actual.raw, [forged, coin.log])
  assert.equal(actual.decoded[0].event, undefined)
  correct(actual.decoded[1], cases[0])
})

const aliasEvents = {
  coin: 'event Transfer(address indexed from, address indexed to, uint value)',
  wrapped: 'event Transfer(address indexed src, address indexed dst, uint256 wad)',
  tuple: 'event Batch((uint id,(address owner,uint score) child)[] entries, uint total)',
  renamedTuple: 'event Batch((uint256 key,(address account,uint256 points) nested)[] records, uint256 count)'
}
const nestedValues = [[[17, ['0x' + '11'.repeat(20), 29]], [43, ['0x' + '22'.repeat(20), 71]]], 2]
for (const reverse of [false, true]) {
  for (const [kind, definitions, values] of [
    ['coin', [aliasEvents.coin, aliasEvents.wrapped], cases[0].values],
    ['wrapped', [aliasEvents.coin, aliasEvents.wrapped], ['0x' + '33'.repeat(20), '0x' + '44'.repeat(20), 29]],
    ['tuple-array', [aliasEvents.tuple, aliasEvents.renamedTuple], nestedValues]
  ]) {
    test(`QA267 unknown nested ${kind} with renamed equivalent ABI decodes values, reverse=${reverse}`, async () => {
      const objects = definitions.map(definition => ({ abi: [definition] }))
      const compiled = Object.fromEntries((reverse ? [...objects].reverse() : objects).map((object, index) => ['Alias' + index + '.sol', { Alias: object }]))
      const iface = new ethers.utils.Interface(objects[kind === 'wrapped' ? 1 : 0].abi)
      const event = Object.values(iface.events)[0]
      const log = { address: '0x' + '99'.repeat(20), ...iface.encodeEventLog(event, values) }
      const before = JSON.stringify({ compiled, log })
      const result = await decode([log], compiled)
      assert.equal(result.decoded[0].event, event.name)
      const expected = kind === 'tuple-array' ? [[['17', ['0x' + '11'.repeat(20), '29']], ['43', ['0x' + '22'.repeat(20), '71']]], '2'] : values.map(String)
      assert.deepEqual(expected.map((_value, index) => result.decoded[0].args[index]), expected)
      assert.deepEqual(result.raw, [log])
      assert.equal(JSON.stringify({ compiled, log }), before)
    })
  }
}
test('QA267 trusted emitter retains its own names when equivalent renamed candidates exist', async () => {
  const f = fixture(cases[0])
  const result = await decode([f.log], { ...contracts, 'W.sol': { W: { abi: [aliasEvents.wrapped] } } }, () => f.artifact)
  correct(result.decoded[0], cases[0])
  assert.deepEqual(result.decoded[0].inputs.map(input => input.name), ['from', 'to', 'value'])
  assert.equal(result.decoded[0].args.value, '17')
  assert.equal(result.decoded[0].args.wad, undefined)
})
for (const definition of [
  'event Batch((uint key,(address account,bytes32 points) nested)[] records,uint count)',
  'event Batch((uint key,(address account,uint points) nested)[2] records,uint count)'
]) {
  test(`QA267 different recursive component or array type remains a distinct topic: ${definition}`, async () => {
    const object = { abi: [aliasEvents.tuple] }; const iface = new ethers.utils.Interface(object.abi)
    const other = new ethers.utils.Interface([definition])
    assert.notEqual(iface.getEventTopic('Batch'), other.getEventTopic('Batch'))
    const log = { address: '0x' + '99'.repeat(20), ...iface.encodeEventLog(iface.getEvent('Batch'), nestedValues) }
    const result = await decode([log], { 'Tuple.sol': { Tuple: object }, 'Different.sol': { Different: { abi: [definition] } } })
    assert.equal(result.decoded[0].event, 'Batch')
    assert.equal(result.decoded[0].args[1], '2')
  })
}

// Returned QA84879: semantic labels, not just positional values.
{
  const emit = 'event Approval(address indexed owner,address indexed spender,uint value)'
  const reverse = 'event Approval(address indexed spender,address indexed owner,uint value)'
  const a = '0x' + 'a'.repeat(40); const b = '0x' + 'b'.repeat(40)
  const logFor = (abi, values) => { const i = new ethers.utils.Interface([abi]); return { address: '0x' + 'c'.repeat(40), ...i.encodeEventLog(Object.values(i.events)[0], values) } }
  const decode = (objects, log, known) => new Promise((resolve, reject) => {
    const contracts = Object.fromEntries(objects.map((abi, index) => [index + '.sol', { C: { abi: [abi] } }]))
    new EventsDecoder({ resolveReceipt: (_tx, cb) => cb(null, { logs: [log] }), resolveContract: () => known && { object: { abi: [known] } } }).parseLogs({}, 'Router', contracts, (error, value) => error ? reject(error) : resolve(value.decoded[0]))
  })
  for (const order of [[emit, reverse], [reverse, emit]]) {
    test('QA267 unknown nested equivalent names use positions, order=' + order[0], async () => {
      const result = await decode(order, logFor(emit, [a, b, 7]))
      // QA250 #249 retains the agreed value label, never owner/spender.
      assert.deepEqual(result.inputs.map(x => x.name), ['0', '1', 'value'])
      assert.deepEqual(Object.keys(result.args), ['0', '1', '2', 'value'])
      assert.deepEqual([result.args[0], result.args[1], result.args[2]], [ethers.utils.getAddress(a), ethers.utils.getAddress(b), '7'])
      assert.equal(result.args.value, '7'); assert.equal(result.uncertainNames, true)
    })
    test('QA267 known nested identity keeps original labels, order=' + order[0], async () => {
      const result = await decode(order, logFor(emit, [a, b, 7]), emit)
      assert.deepEqual(result.inputs.map(x => x.name), ['owner', 'spender', 'value'])
      assert.equal(result.args.owner, ethers.utils.getAddress(a)); assert.equal(result.args.spender, ethers.utils.getAddress(b))
    })
  }
  for (const other of [emit, 'event Approval(address indexed owner,address indexed spender,uint renamed)', 'event Approval(address indexed,address indexed,uint)']) {
    test('QA267 only agreeing candidate names remain labelled: ' + other, async () => {
      const result = await decode([emit, other], logFor(emit, [a, b, 7]))
      assert.deepEqual(result.inputs.map(x => x.name), other === emit ? ['owner', 'spender', 'value'] : other.includes('renamed') ? ['owner', 'spender', '2'] : ['0', '1', '2'])
      assert.equal(result.uncertainNames === true, other !== emit)
    })
  }
  test('QA267 nested component-only disagreement uses positions and array values', async () => {
    const x = 'event Batch((uint id,address owner)[] entries,uint total)'; const y = 'event Batch((uint key,address account)[] entries,uint total)'
    const result = await decode([x, y], logFor(x, [[[17, a]], 2]))
    assert.deepEqual(result.inputs.map(x => x.name), ['entries', 'total'])
    assert.deepEqual(Object.keys(result.args), ['0', '1', 'total'])
    assert.deepEqual(result.args['0'], [['17', ethers.utils.getAddress(a)]])
    assert.equal(result.uncertainNames, true)
  })
}
