/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const solc = require('solc')
function load (relative, stubs = {}) {
  const file = path.resolve(__dirname, '../../..', relative)
  const fixture = new Module(file, module); fixture.filename = file; fixture.paths = Module._nodeModulePaths(path.dirname(file))
  const normal = fixture.require.bind(fixture)
  fixture.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  fixture._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, file)
  return fixture.exports
}
const { RemixURLResolver } = load('libs/remix-url-resolver/src/resolve.ts')
const { CompilerImports } = load('libs/remix-core-plugin/src/lib/compiler-content-imports.ts', {
  '@remixproject/engine': { Plugin: class {} }, '@remix-project/remix-url-resolver': { RemixURLResolver }, '../../../remix-tests/sol/tests.sol': ''
})
const { CompileTab } = load('libs/remix-ui/solidity-compiler/src/lib/logic/compileTabLogic.ts', {
  '@remixproject/engine': { Plugin: class {} }, '@remix-project/remix-solidity': { Compiler: class { constructor (resolve) { this.resolve = resolve } } }
})
const url = 'https://raw.githubusercontent.com/qa250/diagnostics/main/Dep.sol'
const dependency = 'pragma solidity ^0.8.0; contract Dep {}'
const diagnostic = (reason, requested = url) => `Unable to import source: "${requested}": ${reason}`
const encodingReason = 'Import source is not valid UTF-8 encoded data. Convert the file to UTF-8 and retry.'
function fixture () {
  const importer = new CompilerImports(); const writes = []
  const provider = { exists: async () => false, captureMutationContext: () => ({}), addExternal: (...args) => { writes.push(args) } }
  importer.call = async (_, method) => method === 'getReviewMode' ? { enabled: false } : method === 'getProviderByName' ? { isConnected: () => false } : provider
  const tab = new CompileTab({}, {}, {}, {}, {}, {})
  tab.call = (_, method, path) => { assert.equal(method, 'resolveAndSave'); return importer.resolveAndSave(path, null) }
  return { importer, writes, read: path => new Promise(resolve => tab.compiler.resolve(path, (error, content) => resolve({ error, content }))) }
}
const cases = [
  ['policy', 'Compiler URL imports require an approved GitHub HTTPS host.', () => { throw new Error('must not fetch') }, 'https://unapproved.invalid/Dep.sol'],
  ['size', 'Import exceeds 2097152 bytes.', () => new Response('x', { headers: { 'content-length': '2097153' } })],
  ['redirect', 'Compiler redirect must resolve to an approved GitHub HTTPS host.', () => { const r = new Response('not read'); Object.defineProperty(r, 'url', { value: 'https://unapproved.invalid/Dep.sol' }); return r }],
  ['Latin-1', encodingReason, () => new Response(Buffer.from('// café\n' + dependency, 'latin1'))],
  ['incomplete UTF-8', encodingReason, () => new Response(new Uint8Array([0xe7, 0x95]))],
  ['HTTP 404', 'Import request failed (404).', () => new Response('not exposed body', { status: 404 })],
  ['empty response body', 'Import response has no readable body.', () => new Response(null)],
  ['stream failure', 'synthetic stream read failed', () => new Response(new ReadableStream({ start (c) { c.error(new TypeError('synthetic stream read failed')) } }))],
  ['network failure', 'synthetic network failed', () => { throw new TypeError('synthetic network failed') }]
]
for (const [name, reason, response, requested = url] of cases) {
  test('QA250 #76 actual resolver and compiler consumer preserve ' + name + ' with no failed cache write', async () => {
    const original = global.fetch; const f = fixture(); let requests = 0
    global.fetch = async () => { requests++; return response() }
    try {
      const result = await f.read(requested)
      assert.equal(result.error, diagnostic(reason, requested)); assert.equal(result.content, undefined); assert.deepEqual(f.writes, [])
      assert.equal(requests, name === 'policy' ? 0 : 1)
      const source = `pragma solidity ^0.8.0; import "${requested}"; contract Main is Dep {}`
      const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Main.sol': { content: source } }, settings: { outputSelection: { '*': { '*': ['abi'] } } } }), { import: () => ({ error: result.error }) }))
      assert.ok(output.errors.find(e => e.severity === 'error').formattedMessage.includes(reason))
      assert.equal(output.contracts, undefined)
      global.fetch = async () => { requests++; return new Response(dependency) }
      assert.deepEqual(await f.read(url), { error: null, content: dependency })
      assert.equal(f.writes.length, 1)
      assert.equal(requests, name === 'policy' ? 1 : 2, 'only explicit retry refetches; failed content is not cached')
    } finally { global.fetch = original }
  })
}
test('QA250 #76 original Error identity and metadata survive import failure', async () => {
  const f = fixture(); const error = Object.assign(new Error('owned upstream reason'), { code: 'SYNTHETIC_REASON' })
  f.importer.urlResolver.resolve = async () => { throw error }
  await assert.rejects(f.importer.resolve(url), actual => actual === error && actual.code === 'SYNTHETIC_REASON')
})
test('QA250 #76 non-Error rejections retain readable text', async () => {
  const f = fixture(); f.importer.urlResolver.resolve = async () => { throw 'synthetic string reason' } // eslint-disable-line no-throw-literal
  await assert.rejects(f.importer.resolve(url), { message: 'synthetic string reason' })
})
test('QA250 #76 valid UTF-8 BOM and split multibyte input retain Unicode without replacement', async () => {
  const original = global.fetch; const f = fixture(); const source = '// 界é\n' + dependency
  const bytes = new TextEncoder().encode('\ufeff' + source)
  global.fetch = async () => new Response(new ReadableStream({ start (controller) { for (const byte of bytes) controller.enqueue(new Uint8Array([byte])); controller.close() } }))
  try { assert.deepEqual(await f.read(url), { error: null, content: source }); assert.equal(f.writes.length, 1) } finally { global.fetch = original }
})
test('QA250 #76 header and streamed byte limits retain N minus one, N and N plus one behavior', async () => {
  const original = global.fetch
  try {
    for (const declared of [true, false]) {
      for (const length of [15, 16, 17]) {
        const f = fixture()
        f.importer.urlResolver = new RemixURLResolver('https:', { allowedHttpHosts: ['raw.githubusercontent.com'], maxBytes: 16 })
        const content = 'é' + 'a'.repeat(length - 2)
        global.fetch = async () => new Response(content, { headers: declared ? { 'content-length': String(length) } : {} })
        const result = await f.read(url)
        if (length <= 16) { assert.deepEqual(result, { error: null, content }); assert.equal(f.writes.length, 1) } else {
          assert.deepEqual(result, { error: diagnostic('Import exceeds 16 bytes.'), content: undefined }); assert.deepEqual(f.writes, [])
        }
      }
    }
  } finally { global.fetch = original }
})

for (const header of ['text/plain; charset=iso-8859-1', 'text/plain; CHARSET="  LATIN1  "', 'text/plain; charset=windows-1252', 'text/plain; charset="iso-8859\\-1"', 'text/plain; note="ignored; charset=utf-8"; charset=iso-8859-1', 'text/plain; charset=latin1; charset=utf-8']) {
  test('QA250 #76 declared Latin-1 encoding retains exact author bytes: ' + header, async () => {
    const original = global.fetch; const f = fixture()
    const bytes = Buffer.concat([Buffer.from('// café ', 'latin1'), Buffer.from([0x80]), Buffer.from('\n' + dependency)])
    const expected = '// café €\n' + dependency
    global.fetch = async () => new Response(bytes, { headers: { 'content-type': header } })
    try {
      assert.deepEqual(await f.read(url), { error: null, content: expected }); assert.equal(f.writes[0][1], expected)
      const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Dep.sol': { content: expected } }, settings: { outputSelection: { '*': { '*': ['abi'] } } } })))
      assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), []); assert.ok(output.contracts['Dep.sol'].Dep)
    } finally { global.fetch = original }
  })
}
test('QA250 #76 undeclared, unknown, quoted decoy and first UTF-8 labels never guess Latin-1', async () => {
  const original = global.fetch
  try {
    for (const header of ['', 'text/plain; charset=utf-8', 'text/plain; charset=unknown-qa', 'text/plain; note="ignored; charset=latin1"', 'text/plain; note="ignored; charset=latin1', 'text/plain; note="ignored; charset=latin1\\', 'text/plain; note="ignored; charset=latin1; tail\\', 'text/plain; charset=utf-8; charset=latin1']) {
      global.fetch = async () => new Response(Buffer.from('café', 'latin1'), { headers: { 'content-type': header } })
      assert.deepEqual(await fixture().read(url), { error: diagnostic(encodingReason), content: undefined })
      global.fetch = async () => new Response('café', { headers: { 'content-type': header } })
      assert.deepEqual(await fixture().read(url), { error: null, content: 'café' })
    }
  } finally { global.fetch = original }
})
test('QA250 #76 UTF-8 BOM wins over Latin-1 declaration for every prefix split', async () => {
  const original = global.fetch; const content = '// 界é\n' + dependency
  const bytes = new TextEncoder().encode('\ufeff' + content)
  try {
    for (const split of [0, 1, 2, 3, 4, bytes.length]) {
      global.fetch = async () => new Response(new ReadableStream({ start (c) { c.enqueue(bytes.slice(0, split)); c.enqueue(bytes.slice(split)); c.close() } }), { headers: { 'content-type': 'text/plain; charset=latin1' } })
      assert.deepEqual(await fixture().read(url), { error: null, content })
    }
  } finally { global.fetch = original }
})
test('QA250 #76 short Latin-1 streams and one-byte chunks retain EOF bytes', async () => {
  const original = global.fetch
  try {
    for (const [bytes, content] of [[[], ''], [[0xe9], 'é'], [[0xef, 0xbb], 'ï»'], [[0xe9, 0x80, 0x61], 'é€a'], [[0xe9, 0x80, 0x61, 0xe9], 'é€aé']]) {
      global.fetch = async () => new Response(new ReadableStream({ start (c) { for (const byte of bytes) c.enqueue(new Uint8Array([byte])); c.close() } }), { headers: { 'content-type': 'text/plain; charset=latin1' } })
      assert.deepEqual(await fixture().read(url), { error: null, content })
    }
  } finally { global.fetch = original }
})
test('QA250 #76 Latin-1 and BOM header and stream limits count raw bytes, not string length', async () => {
  const original = global.fetch
  try {
    for (const bom of [true, false]) {
      for (const declared of [true, false]) {
        for (const length of [15, 16, 17]) {
          const f = fixture(); f.importer.urlResolver = new RemixURLResolver('https:', { allowedHttpHosts: ['raw.githubusercontent.com'], maxBytes: 16 })
          const content = bom ? '界' + 'a'.repeat(length - 6) : 'é'.repeat(length)
          const bytes = bom ? new TextEncoder().encode('\ufeff' + content) : new Uint8Array(length).fill(0xe9)
          assert.equal(bytes.length, length)
          global.fetch = async () => new Response(bytes, { headers: { 'content-type': 'text/plain; charset=latin1', ...(declared ? { 'content-length': String(length) } : {}) } })
          assert.deepEqual(await f.read(url), length <= 16 ? { error: null, content } : { error: diagnostic('Import exceeds 16 bytes.'), content: undefined })
        }
      }
    }
  } finally { global.fetch = original }
})
