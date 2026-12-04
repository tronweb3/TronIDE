/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { execFileSync } = require('node:child_process')
const { EventEmitter } = require('node:events')
const { isCompilationCurrent } = require('../../../libs/remix-ui/static-analyser/src/lib/compilation-current')
const root = path.resolve(__dirname, '../../..')
function load (relative, stubs = {}) {
  const file = path.join(root, relative)
  const source = process.env.QA211_BASELINE ? execFileSync('git', ['show', 'HEAD:' + relative], { cwd: root, encoding: 'utf8' }) : fs.readFileSync(file, 'utf8')
  const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file))
  const normal = m.require.bind(m); m.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  m._compile(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, file)
  return m.exports
}
const { RemixURLResolver } = load('libs/remix-url-resolver/src/resolve.ts')
const { CompilerImports } = load('libs/remix-core-plugin/src/lib/compiler-content-imports.ts', {
  '@remixproject/engine': { Plugin: class {} }, '@remix-project/remix-url-resolver': { RemixURLResolver }, '../../../remix-tests/sol/tests.sol': ''
})
const RemixDProvider = load('apps/remix-ide/src/app/files/remixDProvider.js', { './fileProvider': class { constructor () { this.type = 'localhost'; this.event = new EventEmitter() } removePrefix (p) { return p.replace(/^localhost\//, '') } } })
const get = (p, path) => new Promise((resolve, reject) => p.get(path, (e, c) => e ? reject(e) : resolve(c)))

for (const host of ['raw.githubusercontent.com', 'gist.githubusercontent.com', 'gist.github.com', 'github.com']) {
  test('QA211 remote relative imports compile with their original HTTPS parent: ' + host, async () => {
    const url = host === 'github.com' ? 'https://github.com/qa/repo/blob/main/src/Main.sol' : host === 'gist.github.com' ? 'https://gist.github.com/qa/id/raw/revision/Main.sol' : `https://${host}/qa/repo/main/src/Main.sol`
    const parent = 'pragma solidity ^0.8.0; import "./Dep.sol"; contract Main is Dep {}'
    const dep = 'pragma solidity ^0.8.0; contract Dep { function value() external pure returns(uint) { return 42; } }'
    const importer = new CompilerImports()
    importer.urlResolver.resolve = async () => ({ content: parent, cleanUrl: 'qa/Main.sol', type: host === 'github.com' ? 'github' : 'https' })
    const content = await new Promise((resolve, reject) => importer.import(url, null, (e, c) => e ? reject(e) : resolve(c)))
    const expected = new URL('./Dep.sol', url.replace('https://gist.github.com/', 'https://gist.githubusercontent.com/')).href
    assert.ok(content.includes(expected))
    const solc = require('solc')
    const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { [url]: { content } }, settings: { outputSelection: { '*': { '*': ['abi'] } } } }), { import: requested => requested === expected ? { contents: dep } : { error: 'unexpected import: ' + requested } }))
    assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
    assert.ok(output.contracts[url].Main)
  })
}

test('QA211 node_modules provenance rereads only the resolved file; edits, read failures and root changes invalidate it', async () => {
  const files = new Map([['Main.sol', 'import "@qa/Dep.sol";'], ['node_modules/@qa/Dep.sol', 'dependency bytes']])
  const events = new Map(); let failGet = false
  const provider = new RemixDProvider({
    on: (_p, event, callback) => events.set(event, callback),
    call: async (_p, method, args) => {
      if (method === 'exists') return files.has(args.path)
      if (method === 'get') { if (failGet || !files.has(args.path)) throw new Error('disk read failed'); return { content: files.get(args.path) } }
      throw new Error('unexpected daemon method: ' + method)
    }
  })
  provider._isReady = true; provider._registerEvent()
  const importer = new CompilerImports()
  importer.call = async () => provider
  const resolved = await importer.resolveAndSave('@qa/Dep.sol', null)
  assert.equal(resolved, 'dependency bytes')
  assert.equal(provider.getPathFromUrl('@qa/Dep.sol'), 'localhost/node_modules/@qa/Dep.sol')
  const source = { target: 'Main.sol', sources: { 'Main.sol': { content: files.get('Main.sol') }, '@qa/Dep.sol': { content: resolved } } }
  const current = () => isCompilationCurrent(source, p => get(provider, provider.getPathFromUrl(p)))
  assert.equal(await current(), true)
  files.set('node_modules/@qa/Dep.sol', 'new bytes'); assert.equal(await current(), false)
  files.set('node_modules/@qa/Dep.sol', resolved); assert.equal(await current(), true)
  failGet = true; assert.equal(await current(), false, 'cached bytes cannot hide an unavailable disk')
  failGet = false
  events.get('rootFolderChanged')(); assert.equal(provider.getPathFromUrl('@qa/Dep.sol'), '@qa/Dep.sol'); assert.equal(await current(), false)
  const epoch = provider.captureCompilationSourceContext(); provider.close(() => {})
  assert.throws(() => provider.recordCompilationSource('@qa/Dep.sol', 'localhost/node_modules/@qa/Dep.sol', epoch), /connection changed/)
})

test('QA211 compiler URL policy rejects nonallowlisted HTTP before I/O and bounds UTF-8 streamed bytes', async () => {
  const resolver = new CompilerImports().urlResolver
  const original = global.fetch
  const requests = []
  global.fetch = async (url, options) => { requests.push({ url, options }); return new Response('pragma solidity ^0.8.0; contract A {}') }
  try {
    for (const url of ['http://127.0.0.1:65520/qa.sol', 'https://example.com/qa.sol', 'https://raw.githubusercontent.com:4430/qa.sol', 'https://x@raw.githubusercontent.com/qa.sol', 'https://githubXcom/qa/repo/A.sol']) await assert.rejects(resolver.resolve(url), /approved GitHub HTTPS host/)
    assert.equal(requests.length, 0)
    const good = await resolver.resolve('https://raw.githubusercontent.com/qa/repo/main/A.sol')
    assert.match(good.content, /contract A/)
    assert.equal(requests[0].options.credentials, 'omit'); assert.equal(requests[0].options.redirect, 'follow')
    let cancelled = false
    global.fetch = async () => new Response(new ReadableStream({ start (controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)) }, cancel () { cancelled = true } }))
    await assert.rejects(resolver.resolve('https://raw.githubusercontent.com/qa/repo/main/Large.sol'), /exceeds/)
    assert.equal(cancelled, true)
    global.fetch = async () => new Response(new Uint8Array([0xff]))
    await assert.rejects(resolver.resolve('https://raw.githubusercontent.com/qa/repo/main/Binary.sol'), /encoded data/)
    global.fetch = async () => new Response('contract Recovered {}')
    assert.match((await resolver.resolve('https://raw.githubusercontent.com/qa/repo/main/Large.sol')).content, /Recovered/)
    await resolver.resolve('@qa/example/Dep.sol')
  } finally { global.fetch = original }
})

test('QA211 npm redirects remain anonymous, canonical, bounded and retryable', async () => {
  const original = global.fetch
  const resolver = new CompilerImports().urlResolver
  const requests = []
  try {
    global.fetch = async (url, options) => {
      requests.push({ url, options })
      const response = new Response('pragma solidity ^0.8.20; contract Context {}')
      Object.defineProperty(response, 'url', { value: 'https://unpkg.com/@openzeppelin/contracts@5.6.1/utils/Context.sol' })
      return response
    }
    for (const specifier of ['@openzeppelin/contracts/utils/Context.sol', '@openzeppelin/contracts@^5.0.0/utils/Context.sol', '@openzeppelin/contracts@5.0.2/utils/Context.sol']) {
      assert.match((await resolver.resolve(specifier)).content, /contract Context/)
    }
    for (const request of requests) {
      assert.equal(request.options.redirect, 'follow')
      assert.equal(request.options.credentials, 'omit')
      assert.equal(request.options.referrerPolicy, 'no-referrer')
    }
    for (const destination of ['https://foreign.invalid/A.sol', 'http://unpkg.com/A.sol', 'https://unpkg.com:4430/A.sol', 'https://user@unpkg.com/A.sol']) {
      global.fetch = async () => { const response = new Response('forbidden bytes'); Object.defineProperty(response, 'url', { value: destination }); return response }
      await assert.rejects(resolver.resolve('@qa/retry/Dep.sol'), /redirect/)
    }
    global.fetch = async () => new Response('contract Recovered {}')
    assert.match((await resolver.resolve('@qa/retry/Dep.sol')).content, /Recovered/)
  } finally { global.fetch = original }
})

test('QA211 returned Gist and GitHub redirects validate the final approved HTTPS destination before reading bytes', async () => {
  const original = global.fetch
  const requests = []
  const routes = [
    ['https://gist.github.com/qa/0123456789abcdef/raw/Gist.sol', 'https://gist.githubusercontent.com/qa/0123456789abcdef/raw/revision/Gist.sol'],
    ['https://raw.githubusercontent.com/qa/old/main/Dep.sol', 'https://raw.githubusercontent.com/qa/new/main/Dep.sol'],
    ['https://github.com/qa/repo/blob/main/Dep.sol', 'https://raw.githubusercontent.com/qa/repo/main/Dep.sol']
  ]
  try {
    for (const [initial, final] of routes) {
      const resolver = new CompilerImports().urlResolver
      global.fetch = async (url, options) => {
        requests.push({ url, options })
        assert.equal(url, initial.includes('gist.github.com') ? initial.replace('gist.github.com', 'gist.githubusercontent.com') : initial.includes('github.com/') ? 'https://raw.githubusercontent.com/qa/repo/main/Dep.sol' : initial)
        assert.equal(options.redirect, 'follow', 'approved HTTPS handlers must permit their real 302 resolution')
        const response = new Response('pragma solidity ^0.8.20; contract Dep {}')
        Object.defineProperty(response, 'url', { value: final })
        return response
      }
      assert.match((await resolver.resolve(initial)).content, /contract Dep/)
    }
    for (const { options } of requests) {
      assert.equal(options.credentials, 'omit'); assert.equal(options.referrerPolicy, 'no-referrer')
    }
    for (const final of ['https://foreign.invalid/Dep.sol', 'http://gist.githubusercontent.com/Dep.sol', 'https://gist.githubusercontent.com:4430/Dep.sol', 'https://user@gist.githubusercontent.com/Dep.sol', 'https://gist.githubusercontent.com.evil.invalid/Dep.sol', 'https://unpkg.com/Dep.sol']) {
      const resolver = new CompilerImports().urlResolver
      let read = false; let cancelled = false
      global.fetch = async () => ({ url: final, ok: true, body: { cancel: async () => { cancelled = true }, getReader: () => { read = true; throw new Error('untrusted body consumed') } } })
      await assert.rejects(resolver.resolve(routes[0][0]), /redirect/)
      assert.equal(read, false); assert.equal(cancelled, true)
      global.fetch = async () => { const response = new Response('contract Recovered {}'); Object.defineProperty(response, 'url', { value: routes[0][1] }); return response }
      assert.match((await resolver.resolve(routes[0][0])).content, /Recovered/, 'denied redirect must not cache an import')
    }
    const strictResolver = new RemixURLResolver('https:', { allowedHttpHosts: ['raw.githubusercontent.com'], maxBytes: 16 })
    global.fetch = async (_url, options) => { assert.equal(options.redirect, 'error', 'IPFS is not an approved GitHub redirect source'); return new Response('ipfs control') }
    assert.match((await strictResolver.resolve('ipfs://qa-marker')).content, /control/)
  } finally { global.fetch = original }
})

test('QA211 redirected import preserves the exact UTF-8 byte limit and stream cancellation', async () => {
  const original = global.fetch
  const limit = 2 * 1024 * 1024
  try {
    for (const length of [limit - 1, limit, limit + 1]) {
      const resolver = new CompilerImports().urlResolver
      // A multibyte prefix prevents character length from masquerading as byte length.
      const bytes = new TextEncoder().encode('界' + 'a'.repeat(length - 3))
      let cancelled = false
      global.fetch = async () => {
        const response = new Response(new ReadableStream({ start (controller) { controller.enqueue(bytes); if (length <= limit) controller.close() }, cancel () { cancelled = true } }))
        Object.defineProperty(response, 'url', { value: 'https://gist.githubusercontent.com/qa/id/raw/rev/Boundary.sol' })
        return response
      }
      if (length <= limit) assert.equal(Buffer.byteLength((await resolver.resolve('https://gist.github.com/qa/id/raw/Boundary.sol')).content), length)
      else { await assert.rejects(resolver.resolve('https://gist.github.com/qa/id/raw/Boundary.sol'), /exceeds/); assert.equal(cancelled, true) }
    }
  } finally { global.fetch = original }
})

test('QA211 legacy consumers without IDE policy retain their axios transport', async () => {
  const requests = []
  const Legacy = load('libs/remix-url-resolver/src/resolve.ts', { axios: { get: async url => { requests.push(url); return { data: 'legacy bytes' } } } }).RemixURLResolver
  assert.equal((await new Legacy().resolve('https://gist.github.com/qa/id/raw/Legacy.sol')).content, 'legacy bytes')
  assert.deepEqual(requests, ['https://gist.github.com/qa/id/raw/Legacy.sol'])
})

test('QA211 canonical Gist raw host preserves revision, encoded filename and query without rewriting ordinary Gist pages', async () => {
  const original = global.fetch
  try {
    for (const [input, expected] of [
      ['https://gist.github.com/qa/id/raw/revision/%E5%90%88%20%E7%BA%A6.sol?marker=211', 'https://gist.githubusercontent.com/qa/id/raw/revision/%E5%90%88%20%E7%BA%A6.sol?marker=211'],
      ['https://gist.github.com/qa/id', 'https://gist.github.com/qa/id']
    ]) {
      global.fetch = async (url, options) => {
        assert.equal(url, expected); assert.equal(options.credentials, 'omit'); assert.equal(options.referrerPolicy, 'no-referrer')
        const response = new Response('contract Canonical {}'); Object.defineProperty(response, 'url', { value: expected }); return response
      }
      assert.match((await new CompilerImports().urlResolver.resolve(input)).content, /Canonical/)
    }
  } finally { global.fetch = original }
})
