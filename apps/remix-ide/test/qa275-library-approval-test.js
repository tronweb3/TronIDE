'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const root = path.resolve(__dirname, '../../..')
const req = Module.createRequire(root + '/package.json')
const ts = req('typescript')
function loadFixture (file, prefixBoundary, functionNames, exports) {
  const source = fs.readFileSync(file, 'utf8')
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const added = ast.statements
    .filter((n) => ts.isFunctionDeclaration(n) && functionNames.includes(n.name?.text))
    .map((n) => n.getText(ast))
  const boundary = source.indexOf(prefixBoundary)
  assert.ok(boundary > 0)
  const m = new Module(file, module)
  m.filename = file
  m.paths = Module._nodeModulePaths(path.dirname(file))
  m._compile(source.slice(0, boundary) + '\n' + added.join('\n') + '\nmodule.exports={' + exports + '}', file)
  return m.exports
}
const { transactionFixture } = loadFixture(
  root + '/apps/remix-ide/test/qa232-deployment-source-test.js',
  "\ntest('D1",
  ['transactionFixture'],
  'transactionFixture'
)
const { make } = loadFixture(
  root + '/apps/remix-ide/test/qa259-library-operation-test.js',
  "\ntest('QA259 operation Cancel",
  [],
  'make'
)
const a = '0x' + 'ab'.repeat(20)
const b = '0x' + 'cd'.repeat(20)
const initial = () => ({ autoDeployLib: false, linkReferences: { 'One.sol': { One: a } } })
async function run (change, late = false) {
  const f = transactionFixture()
  const g = make()
  g.selected.bytecodeObject = g.selected.object.evm.bytecode.object
  g.selected.contract = { file: 'Root.sol' }
  f.tab._aiSelectedContract = () => g.selected
  f.tab._aiDropdownLogic = () => ({ getCompilerContracts: () => g.contracts })
  let metadata = initial()
  let readCount = 0
  f.tab.call = async () => {
    readCount++
    return JSON.parse(JSON.stringify(metadata))
  }
  const sent = []
  for (const mode of ['deployContractWithLibrary', 'deployContractAndLibraries']) {
    f.tab.blockchain[mode] = (_s, _a, m, _cs, callbacks) => {
      sent.push({ mode, metadata: m })
      callbacks.finalCb(null, g.selected, a, { transactionHash: 'ef'.repeat(32) })
    }
  }
  const intent = { operation: 'deploy', contractName: 'Root', sourceFile: 'Root.sol', args: ['7'] }
  const report = await f.tab.aiPreflightTransaction(intent)
  assert.equal(report.ready, true, report.summary)
  if (!late) metadata = change(metadata)
  else {
    const resolve = f.tab._aiResolveFrom
    let n = 0
    f.tab._aiResolveFrom = async (...args) => {
      const value = await resolve(...args)
      if (++n === 2) metadata = change(metadata)
      return value
    }
  }
  const result = await f.tab.aiDeploy({
    ...intent,
    approvalSnapshot: report.approvalSnapshot,
    approvalDeadline: Date.now() + 60000
  })
  return { result, sent, readCount }
}
for (const [name, change] of [
  ['address', () => ({ autoDeployLib: false, linkReferences: { 'One.sol': { One: b } } })],
  ['mode', () => ({ autoDeployLib: true })],
  ['removed', () => null]
]) {
  test('QA275 real preflight rejects ' + name + ' changed after approval', async () => {
    const { result, sent } = await run(change)
    assert.equal(sent.length, 0, 'must not send a target/configuration absent from the approved snapshot')
    assert.equal(result.code, 'NOT_READY')
    assert.equal(result.nothingSent, true)
  })
}
test('QA275 metadata changed after final recheck cannot replace the checked library snapshot', async () => {
  const { result, sent } = await run(() => ({ autoDeployLib: false, linkReferences: { 'One.sol': { One: b } } }), true)
  assert.equal(result.ok, true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].mode, 'deployContractWithLibrary')
  assert.equal(sent[0].metadata.linkReferences['One.sol'].One, a)
})
test('QA275 unchanged explicit library policy remains executable after real preflight', async () => {
  const { result, sent } = await run((x) => x)
  assert.equal(result.ok, true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].mode, 'deployContractWithLibrary')
  assert.equal(sent[0].metadata.linkReferences['One.sol'].One, a)
})
