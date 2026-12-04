/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const braces = require('../../../libs/braces-patched')
const CachePolicy = require('../../../libs/http-cache-semantics-patched')

// These are local, public test fixtures, never real user cookies or services.
const request = { url: 'https://qa.invalid/profile', method: 'GET', headers: { host: 'qa.invalid', cookie: 'qa-alice' } }
const otherUser = { ...request, headers: { host: 'qa.invalid', cookie: 'qa-bob', 'cache-control': 'max-stale=86400' } }
function policy (headers, options) { return new CachePolicy(request, { status: 200, headers }, options) }
const deep = (open, close) => open.repeat(300) + 'x' + close.repeat(300)

test('CVE-2026-93687: brace and parenthesis nesting fail before recursive sinks exhaust the stack', () => {
  for (const input of [deep('{', '}'), deep('(', ')'), '{'.repeat(300) + 'x']) {
    for (const method of ['parse', 'compile', 'expand', 'stringify']) {
      assert.throws(() => braces[method](input, { maxDepth: false }), /Nesting limit/)
    }
    assert.throws(() => braces(input), /Nesting limit/)
  }
})
test('CVE-2026-93687: caller-supplied deep and cyclic ASTs cannot bypass the depth limit', () => {
  let ast = { type: 'text', value: 'x' }
  for (let i = 0; i < 300; i++) ast = { type: 'root', nodes: [ast] }
  const cyclic = { type: 'root', nodes: [] }; cyclic.nodes.push(cyclic)
  for (const method of ['compile', 'expand', 'stringify']) {
    assert.throws(() => braces[method](ast), /Nesting limit/)
    assert.throws(() => braces[method](cyclic), /Nesting limit/)
  }
})
test('bounded glob expansion, ranges, escapes and regex compilation remain compatible', () => {
  assert.deepEqual(braces.expand('src/{a,b}/{1..3}.js'), ['src/a/1.js', 'src/a/2.js', 'src/a/3.js', 'src/b/1.js', 'src/b/2.js', 'src/b/3.js'])
  assert.equal(braces.compile('src/{a,b}.js'), 'src/(a|b).js')
  assert.equal(braces.stringify(braces.parse('a\\{b,c\\}')), 'a{b,c}')
  assert.equal(braces.compile('('.repeat(16) + 'x' + ')'.repeat(16)), '('.repeat(16) + 'x' + ')'.repeat(16))
})
test('QA210: escapeInvalid preserves upstream braces 3.0.3 range and literal output', () => {
  // Golden outputs independently checked against npm braces@3.0.3; the local
  // depth guard must not pass a new parent context into upstream stringify.
  const dollarBrace = 'qa-${a,b}' // eslint-disable-line no-template-curly-in-string -- Literal glob syntax, not JavaScript interpolation.
  for (const escapeInvalid of [false, true]) {
    for (const pattern of ['qa-{1..3}', 'qa-{1..3..2}', 'qa-{3..1}', 'qa-{a..c}', 'qa-{1..x}', 'qa-{a}', 'qa-{}', dollarBrace, 'qa-{1..xyz}', 'qa-{ab..cd}']) {
      assert.equal(braces.stringify(pattern, { escapeInvalid }), pattern)
    }
    for (const pattern of [dollarBrace, 'qa-{1..xyz}', 'qa-{ab..cd}']) {
      assert.deepEqual(braces.expand(pattern, { escapeInvalid }), [pattern])
    }
    assert.deepEqual(braces.expand('qa-{1..3}', { escapeInvalid }), ['qa-1', 'qa-2', 'qa-3'])
    assert.equal(braces.stringify('qa-\\{a,b\\}', { escapeInvalid }), 'qa-{a,b}')
  }
})
test('QA210: stringify retains the 128-edge AST nesting boundary with escapeInvalid', () => {
  for (const depth of [127, 128, 129]) {
    let ast = { type: 'text', value: 'x' }
    for (let i = 0; i < depth; i++) ast = { type: 'root', nodes: [ast] }
    for (const escapeInvalid of [false, true]) {
      if (depth <= 128) assert.equal(braces.stringify(ast, { escapeInvalid }), 'x')
      else assert.throws(() => braces.stringify(ast, { escapeInvalid, maxDepth: false }), /Nesting limit/)
    }
  }
})
test('CVE-2026-93748: implicitly shared cookies never satisfy max-stale or stale extensions', () => {
  const cached = policy({ 'cache-control': 'max-age=600, stale-while-revalidate=600, stale-if-error=600', 'set-cookie': 'qa-session=alice', etag: '"qa-private"' })
  assert.equal(cached.storable(), false)
  assert.equal(cached.maxAge(), 0)
  assert.equal(cached.timeToLive(), 0)
  assert.equal(cached.satisfiesWithoutRevalidation(otherUser), false)
  const result = cached.evaluateRequest(otherUser)
  assert.equal(result.response, undefined)
  assert.equal(result.revalidation.synchronous, true)
  assert.equal(result.revalidation.headers['if-none-match'], undefined)
  assert.equal(cached.useStaleWhileRevalidate(), false)
  assert.equal(cached._useStaleIfError(), false)
  const restored = CachePolicy.fromObject(cached.toObject())
  assert.equal(restored.evaluateRequest(otherUser).response, undefined)
})
test('non-cacheable and no-cache responses remain misses even with stale opt-ins', () => {
  for (const headers of [
    { 'cache-control': 'no-store, stale-if-error=600' },
    { 'cache-control': 'private, max-age=600, stale-while-revalidate=600' },
    { 'cache-control': 'no-cache, max-age=600, stale-if-error=600' },
    { 'cache-control': 'max-age=600, stale-while-revalidate=600', vary: '*' },
    { 'cache-control': 'proxy-revalidate, stale-if-error=600, max-age=0' }
  ]) {
    const cached = policy(headers)
    assert.equal(cached.evaluateRequest(otherUser).response, undefined)
    assert.equal(cached._useStaleIfError(), false)
    assert.equal(cached.useStaleWhileRevalidate(), false)
  }
})
test('public stale opt-ins, ordinary fresh caching, and private caches preserve their documented behavior', () => {
  const publicCache = policy({ 'cache-control': 'public, max-age=10' })
  publicCache._responseTime -= 20_000
  assert.equal(publicCache.stale(), true)
  assert.equal(publicCache.satisfiesWithoutRevalidation(otherUser), true)
  const fresh = policy({ 'cache-control': 'max-age=600' })
  assert.equal(fresh.satisfiesWithoutRevalidation(request), true)
  const privateCache = policy({ 'cache-control': 'private, max-age=600', 'set-cookie': 'qa-session=alice' }, { shared: false })
  assert.equal(privateCache.storable(), true)
  assert.equal(privateCache.satisfiesWithoutRevalidation(request), true)
})

test('installed Jest and node-gyp dependency paths use the patched policies', () => {
  const path = require('node:path')
  const fs = require('node:fs')
  const micromatchPath = require.resolve('micromatch', { paths: [path.dirname(require.resolve('@jest/transform'))] })
  assert.equal(fs.realpathSync(require.resolve('braces', { paths: [path.dirname(micromatchPath)] })), fs.realpathSync(require.resolve('../../../libs/braces-patched')))
  const micromatch = require(micromatchPath)
  assert.throws(() => micromatch.braces(deep('{', '}')), /Nesting limit/)
  assert.deepEqual(micromatch(['a.js', 'b.ts', 'c.txt'], '*.{js,ts}'), ['a.js', 'b.ts'])
  const fetchPath = require.resolve('make-fetch-happen', { paths: [path.dirname(require.resolve('node-gyp/package.json'))] })
  assert.equal(fs.realpathSync(require.resolve('http-cache-semantics', { paths: [path.dirname(fetchPath)] })), fs.realpathSync(require.resolve('../../../libs/http-cache-semantics-patched')))
})
test('CVE-2026-104861: patched SVG probe handles malformed large headers in a bounded subprocess', () => {
  const path = require('node:path')
  const { execFileSync } = require('node:child_process')
  const lessPath = require.resolve('less', { paths: [path.dirname(require.resolve('@nx/webpack/package.json'))] })
  const probePath = require.resolve('probe-image-size', { paths: [path.dirname(lessPath)] })
  const result = execFileSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict')
    const probe = require(${JSON.stringify(probePath)})
    assert.equal(probe.sync(Buffer.from('<a'.repeat(100000))), null)
    const image = probe.sync(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="20"></svg>'))
    assert.equal(image.width, 10); assert.equal(image.height, 20)
  `], { timeout: 2000, encoding: 'utf8' })
  assert.equal(result, '')
})

test('CVE-2026-111181: simulator body parsing survives trailing compressed bytes and preserves valid requests', () => {
  const path = require('node:path')
  const { execFileSync } = require('node:child_process')
  const simulator = path.resolve(__dirname, '../../../libs/remix-simulator')
  const parserPath = require.resolve('body-parser', { paths: [simulator] })
  const expressPath = require.resolve('express', { paths: [simulator] })
  // Isolate a possible uncaught decoder error from the test runner. Only the
  // child-owned loopback server receives small synthetic payloads; no live API.
  // Oracle: expressjs/body-parser GHSA-27r3-jxmh-p828 and its 1.20.9 regression.
  execFileSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict')
    const http = require('node:http')
    const zlib = require('node:zlib')
    const express = require(${JSON.stringify(expressPath)})
    const parser = require(${JSON.stringify(parserPath)})
    const app = express()
    app.use(parser.urlencoded({ extended: true }))
    app.use(parser.json())
    app.post('/', (req, res) => res.json(req.body))
    app.use((error, req, res, next) => res.status(error.status || 500).json({ error: error.type }))
    const server = app.listen(0, '127.0.0.1', async () => {
      function send (body, type, encoding) {
        return new Promise((resolve, reject) => {
          const headers = { 'Content-Type': type, 'Content-Length': body.length }
          if (encoding) headers['Content-Encoding'] = encoding
          const req = http.request({ host: '127.0.0.1', port: server.address().port, method: 'POST', path: '/', agent: false, headers }, res => {
            const chunks = []
            res.on('data', chunk => chunks.push(chunk))
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }))
          })
          req.on('error', reject)
          req.setTimeout(1500, () => req.destroy(new Error('local parser response timed out')))
          req.end(body)
        })
      }
      try {
        const data = Buffer.from(JSON.stringify({ marker: 'Settings 中文', value: 213 }))
        for (const encoding of [undefined, 'gzip', 'deflate']) {
          const bytes = encoding === 'gzip' ? zlib.gzipSync(data) : encoding === 'deflate' ? zlib.deflateSync(data) : data
          assert.deepEqual(await send(bytes, 'application/json', encoding), { status: 200, body: JSON.parse(data) })
        }
        assert.deepEqual(await send(Buffer.from('marker=fixture&nested[value]=213'), 'application/x-www-form-urlencoded'), { status: 200, body: { marker: 'fixture', nested: { value: '213' } } })
        assert.equal((await send(Buffer.from('{invalid'), 'application/json')).status, 400)
        const trailing = Buffer.concat([zlib.gzipSync(data), Buffer.from([0]), Buffer.alloc(100 * 1024, 0x58)])
        assert.deepEqual(await send(trailing, 'application/json', 'gzip'), { status: 200, body: JSON.parse(data) })
        await new Promise(resolve => setTimeout(resolve, 250))
        assert.deepEqual(await send(data, 'application/json'), { status: 200, body: JSON.parse(data) })
      } catch (error) {
        console.error(error)
        process.exitCode = 1
      } finally {
        server.closeAllConnections()
        server.close()
      }
    })
  `], { timeout: 8000, encoding: 'utf8', stdio: 'pipe' })
})
