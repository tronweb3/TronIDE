/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const bundlePath = path.resolve(__dirname, '../src/assets/plugins/scriptRunner/script-runner.js')
const bundle = fs.readFileSync(bundlePath, 'utf8')
const marker = '878:[function(require,module,exports){\n'
const start = bundle.indexOf(marker) + marker.length
assert.ok(start >= marker.length && bundle.includes('"decode-uri-component":878'))
const end = bundle.indexOf('\n},{}],879:[function', start)
assert.ok(end > start)
const bundledSource = bundle.slice(start, end)
const bundled = { exports: {} }
// Execute only the isolated vendored decoder, never the script runner entrypoint.
// eslint-disable-next-line no-new-func
new Function('module', bundledSource)(bundled)

test('URI decoder shipped module matches the reviewed package and retains its license', () => {
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../../../scripts/sync-script-runner-uri-decoder.cjs')], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

for (const [label, decode, legacy] of [['installed', require('decode-uri-component'), false], ['script runner', bundled.exports, true]]) {
  test('URI decoder ' + label + ' preserves UTF-8, malformed bytes and single-pass decoding', () => {
    for (const [input, expected] of [
      ['', ''], ['plain', 'plain'], ['%41', 'A'], ['%C3%A5', 'å'], ['%E4%B8%AD', '中'], ['%F0%9F%98%80', '😀'],
      ['%FE%FF', '\uFFFD\uFFFD'], ['%41%FE%FF', 'A\uFFFD\uFFFD'], ['%C2', '\uFFFD'], ['%C2%A9', '©'],
      ['%25C2%zz', '%C2%zz'], ['%25%41%zz', '%A%zz'], ['%2525', '%25'], ['%E0%80%80', '%E0%80%80'],
      ['%', '%'], ['%G0', '%G0'], ['%80', '%80'], ['a+b%2Bc', legacy ? 'a b+c' : 'a+b+c']
    ]) assert.equal(decode(input), expected, input)
  })
  test('URI decoder ' + label + ' rejects non-string input without coercion', () => {
    for (const input of [null, undefined, 1, true, {}, []]) assert.throws(() => decode(input), TypeError)
  })
  for (const count of [31999, 32000, 32001]) {
    test('URI decoder ' + label + ' bounds distinct malformed runs count=' + count, () => {
      // Advisory example size and its two adjacent sizes. A separate process
      // bounds the vulnerable baseline; do not freeze the test worker itself.
      const load = legacy ? `const module={exports:{}};new Function('module',${JSON.stringify(bundledSource)})(module);const decode=module.exports;` : `const decode=require(${JSON.stringify(require.resolve('decode-uri-component'))});`
      const code = load + `let input='';for(let i=0;i<${count};i++)input+='%'+Math.floor(i/256).toString(16).padStart(2,'0')+'%'+(i%256).toString(16).padStart(2,'0')+'x';const result=decode(input+'%zz');require('node:assert/strict').ok(result.endsWith('x%zz'));`
      const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
      assert.equal(result.error?.code, undefined, 'the decoder must finish within the isolated 3s budget')
      assert.equal(result.status, 0, result.stderr)
    })
  }
}

test('URI decoder legacy query-string consumer remains callable and decodes form-style plus', () => {
  const marker = '1133:[function(require,module,exports){\n'
  const start = bundle.indexOf(marker) + marker.length
  const end = bundle.indexOf('\n},{"decode-uri-component":878', start)
  assert.ok(start >= marker.length && end > start)
  const consumer = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', bundle.slice(start, end))(name => {
    if (name === 'decode-uri-component') return bundled.exports
    if (name === 'object-assign') return Object.assign
    if (name === 'strict-uri-encode') return value => encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
    throw new Error('Unexpected query-string dependency: ' + name)
  }, consumer, consumer.exports)
  assert.deepEqual({ ...consumer.exports.parse('label=a+b%2Bc&name=%E4%B8%AD&bad=%25C2%zz') }, { label: 'a b+c', name: '中', bad: '%C2%zz' })
})

test('URI decoder installed ESM query-string consumer keeps existing query semantics', async () => {
  const { default: queryString } = await import('query-string')
  assert.deepEqual({ ...queryString.parse('label=a+b%2Bc&name=%E4%B8%AD&bad=%25C2%zz') }, { label: 'a b+c', name: '中', bad: '%C2%zz' })
})
