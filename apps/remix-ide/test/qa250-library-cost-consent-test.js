/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const file = require.resolve('./qa259-library-operation-test.js')
const source = fs.readFileSync(file, 'utf8')
const harness = new Module(file, module); harness.filename = file; harness.paths = Module._nodeModulePaths(path.dirname(file))
harness._compile(source.split('\ntest(')[0] + '\nmodule.exports = { make };', file)
const { make } = harness.exports
const active = () => ({ prague: { status: 'active' }, osaka: { status: 'active' } })
for (const [contract, names] of [['One', []], ['Root', ['One.sol:One']], ['Graph', ['One.sol:One', 'Two.sol:Two']], ['Aliases', ['TwinA.sol:Twin', 'TwinB.sol:Twin']], ['Nested', ['Outer.sol:Outer', 'One.sol:One']]]) {
  test('QA250 #256 actual operation discloses distinct qualified graph before any transaction ' + contract, async () => {
    const h = make({ contract, capabilities: active }); const before = JSON.stringify(h.contracts)
    const [error] = await h.run()
    assert.equal(error, null)
    assert.equal(h.libraryApprovals.length, names.length ? 1 : 0)
    if (names.length) {
      const approval = h.libraryApprovals[0]
      assert.equal(approval.count, names.length)
      assert.deepEqual([...approval.libraries].sort(), [...names].sort())
      assert.equal(approval.sent, 0, 'consent must precede all fee-bearing library transactions')
    }
    assert.equal(h.sent.length, names.length + 1)
    assert.equal(JSON.stringify(h.contracts), before, 'disclosure must not mutate compiler artifacts')
  })
}
test('QA250 #256 rejection sends no libraries or constructor and has no-submission proof', async () => {
  const h = make({ contract: 'Graph', capabilities: active, acceptLibraries: false })
  const result = await h.run()
  assert.match(String(result[0]), /cancel/i)
  assert.equal(h.sent.length, 0)
  assert.equal(result[3].nothingSent, true)
  assert.equal(result[3].broadcastStarted, false)
})
for (const changed of ['account', 'source', 'context']) {
  test('QA250 #256 ' + changed + ' change while reviewing costs invalidates before submission', async () => {
    const h = make({
      contract: 'Graph',
      capabilities: active,
      duringLibraryApproval: ({ context, contracts, setAccount }) => {
        if (changed === 'account') setAccount('different-account')
        if (changed === 'context') context.contextEpoch++
        if (changed === 'source') contracts['One.sol'].One.evm.bytecode.object += '00'
      }
    })
    const result = await h.run()
    assert.ok(result[0]); assert.equal(h.sent.length, 0); assert.equal(result[3].nothingSent, true)
  })
}
test('QA250 #256 each repeated deployment discloses new costs; no unsafe reuse across operations', async () => {
  const h = make({ contract: 'Graph', capabilities: active })
  assert.equal((await h.run())[0], null)
  assert.equal((await h.run())[0], null)
  assert.equal(h.libraryApprovals.length, 2)
  assert.deepEqual(h.libraryApprovals.map(x => [x.count, x.sent]), [[2, 0], [2, 3]])
  assert.equal(h.sent.length, 6)
})

// Exercise the real opt-in confirmation's DOM, not a string-presence test.
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const name of ['window', 'document', 'Element', 'HTMLElement', 'Node', 'MutationObserver']) global[name] = dom.window[name]
const i18n = require('../../../libs/remix-ui/i18n')
function confirmation (onPrompt) {
  const file = require.resolve('../src/app/udapp/protocol-analysis-confirmation.js')
  const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file))
  const normal = m.require.bind(m)
  m.require = name => name === '../ui/modaldialog' ? (_title, body, ok, cancel) => onPrompt(body, ok.fn, cancel.fn) : normal(name)
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, file)
  return m.exports.confirmAutomaticLibraryDeployment
}
for (const count of [1, 2]) {
  test('QA250 #256 real cost confirmation count ' + count + ' updates exact EN/CN/TW copy before approval', async () => {
    let root, accept
    const confirm = confirmation((body, ok) => { root = body; accept = ok; document.body.append(body) })
    const libraries = count === 1 ? ['A.sol:L'] : ['a/L.sol:L', 'b/L.sol:L']
    let checks = 0
    const pending = confirm({ count, libraries }, () => { checks++ })
    assert.ok(root); assert.equal(checks, 1)
    const expected = {
      en: `This attempt will deploy ${count} new library contract(s), then the main contract: ${count + 1} transactions in total.`,
      'zh-CN': `本次将新部署 ${count} 个库合约，再部署主合约，共 ${count + 1} 笔交易。`,
      'zh-TW': `本次將新部署 ${count} 個程式庫合約，再部署主合約，共 ${count + 1} 筆交易。`
    }
    try {
      for (const locale of ['en', 'zh-CN', 'zh-TW', 'en']) {
        i18n.setLocale(locale)
        assert.equal(root.querySelector('p').textContent, expected[locale])
        assert.deepEqual([...root.querySelectorAll('li code')].map(x => x.textContent), libraries)
      }
      accept(); await pending; assert.equal(checks, 2)
    } finally { root.remove(); i18n.setLocale('en') }
  })
}
for (const count of [0, -1, 1.5]) {
  test('QA250 #256 malformed count never opens a misleading confirmation ' + count, async () => {
    const confirm = confirmation(() => assert.fail('invalid plan cannot prompt'))
    await assert.rejects(confirm({ count, libraries: [] }, () => {}), /confirmation is unavailable/)
  })
}
for (const outcome of ['cancel', 'changed']) {
  test('QA250 #256 actual modal ' + outcome + ' rejects without recording an approval', async () => {
    let checks = 0
    const confirm = confirmation((_body, ok, cancel) => (outcome === 'cancel' ? cancel : ok)())
    await assert.rejects(confirm({ count: 1, libraries: ['A.sol:L'] }, () => { if (++checks === 2 && outcome === 'changed') throw Error('context changed') }), outcome === 'cancel' ? /Deployment cancelled/ : /context changed/)
  })
}
