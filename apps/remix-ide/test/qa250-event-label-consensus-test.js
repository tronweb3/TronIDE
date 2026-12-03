'use strict'
const test = require('node:test'); const assert = require('node:assert/strict')
const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', esModuleInterop: true } })
const { ethers } = require('ethers')
const { EventsDecoder } = require('../../../libs/remix-lib/src/execution/eventsDecoder.ts')
const address = '0x' + '11'.repeat(20); const other = '0x' + '22'.repeat(20)
const canonical = 'event Transfer(address indexed from,address indexed to,uint value)'
const values = [address, other, 17]
function decode (abis, definition = canonical, items = values, known) {
  const abi = new ethers.utils.Interface([definition]); const event = Object.values(abi.events)[0]
  const log = { address: '0x' + '33'.repeat(20), ...abi.encodeEventLog(event, items) }
  const contracts = Object.fromEntries(abis.map((abi, i) => [i + '.sol', { C: { abi: [abi] } }]))
  const before = JSON.stringify(contracts)
  return new Promise((resolve, reject) => new EventsDecoder({ resolveReceipt: (_tx, cb) => cb(null, { logs: [log] }), resolveContract: () => known && { object: { abi: [known] } } }).parseLogs({}, 'Router', contracts, (error, result) => {
    if (error) return reject(error)
    assert.deepEqual(result.raw, [log]); assert.equal(JSON.stringify(contracts), before)
    resolve(result.decoded[0])
  }))
}
for (let count = 0; count <= 3; count++) {
  for (const reverse of [false, true]) {
    test(`QA250 #249 retains consensus with ${count} conflicting positions reverse=${reverse}`, async () => {
      const labels = ['from', 'to', 'value']; const alternatives = ['src', 'dst', 'wad']
      const renamed = labels.map((name, index) => index < count ? alternatives[index] : name)
      const second = `event Transfer(address indexed ${renamed[0]},address indexed ${renamed[1]},uint ${renamed[2]})`
      const result = await decode(reverse ? [second, canonical] : [canonical, second])
      assert.deepEqual(result.inputs.map(x => x.name), labels.map((name, index) => index < count ? String(index) : name))
      assert.deepEqual([result.args[0], result.args[1], result.args[2]], [address, other, '17'])
      assert.equal(result.uncertainNames === true, count > 0)
      for (let index = 0; index < 3; index++) {
        if (index < count) { assert.equal(Object.hasOwn(result.args, labels[index]), false); assert.equal(Object.hasOwn(result.args, alternatives[index]), false) } else assert.equal(result.args[labels[index]], [address, other, '17'][index])
      }
    })
  }
}
test('QA250 #249 all candidates must agree, not a majority or last pair', async () => {
  const renamed = 'event Transfer(address indexed from,address indexed to,uint amount)'
  for (const abis of [[canonical, renamed, canonical], [renamed, canonical, canonical], [canonical, canonical, renamed]]) {
    const result = await decode(abis); assert.deepEqual(result.inputs.map(x => x.name), ['from', 'to', '2']); assert.equal(result.args.value, undefined); assert.equal(result.args.amount, undefined)
  }
})
for (const known of [canonical, 'event Transfer(address indexed src,address indexed dst,uint wad)']) {
  test('QA250 #249 known identity retains its own names without warning: ' + known, async () => {
    const result = await decode([canonical, 'event Transfer(address indexed src,address indexed dst,uint wad)'], canonical, values, known)
    assert.deepEqual(result.inputs.map(x => x.name), known === canonical ? ['from', 'to', 'value'] : ['src', 'dst', 'wad']); assert.notEqual(result.uncertainNames, true)
  })
}
test('QA250 #249 unnamed candidate removes only the unmatched alias', async () => {
  const result = await decode([canonical, 'event Transfer(address indexed,address indexed to,uint value)'])
  assert.deepEqual(result.inputs.map(x => x.name), ['0', 'to', 'value']); assert.equal(result.args.from, undefined); assert.equal(result.args.to, other); assert.equal(result.uncertainNames, true)
})
for (const reverse of [false, true]) {
  test('QA250 #249 recursive component conflict retains agreed outer names without nested aliases reverse=' + reverse, async () => {
    const x = 'event Batch((uint id,address owner)[] entries,uint total)'; const y = 'event Batch((uint key,address account)[] entries,uint total)'
    const result = await decode(reverse ? [y, x] : [x, y], x, [[[17, address]], 2])
    assert.deepEqual(result.inputs.map(x => x.name), ['entries', 'total']); assert.deepEqual(result.args[0], [['17', address]])
    // ethers reserves Array.prototype.entries, so it supplies no named alias.
    // Keep the visible ABI name without manufacturing a new Result alias.
    assert.equal(Object.hasOwn(result.args, 'entries'), false)
    assert.deepEqual(Object.keys(result.args[0][0]), ['0', '1']); assert.equal(result.uncertainNames, true)
  })
}
test('QA250 #249 anonymous or different topic count candidate cannot erase agreeing names', async () => {
  for (const rejected of ['event Transfer(address indexed src,address indexed dst,uint indexed wad)', 'event Transfer(address indexed src,address indexed dst,uint wad) anonymous']) {
    const result = await decode([canonical, rejected]); assert.deepEqual(result.inputs.map(x => x.name), ['from', 'to', 'value']); assert.notEqual(result.uncertainNames, true)
  }
})

// Reuse the existing real transaction-table DOM harness, without rerunning its tests.
const fixture = path.join(__dirname, 'deploy-interaction-qa-test.js'); const source = fs.readFileSync(fixture, 'utf8'); const harness = new Module(fixture, module); harness.filename = fixture; harness.paths = Module._nodeModulePaths(path.dirname(fixture))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { logger };', fixture)
const { logger } = harness.exports; const i18n = require('../../../libs/remix-ui/i18n')
for (const uncertain of [false, true]) {
  test('QA250 #249 actual transaction table explains ambiguity and reacts to locale changes uncertain=' + uncertain, async () => {
    const log = await decode(uncertain ? [canonical, 'event Transfer(address indexed from,address indexed to,uint amount)'] : [canonical])
    const raw = [{ address, topics: ['0xabcd'], data: '0x1234' }]; const original = JSON.stringify({ log, raw })
    i18n.setLocale('en')
    const table = logger.createTable({ hash: 'qa249', isCall: true, data: { envMode: 'vm' }, logs: { decoded: [log], raw } }); document.body.append(table)
    try {
      for (const [locale, expected] of [['en', /parameter names are uncertain/], ['zh-CN', /参数名称不确定/], ['zh-TW', /參數名稱不確定/]]) {
        i18n.setLocale(locale)
        const notice = table.querySelector('[data-id="txLoggerEventNamesNoticeqa249"]')
        if (uncertain) { assert.ok(notice, 'A visible explanation must accompany ambiguous labels'); assert.match(notice.textContent, expected) } else assert.equal(notice, null)
        assert.deepEqual(JSON.parse(table.querySelector('details pre').textContent), raw)
        assert.equal(JSON.stringify({ log, raw }), original)
      }
    } finally { table.remove(); i18n.setLocale('en') }
  })
}
