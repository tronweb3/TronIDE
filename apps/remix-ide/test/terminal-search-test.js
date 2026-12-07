'use strict'
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const { find } = require('../src/lib/helper')
// As in terminal-enter-test: exercise the actual method without starting the
// workbench or duplicating its implementation. DOM layout is covered by UI QA.
const source = fs.readFileSync(path.join(__dirname, '../src/app/panels/terminal.js'), 'utf8')
const method = source.slice(source.indexOf('  updateJournal (filterEvent)'), source.indexOf('\n  _appendItem (item)')).trim()
function harness () {
  const journal = {
    childNodes: [],
    set innerHTML (_) { this.childNodes = [] },
    appendChild (node) { this.childNodes.push(...(node.childNodes || [node])) }
  }
  const document = { createDocumentFragment: () => ({ childNodes: [], appendChild (node) { this.childNodes.push(node) } }) }
  const yo = () => ({ textContent: 'No matching transactions or logs.', empty: true })
  const updateJournal = new Function('document', 'yo', 'i18nText', 'matchesSearch', `return function ${method}`)(document, yo, value => value, find) // eslint-disable-line no-new-func
  return { data: { activeFilters: { commands: { log: true, html: true, script: true }, input: '' }, filterFns: { log: find, html: find } }, _INDEX: { commandsMain: {} }, _JOURNAL: [], _view: { journal }, _itemInActiveWorkspace: item => item.workspace === 'qa', updateJournal }
}
function record (text, cmd = 'log') { return { cmd, args: [text], el: { textContent: text }, workspace: 'qa' } }
describe('terminal search refresh', () => {
  it('filters every row type and shows a single empty state for zero matches', () => {
    const terminal = harness()
    terminal._JOURNAL = [record('known receipt'), record('unrelated attempt', 'html')]
    terminal.updateJournal({ type: 'search', value: 'unknown hash' })
    assert.equal(terminal._view.journal.childNodes.length, 1)
    assert(terminal._view.journal.childNodes[0].empty)
    terminal.updateJournal({ type: 'search', value: 'known receipt' })
    assert.deepEqual(terminal._view.journal.childNodes.map(row => row.textContent), ['known receipt'])
  })
  it('keeps new logs filtered and re-evaluates a completed attempt with the unchanged query', () => {
    const terminal = harness()
    const attempt = record('pending', 'html')
    terminal._JOURNAL = [attempt]
    terminal.updateJournal({ type: 'search', value: 'matching hash' })
    terminal._JOURNAL.push(record('unrelated late receipt'))
    terminal.updateJournal({ type: 'refresh' })
    assert(terminal._view.journal.childNodes[0].empty)
    attempt.args = ['matching hash']; attempt.el.textContent = 'matching hash'
    terminal.updateJournal({ type: 'refresh' })
    assert.deepEqual(terminal._view.journal.childNodes.map(row => row.textContent), ['matching hash'])
  })
  it('does not resurrect cleared rows or leak another workspace when a query is cleared', () => {
    const terminal = harness()
    terminal._JOURNAL = [record('visible'), { ...record('cleared'), cleared: true }, { ...record('other'), workspace: 'other' }]
    terminal.updateJournal({ type: 'search', value: '' })
    assert.deepEqual(terminal._view.journal.childNodes.map(row => row.textContent), ['visible'])
  })
  it('keeps child logs hidden while their parent command is disabled', () => {
    const terminal = harness()
    terminal._JOURNAL = [{ ...record('child output'), root: { cmd: 'script' } }]
    terminal.updateJournal({ type: 'deselect', value: 'script' })
    terminal.updateJournal({ type: 'refresh' })
    assert.equal(terminal._view.journal.childNodes.length, 0)
  })
  it('searches the visible serialization of object console arguments', () => {
    const terminal = harness()
    const hash = 'a'.repeat(64)
    terminal.data.filterFns.log = () => false
    terminal._JOURNAL = [{ ...record(`{ "transactionHash": "${hash}", "value": 7 }`), args: [{ transactionHash: hash, value: 7 }] }]
    terminal.updateJournal({ type: 'search', value: hash })
    assert.equal(terminal._view.journal.childNodes.length, 1)
    assert.equal(terminal._view.journal.childNodes[0].empty, undefined)
    terminal.updateJournal({ type: 'search', value: 'no-such-value' })
    assert.equal(terminal._view.journal.childNodes[0].empty, true)
  })
})
