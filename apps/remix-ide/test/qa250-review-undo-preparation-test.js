const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<html><body><div id="input"></div></body></html>')
global.window = dom.window; global.document = dom.window.document; Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: dom.window.navigator })
const ace = require('brace')
const filename = path.join(__dirname, '../../remix-ide-pw/tests/qa217-review-session-ownership.spec.ts')
const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true)
const helper = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name.text === 'undoEdit')
assert.ok(helper)
const compiled = ts.transpileModule(helper.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
const undoEdit = vm.runInNewContext(compiled + '\nundoEdit', { document })
const sessions = []
function fixture (count) {
  const session = ace.createEditSession('A SAVED'); sessions.push(session)
  document.getElementById('input').editor = { session }
  for (let i = 0; i < count; i++) session.insert({ row: 0, column: 7 + i }, 'X')
  assert.equal(session.getUndoManager().hasUndo(), false, 'the real Ace delayed callback has not run synchronously')
  const keys = []
  const page = {
    evaluate: callback => Promise.resolve(callback()),
    locator: selector => {
      assert.equal(selector, '#input textarea')
      return {
        press: key => {
          keys.push(key)
          if (key === 'Backspace') session.remove({ start: { row: 0, column: session.getValue().length - 1 }, end: { row: 0, column: session.getValue().length } })
          else session.getUndoManager().undo()
          return Promise.resolve()
        }
      }
    }
  }
  return { session, page, keys }
}
test.afterEach(() => { for (const session of sessions.splice(0)) session.destroy() })
test.after(() => dom.window.close())
for (const key of ['Meta+Z', 'Control+Z']) {
  for (const count of [0, 1, 2]) {
    test(`QA250 #90 ${count} pending edits are ready before keyboard ${key}`, async () => {
      const h = fixture(count)
      await undoEdit(h.page, key)
      assert.deepEqual(h.keys, [key], 'still perform the actual keyboard operation rather than replacing it')
      assert.equal(h.session.getValue(), 'A SAVED')
    })
  }
}
test('QA250 #90 Backspace remains direct deletion without prematurely grouping the edit', async () => {
  const h = fixture(1)
  await undoEdit(h.page, 'Backspace')
  assert.deepEqual(h.keys, ['Backspace'])
  assert.equal(h.session.getValue(), 'A SAVED')
  assert.equal(h.session.getUndoManager().hasUndo(), false)
})
