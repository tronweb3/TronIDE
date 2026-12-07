/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const root = require('node:path').resolve(__dirname, '../../..')
const source = fs.readFileSync(root + '/libs/remix-code-reader/src/components/Chat/index.js', 'utf8')
const load = name => import(pathToFileURL(root + '/libs/remix-code-reader/src/services/' + name + '.js').href)
const search = require(root + '/apps/remix-ide/src/app/search/workspace-search.js').searchWorkspaceFiles
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const start = source.indexOf("    if (name === 'read_file') {", source.indexOf('  _executeAiTool ='))
const end = source.indexOf("    if (name === '", start + 8)
assert.ok(start > 0 && end > start)
const execute = new AsyncFunction('name', 'input', 'createToolSuccessResult', 'createToolErrorResult', 'AI_TOOL_ERROR_CODE', 'assertPublicAIFile', 'const {plugin}=this.props;\n' + source.slice(start, end))
async function read (content, input = {}) {
  const protocol = await load('aiTaskProtocol'); const privacy = await load('aiFilePrivacy')
  const fixture = { _safeWorkspacePath: p => p, props: { plugin: { call: async (plugin, method) => { assert.equal(plugin, 'fileManager'); assert.equal(method, 'readFile'); return content } } } }
  return execute.call(fixture, 'read_file', { path: 'contracts/Lines.sol', ...input }, protocol.createToolSuccessResult, protocol.createToolErrorResult, protocol.AI_TOOL_ERROR_CODE, privacy.assertPublicAIFile)
}
const pagedContent = result => JSON.parse(result.summary.slice(result.summary.indexOf('\n') + 1)).content
for (const eol of ['\n', '\r', '\r\n']) {
  test('L1 actual search offset500 is readable with ' + JSON.stringify(eol), async () => {
    const rows = Array.from({ length: 501 }, (_, i) => i === 499 ? 'TARGET500 ' + 'x'.repeat(40) : 'line ' + i + ' ' + 'x'.repeat(40))
    const text = rows.join(eol); assert.ok(text.length > 20000)
    const found = search([{ path: 'contracts/Lines.sol', content: text }], 'TARGET500')
    assert.equal(found.results.length, 1); assert.equal(found.results[0].line, 500)
    const result = await read(text, { offset: found.results[0].line, limit: 1 })
    assert.match(result.summary, /lines 500-500 of 501/)
    assert.equal(pagedContent(result), rows[499])
  })
  for (const n of [19999, 20000, 20001]) {
    test('L4 first-line length' + n + ' before ' + JSON.stringify(eol), async () => {
      const text = 'x'.repeat(n) + eol + 'y'.repeat(21000)
      const result = await read(text, { offset: 1, limit: 2 })
      assert.equal(pagedContent(result), 'x'.repeat(Math.min(n, 20000)))
      assert.match(result.summary, n <= 20000 ? /lines 1-1 of 2.*continue with offset: 2/ : /single line exceeds 20000/)
    })
  }
}
test('L2 mixed internal separators and whitespace remain literal', async () => {
  const result = await read('first\r\n  second\rthird \t\nlast', { offset: 2, limit: 2 })
  assert.match(result.summary, /lines 2-3 of 4/); assert.equal(pagedContent(result), '  second\rthird \t')
})
for (const n of [19999, 20000, 20001]) {
  test('L3 default character length' + n + ' with CR logical count', async () => {
    const text = 'A\rB\r' + 'x'.repeat(n - 4); const result = await read(text)
    assert.deepEqual(JSON.parse(result.summary.split('\n')[0]), { path: 'contracts/Lines.sol', content: text.slice(0, 20000) })
    if (n > 20000) assert.match(result.summary, /has 3 lines/)
    else assert.doesNotMatch(result.summary, /truncated at/)
  })
}
test('L4 empty first line is complete rather than oversized', async () => {
  const result = await read('\r' + 'x'.repeat(21000), { offset: 1, limit: 2 })
  assert.match(result.summary, /lines 1-1 of 2.*continue with offset: 2/); assert.equal(pagedContent(result), '')
})
for (const offset of [0, 1, 2, 4, 5, 6]) {
  test('L5 offset boundary ' + offset, async () => {
    const result = await read('one\rtwo\rthree\rfour\rfive', { offset, limit: 1 })
    if (offset === 6) assert.match(result.summary, /has 5 line\(s\); offset 6 is past the end/)
    else { const first = Math.max(1, offset); assert.equal(pagedContent(result), ['one', 'two', 'three', 'four', 'five'][first - 1]); assert.match(result.summary, new RegExp('lines ' + first + '-' + first + ' of 5')) }
  })
}
for (const limit of [1999, 2000, 2001]) {
  test('L5 requested limit boundary ' + limit, async () => {
    const result = await read(Array.from({ length: 2002 }, () => 'x').join('\r'), { offset: 1, limit })
    const delivered = Math.min(limit, 2000)
    assert.equal(pagedContent(result), Array.from({ length: delivered }, () => 'x').join('\r')); assert.match(result.summary, new RegExp('lines 1-' + delivered + ' of 2002'))
  })
}
test('L6 empty file and trailing CR line retain logical identity', async () => {
  const empty = await read('', { offset: 1, limit: 1 }); assert.match(empty.summary, /lines 1-1 of 1/); assert.equal(pagedContent(empty), '')
  const trailing = await read('字\r', { offset: 2, limit: 1 }); assert.match(trailing.summary, /lines 2-2 of 2/); assert.equal(pagedContent(trailing), '')
})

for (const [limit, delivered] of [[undefined, 400], [399, 399], [400, 400], [401, 401], [0, 400], [1, 1], [2, 2]]) {
  test('L5 default and lower limit boundary ' + limit, async () => {
    const result = await read('x\r\n'.repeat(401) + 'last', { offset: 1, ...(limit === undefined ? {} : { limit }) })
    assert.match(result.summary, new RegExp('lines 1-' + delivered + ' of 402'))
    assert.equal(pagedContent(result), Array.from({ length: delivered }, () => 'x').join('\r\n'))
  })
}
for (const eol of ['\n', '\r', '\r\n']) {
  test('L4 capped multi-line range keeps complete lines for ' + JSON.stringify(eol), async () => {
    const result = await read('skip' + eol + 'aa' + eol + 'b'.repeat(19996) + eol + 'c'.repeat(100), { offset: 2, limit: 3 })
    assert.match(result.summary, /lines 2-3 of 4.*continue with offset: 4/)
    assert.equal(pagedContent(result), 'aa' + eol + 'b'.repeat(19996))
  })
}
test('L6 Unicode and mixed delimiters preserve editable source exactly', async () => {
  const result = await read('header\r\n  合约😀\rtrailing \t\nlast', { offset: 2, limit: 2 })
  assert.equal(pagedContent(result), '  合约😀\rtrailing \t')
})
