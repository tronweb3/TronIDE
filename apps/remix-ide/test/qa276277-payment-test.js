'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const root = path.resolve(__dirname, '../../..')
const ts = require('typescript')
const panel = root + '/apps/remix-ide/src/app/udapp/run-tab.js'
const ast = ts.createSourceFile(panel, fs.readFileSync(panel, 'utf8'), ts.ScriptTarget.Latest, true)
let method
function visit (n) { if (ts.isMethodDeclaration(n) && n.name.getText(ast) === '_aiTxMeta') method = n.getText(ast); ts.forEachChild(n, visit) }
visit(ast); assert.ok(method)
const normalize = require('node:vm').compileFunction('return ({' + method + '})._aiTxMeta')()
for (const [label, input] of [['absent', {}], ['undefined', { tokenId: undefined, tokenValue: undefined }], ['null', { tokenId: null, tokenValue: null }], ['empty', { tokenId: '', tokenValue: '' }], ['numeric zero', { tokenId: 0, tokenValue: 0 }], ['string zero', { tokenId: '0', tokenValue: '0' }]]) {
  test('QA276 explicit token isolation for ' + label, () => assert.deepEqual(normalize(input), { value: '0', tokenId: '0x0', tokenValue: '0x0' }))
}
for (const amount of ['1', '4', '20'])test('QA276 exact positive TRC10 raw units ' + amount, () => assert.deepEqual(normalize({ value: '7', tokenId: '1000001', tokenValue: amount }), { value: '7', tokenId: '0xf4241', tokenValue: { 1: '0x1', 4: '0x4', 20: '0x14' }[amount] }))
for (const input of [{ value: '-1' }, { tokenId: '-1', tokenValue: '1' }, { tokenId: '1000001', tokenValue: '-1' }, { tokenId: '1000001', tokenValue: '0.5' }, { tokenId: '1000001' }, { tokenValue: '1' }])test('QA276 rejects invalid payment ' + JSON.stringify(input), () => assert.throws(() => normalize(input)))
const fixture = root + '/apps/remix-ide/test/qa259-library-operation-test.js'
const source = fs.readFileSync(fixture, 'utf8'); const boundary = source.indexOf("\ntest('QA259 operation Cancel")
assert.ok(boundary > 0)
const subject = new Module(fixture, module); subject.filename = fixture; subject.paths = Module._nodeModulePaths(path.dirname(fixture))
subject._compile(source.slice(0, boundary) + '\nmodule.exports={make,txFormat}', fixture)
const { make } = subject.exports
for (const mode of ['manual', 'ai-zero', 'ai-positive']) {
  for (const contract of ['Root', 'Nested']) {
    test('QA277 automatic libraries isolate payment ' + mode + ' ' + contract, async () => {
      const input = mode === 'manual' ? undefined : normalize(mode === 'ai-zero' ? {} : { value: '7', tokenId: '1000001', tokenValue: '4' })
      const f = make({ contract, txMeta: input }); const sent = []; let panelValue = '3'; let panelTokens = { tokenId: '0xf4241', tokenValue: '0x14' }; let valueReads = 0; let tokenReads = 0
      f.chain.transactionContextAPI.getValue = cb => { valueReads++; cb(null, panelValue) }
      f.chain.transactionContextAPI.getExtendValue = cb => { tokenReads++; cb(null, { ...panelTokens }) }
      f.chain.runTx = (args, _confirm, _continue, _prompt, done) => {
      // Native operation fixture observes producer args BEFORE any fallback.
      // A separate consumer/rawRun fixture and actual VM UI must verify wiring.
        sent.push({ name: args.data.contractName, value: args.value, tokenId: args.tokenId, tokenValue: args.tokenValue })
        panelValue = '0'; panelTokens = { tokenId: '0x0', tokenValue: '0x0' }
        done(null, { transactionHash: String(sent.length).repeat(64), receipt: { status: true, contractAddress: '0x' + String(sent.length).repeat(40) } })
      }
      const before = JSON.stringify(f.contracts); const inputBefore = JSON.stringify(input)
      const result = await f.run(); assert.equal(result[0], null); assert.equal(sent.length, contract === 'Root' ? 2 : 3)
      for (const library of sent.slice(0, -1))assert.deepEqual(library, { name: library.name, value: '0', tokenId: '0x0', tokenValue: '0x0' }, 'library must explicitly prevent all panel inheritance')
      const main = sent.at(-1); const expected = mode === 'manual' ? { value: '3', tokenId: '0xf4241', tokenValue: '0x14' } : JSON.parse(inputBefore)
      assert.deepEqual(main, { name: contract, ...expected }); assert.equal(JSON.stringify(f.contracts), before); assert.equal(JSON.stringify(input), inputBefore)
      assert.equal(valueReads, mode === 'manual' ? 1 : 0); assert.equal(tokenReads, mode === 'manual' ? 1 : 0)
    })
  }
}
for (const value of ['0', '1'])test('QA276 SUN zero boundary ' + value, () => assert.deepEqual(normalize({ value }), { value, tokenId: '0x0', tokenValue: '0x0' }))
for (const getter of ['getValue', 'getExtendValue']) {
  for (const failure of ['callback', 'throw', 'missing']) {
    test('QA277 payment preflight refuses before any library ' + getter + ' ' + failure, async () => {
      const f = make(); let sends = 0
      f.chain.runTx = (_args, _c, _co, _p, done) => { sends++; done(null, { transactionHash: String(sends).repeat(64), receipt: { status: true, contractAddress: '0x' + String(sends).repeat(40) } }) }
      f.chain.transactionContextAPI.getValue = cb => cb(null, '3')
      f.chain.transactionContextAPI.getExtendValue = cb => cb(null, { tokenId: '0xf4241', tokenValue: '0x14' })
      const error = Error('synthetic payment validation refusal')
      f.chain.transactionContextAPI[getter] = cb => { if (failure === 'throw') throw error; if (failure === 'callback') cb(error); else cb(null, undefined) }
      const result = await f.run(); assert.ok(result[0]); assert.equal(sends, 0); assert.equal(result[3].nothingSent, true); assert.equal(result[3].broadcastStarted, false)
    })
  }
}
test('QA277 context change during payment capture prevents every send', async () => {
  const f = make(); let sends = 0
  f.chain.runTx = (_args, _c, _co, _p, done) => { sends++; done(null, { transactionHash: String(sends).repeat(64), receipt: { status: true, contractAddress: '0x' + String(sends).repeat(40) } }) }
  f.chain.transactionContextAPI.getValue = cb => { f.context.workspace = 'different'; cb(null, '3') }
  const result = await f.run(); assert.ok(result[0]); assert.equal(sends, 0); assert.equal(result[3].nothingSent, true)
})
test('QA277 duplicate payment callback does not repeat library or constructor', async () => {
  const f = make(); const observed = []; f.chain.transactionContextAPI.getValue = cb => { cb(null, '3'); cb(null, '9') }
  f.chain.transactionContextAPI.getExtendValue = cb => { cb(null, { tokenId: '0xf4241', tokenValue: '0x14' }); cb(Error('late rejection')) }
  const original = f.chain.runTx; f.chain.runTx = (...args) => { observed.push({ value: args[0].value, tokenId: args[0].tokenId, tokenValue: args[0].tokenValue }); return original(...args) }
  const result = await f.run(); assert.equal(result[0], null); assert.deepEqual(observed, [{ value: '0', tokenId: '0x0', tokenValue: '0x0' }, { value: '3', tokenId: '0xf4241', tokenValue: '0x14' }])
})
test('QA277 legacy API without compatibility callback still captures the main payment', async () => {
  const f = make(); delete f.chain.transactionContextAPI.validateDeploymentCompatibility
  f.chain.transactionContextAPI.getValue = cb => cb(null, '3')
  f.chain.transactionContextAPI.getExtendValue = cb => cb(null, { tokenId: '0xf4241', tokenValue: '0x14' })
  const observed = []; f.chain.runTx = (args, _c, _co, _p, done) => { observed.push({ value: args.value, tokenId: args.tokenId, tokenValue: args.tokenValue }); done(null, { transactionHash: String(observed.length).repeat(64), receipt: { status: true, contractAddress: '0x' + String(observed.length).repeat(40) } }) }
  const result = await f.run(); assert.equal(result[0], null); assert.deepEqual(observed, [{ value: '0', tokenId: '0x0', tokenValue: '0x0' }, { value: '3', tokenId: '0xf4241', tokenValue: '0x14' }])
})
test('QA277 payment capture preserves the operation-bound review cancellation object', async () => {
  const originalCancel = { isCancelled: () => false }; const boundCancel = { isCancelled: () => false }
  const f = make({ txMeta: { value: '0', tokenId: '0x0', tokenValue: '0x0', cancelState: originalCancel } }); f.chain._bindReviewCancellation = () => boundCancel
  const cancels = []; const original = f.chain.runTx; f.chain.runTx = (...args) => { cancels.push(args[0].cancelState); return original(...args) }
  const result = await f.run(); assert.equal(result[0], null); assert.equal(cancels.length, 2); for (const cancel of cancels)assert.equal(cancel, boundCancel)
})
for (const [locale, expected] of [['en', 'Deployment payment is unavailable. Nothing was sent.'], ['zh-CN', '无法读取部署金额，未发送任何交易。'], ['zh-TW', '無法讀取部署金額，未傳送任何交易。']]) {
  test('QA277 owned missing-payment diagnostic ' + locale, async () => {
    const { captureDeploymentPayment } = require('../src/blockchain/deployment-operation')
    const { setLocale, t } = require('../../../libs/remix-ui/i18n'); const { isUiError, uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
    setLocale(locale)
    try { await assert.rejects(captureDeploymentPayment({ transactionContextAPI: { getValue: cb => cb(null, undefined) } }), error => { assert.equal(isUiError(error), true); assert.equal(t(uiErrorMessage(error)), expected); return true }) } finally { setLocale('en') }
  })
}
