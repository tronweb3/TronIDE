'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
// Mutations are separate artifact files; never rewrite the production module.
const { scanBytecode } = require(process.env.TRONIDE_QA_ANALYSIS_SOURCE || path.resolve(__dirname, '../src/app/lib/prague-osaka-compatibility'))

for (const total of [49999, 50000, 50001]) {
  test(`QA251 #48 deep-stack traversal charges ${total} work units`, () => {
    // Input depths 0..255 cost 2161; 2988 depth-256 JUMPDESTs cost 47808;
    // STOP costs 16. Empty-stack padding contributes the remaining 14..16.
    // Unreachable STATICCALL selects target analysis without adding work.
    const bytecode = '5b'.repeat(total - 49985) + '5f'.repeat(256) + '5b'.repeat(2988) + '00fa'
    const scan = scanBytecode(bytecode, 'runtime')
    assert.equal(scan.valid, true)
    assert.deepEqual(scan.matches, [])
    assert.equal(scan.workLimitReached, total > 50000)
    if (total > 50000) assert.match(scan.reason, /bounded work limit/)
    else assert.equal(scan.reason, null)
  })

  test(`QA251 #49 pending executable child with parent cost ${total} is not silently skipped`, () => {
    // Seven shallow instructions + one unit to copy the executable slice.
    // At parent cost 49999 the remaining unit scans its STOP; at 50000
    // the parent completes but its child remains queued; at 50001 root
    // extraction itself exhausts the budget. No lowered test-only budget.
    const padding = total - 8
    const offset = padding + 13 // PUSH1, PUSH2, PUSH1, CODECOPY, PUSH1, PUSH1, RETURN.
    const init = '5b'.repeat(padding) + '600161' + offset.toString(16).padStart(4, '0') + '60003960016000f3'
    assert.equal(init.length / 2, offset)
    const scan = scanBytecode({ object: init + '00', sourceMap: Array(padding + 7).fill('0:1:0').join(';') }, 'creation')
    assert.equal(scan.valid, true)
    assert.deepEqual(scan.matches, [])
    assert.equal(scan.workLimitReached, total >= 50000)
    if (total >= 50000) assert.match(scan.reason, /bounded work limit/)
    else assert.equal(scan.reason, null)
  })
}
