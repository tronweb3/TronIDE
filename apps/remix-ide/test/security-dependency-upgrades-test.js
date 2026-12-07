/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const http = require('node:http')
const vm = require('node:vm')

async function listen (t, handler) {
  const server = http.createServer(handler)
  t.after(() => new Promise(resolve => {
    server.closeAllConnections()
    server.close(resolve)
  }))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return `http://127.0.0.1:${server.address().port}`
}

for (const [arrayHeaders, crossRealm] of [[false, false], [true, false], [false, true], [true, true]]) {
  const advisory = crossRealm ? 'GHSA-mrwp-f3q8-3g9p' : (arrayHeaders ? 'CVE-2026-111756' : 'CVE-2026-111755')
  test(`${advisory}: redirects strip sensitive ${arrayHeaders ? 'array' : 'object'} headers only across origins`, { timeout: 10000 }, async t => {
    const redirects = require(require.resolve('follow-redirects', { paths: [path.dirname(require.resolve('axios/package.json'))] }))
    const inspect = (req, res) => res.end(JSON.stringify(req.headers))
    const target = await listen(t, inspect)
    const origin = await listen(t, (req, res) => {
      if (req.url === '/inspect') return inspect(req, res)
      res.writeHead(302, { Location: req.url === '/cross-origin' ? `${target}/inspect` : '/inspect' })
      res.end()
    })
    // Synthetic credentials only; both origins are ephemeral loopback servers.
    const sensitive = {
      Authorization: 'Bearer fixture',
      'Proxy-Authorization': 'Basic fixture',
      Cookie: 'session=fixture',
      'X-Api^Key': 'caret-fixture',
      'X-Token|Secret': 'pipe-fixture'
    }
    const sensitiveHeaders = crossRealm ? vm.runInNewContext("['X-Api^Key', 'X-Token|Secret']") : ['X-Api^Key', 'X-Token|Secret']
    assert.equal(Array.isArray(sensitiveHeaders), true)
    assert.equal(sensitiveHeaders instanceof Array, !crossRealm)
    const readHeaders = route => new Promise((resolve, reject) => {
      const headers = { ...sensitive, Host: new URL(origin).host, 'X-Public': 'retained' }
      const request = redirects.http.get(`${origin}/${route}`, {
        headers: arrayHeaders ? Object.entries(headers).flat() : headers,
        sensitiveHeaders,
        timeout: 2000
      }, response => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { body += chunk })
        response.once('error', reject)
        response.once('end', () => {
          try { resolve(JSON.parse(body)) } catch (error) { reject(error) }
        })
      })
      request.once('error', reject)
      request.once('timeout', () => request.destroy(new Error('Redirect regression request timed out')))
    })
    const sameOrigin = await readHeaders('same-origin')
    const crossOrigin = await readHeaders('cross-origin')
    for (const [name, value] of Object.entries(sensitive)) {
      assert.equal(sameOrigin[name.toLowerCase()], value, `${name} survives a same-origin redirect`)
      assert.equal(Object.hasOwn(crossOrigin, name.toLowerCase()), false, `${name} must not leak to another origin`)
    }
    assert.equal(sameOrigin['x-public'], 'retained')
    assert.equal(crossOrigin['x-public'], 'retained')
    assert.equal(sameOrigin.host, new URL(origin).host)
    assert.equal(crossOrigin.host, new URL(target).host)
  })
}

test('shell quoting rejects line terminators after a comment without executing shell input', () => {
  const shellQuote = require(require.resolve('shell-quote', { paths: [path.dirname(require.resolve('npm-run-all/package.json'))] }))
  for (const newline of ['\n', '\r', '\u2028', '\u2029']) {
    assert.throws(() => shellQuote.quote(['echo', 'ok', { comment: 'fixture' }, `a${newline}echo unexpected`]), TypeError)
  }
  const args = ['echo', 'two words', 'a"b', "c'd", '$HOME', 'semi;colon', '']
  assert.deepEqual(shellQuote.parse(shellQuote.quote(args)), args)
})

test('browser PBKDF2 handles long passwords once and preserves native derived key bytes', () => {
  const result = execFileSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict')
    const crypto = require('node:crypto')
    const derive = require(${JSON.stringify(require.resolve('pbkdf2/lib/sync'))})
    const password = Buffer.alloc(1024 * 1024, 0x61)
    for (const digest of ['sha256', 'sha512']) {
      const actual = derive(password, 'qa-salt', 1000, 32, digest)
      assert.deepEqual(actual, crypto.pbkdf2Sync(password, 'qa-salt', 1000, 32, digest))
      assert.deepEqual(actual, derive(crypto.createHash(digest).update(password).digest(), 'qa-salt', 1000, 32, digest))
    }
  `], { timeout: 10000, encoding: 'utf8' })
  assert.equal(result, '')
})

test('Mermaid KaTeX ignores inherited trust while ordinary math and explicit trusted links still render', () => {
  const katex = require(require.resolve('katex', { paths: [path.dirname(require.resolve('mermaid/package.json'))] }))
  const expression = '\\href{https://qa.invalid}{x}'
  assert.doesNotMatch(katex.renderToString(expression, Object.create({ trust: true })), /<a\s/)
  assert.match(katex.renderToString(expression, { trust: true }), /<a\s/)
  assert.match(katex.renderToString('E = mc^2'), /class="katex"/)
})

async function installedMocker () {
  const fs = require('node:fs')
  const { pathToFileURL } = require('node:url')
  const filename = require.resolve('@vitest/mocker/node', { paths: [path.dirname(require.resolve('vitest/package.json'))] })
  const source = fs.readFileSync(filename, 'utf8')
  const start = source.indexOf('function interceptorPlugin(')
  const end = source.indexOf('const VALID_ID_PREFIX', start)
  assert.ok(start > 0 && end > start)
  const utils = await import(pathToFileURL(path.join(path.dirname(filename), 'chunk-utils.js')).href)
  const helpers = await import(pathToFileURL(path.join(path.dirname(filename), 'chunk-helpers.js')).href)
  // Load the published plugin verbatim, isolating Vite's external allowlist
  // policy. This repository's legacy Rollup override cannot load the optional
  // Vite dev server; the normalization and code-generation paths are real.
  // eslint-disable-next-line no-new-func -- Trusted installed package fixture, no generated mock source is executed.
  const interceptorPlugin = new Function('createManualModuleSource', 'slash', 'join', 'isFileLoadingAllowed', source.slice(start, end) + '; return interceptorPlugin')(
    utils.c, helpers.s, require('node:path/posix').join,
    (config, filename) => filename.startsWith(config.root + '/')
  )
  return { interceptorPlugin }
}

test('Vitest CVE-2026-112949: manual mock URLs remain data in generated source', async () => {
  const { interceptorPlugin } = await installedMocker()
  for (const url of ['/fixture/module.js', 'x"); globalThis.__qa_injected = true; void("']) {
    const plugin = interceptorPlugin({ registry: { getById: () => ({ type: 'manual', url, resolve: async () => ({ value: null }) }) } })
    const source = await plugin.load.handler('/fixture/module.js')
    // Parse only: never evaluate the generated module or injection marker.
    const ast = require(require.resolve('@babel/parser', { paths: [path.dirname(require.resolve('@babel/core'))] })).parse(source, { sourceType: 'module' })
    const call = ast.program.body[0].declarations[0].init.argument
    assert.equal(call.callee.property.name, 'getFactoryModule')
    assert.equal(call.arguments.length, 1)
    assert.equal(call.arguments[0].value, url, 'a quote cannot terminate the generated URL argument')
    assert.equal(ast.program.body.some(node => node.type === 'ExpressionStatement'), false)
  }
})

test('Vitest CVE-2026-112950: redirect registration rejects both separator traversal forms', async () => {
  const { EventEmitter } = require('node:events')
  const { interceptorPlugin } = await installedMocker()
  const registered = []
  const ws = new EventEmitter(); ws.send = () => {}
  const plugin = interceptorPlugin({ registry: { register: event => registered.push(event) } })
  // Isolate the plugin's real registration/allowlist boundary. This checks
  // normalization on all CI hosts; it is not a native Windows filesystem test.
  plugin.configureServer({
    ws,
    config: {
      root: '/qa/root',
      server: { fs: { strict: true, allow: ['/qa/root'] } },
      fsDenyGlob: () => false,
      safeModulePaths: new Set()
    }
  })
  for (const redirect of ['qa:./allowed.js', 'qa:../outside.js', 'qa:..\\outside.js']) {
    ws.emit('vitest:interceptor:register', { type: 'redirect', id: redirect, url: redirect, redirect })
  }
  assert.equal(registered.length, 1)
  assert.equal(registered[0].redirect, '/qa/root/allowed.js')
})

test('CVE-2023-54404: actual SDK validation runtime rejects oversized bounded collections before visiting elements', () => {
  const { createRequire } = require('node:module')
  const sdk = createRequire(require.resolve('openai'))
  const { z } = sdk('zod')
  for (const kind of ['array', 'set', 'map']) {
    let visited = 0
    const element = z.string().refine(() => { visited++; return true })
    const schema = kind === 'array' ? z.array(element).max(2) : kind === 'set' ? z.set(element).max(2) : z.map(element, element).max(2)
    const wrap = values => kind === 'array' ? values : kind === 'set' ? new Set(values) : new Map(values.map(x => [x, x]))
    for (const count of [1, 2, 3]) {
      visited = 0
      const result = schema.safeParse(wrap(['one', 'two', 'three'].slice(0, count)))
      assert.equal(result.success, count <= 2, kind + ': ' + count)
      assert.equal(visited, count > 2 ? 0 : count * (kind === 'map' ? 2 : 1))
      if (count > 2) assert.deepEqual(result.error.issues.map(issue => issue.code), ['too_big'])
    }
  }
})

for (const entry of ['commonjs', 'esm']) {
  test(`Web3 ${entry} validation preserves format values, missing-field diagnostics and valid ABI inputs with the patched Zod runtime`, async () => {
    const { createRequire } = require('node:module')
    const { pathToFileURL } = require('node:url')
    const personal = createRequire(require.resolve('web3-eth-personal'))
    const validator = entry === 'commonjs' ? personal('web3-validator').validator
      : (await import(pathToFileURL(path.resolve(path.dirname(personal.resolve('web3-validator')), '../esm/index.js')).href)).validator
    for (const value of [254, 255]) assert.equal(validator.validate(['uint8', 'address'], [value, '0x' + '11'.repeat(20)]), undefined)
    for (const value of ['bad', 256, -1, null]) {
      const errors = validator.validate(['uint8'], [value], { silent: true })
      assert.equal(errors[0].params.value, value)
      assert.match(errors[0].message, /must pass "uint8" validation/)
      assert.doesNotMatch(errors[0].message, /required/)
      assert.throws(() => validator.validate(['uint8'], [value]), /must pass "uint8" validation/)
    }
    const required = validator.validate(['uint8'], [undefined], { silent: true })
    assert.match(required[0].message, /required/)
    assert.equal(required[0].params.value, undefined)
    assert.equal(validator.validate(['uint8[2]'], [[1, 2]]), undefined)
    assert.match(validator.validate(['uint8[2]'], [[1]], { silent: true })[0].message, /fewer than 2/)
    assert.match(validator.validate(['uint8[2]'], [[1, 2, 3]], { silent: true })[0].message, /more than 2/)
    const abiRequire = createRequire(personal.resolve('web3-eth'))
    const abi = entry === 'commonjs' ? abiRequire('web3-eth-abi')
      : await import(pathToFileURL(path.resolve(path.dirname(abiRequire.resolve('web3-eth-abi')), '../esm/index.js')).href)
    assert.equal(abi.decodeParameter('uint256', abi.encodeParameter('uint256', '214')), 214n)
    assert.equal(abi.decodeParameter('address', abi.encodeParameter('address', '0x' + '11'.repeat(20))), '0x' + '11'.repeat(20))
  })
}

test('OpenAI structured responses and tools retain schema generation and validation after the Zod upgrade', () => {
  const { createRequire } = require('node:module')
  const sdk = createRequire(require.resolve('openai'))
  const { z } = sdk('zod')
  const { zodResponseFormat, zodFunction } = require('openai/helpers/zod')
  const schema = z.object({ value: z.number().int(), label: z.string() })
  const format = zodResponseFormat(schema, 'qa_result')
  assert.equal(format.json_schema.strict, true)
  assert.equal(format.json_schema.schema.additionalProperties, false)
  assert.deepEqual(format.json_schema.schema.required, ['value', 'label'])
  const tool = zodFunction({ name: 'qa_result', parameters: schema })
  assert.deepEqual(tool.function.parameters, format.json_schema.schema)
  for (const parser of [format, tool]) {
    assert.deepEqual(parser.$parseRaw('{"value":214,"label":"synthetic"}'), { value: 214, label: 'synthetic' })
    assert.throws(() => parser.$parseRaw('{"value":"214","label":"synthetic"}'))
    assert.throws(() => parser.$parseRaw('{"value":214}'))
  }
})

// The CI-blocking October advisories are tested at the installed consumer paths,
// not against separately downloaded packages. All network fixtures are loopback.
const { createRequire } = require('node:module')
const nxRequire = createRequire(require.resolve('@nx/webpack'))
const dtsRequire = createRequire(nxRequire.resolve('@module-federation/dts-plugin'))
const undiciPath = dtsRequire.resolve('undici')
const schemaRequire = createRequire(nxRequire.resolve('schema-utils'))
const ajvRequire = createRequire(schemaRequire.resolve('ajv'))
const uri = ajvRequire('fast-uri')

test('GHSA-xjj6-f33q-929c: excessive content codings reject without an orphaned stream crash', () => {
  execFileSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict')
    const http = require('node:http')
    const { gzipSync } = require('node:zlib')
    const { fetch } = require(${JSON.stringify(undiciPath)})
    const server = http.createServer((req, res) => {
      const count = Number(req.url.slice(1))
      let bytes = Buffer.from('qa-body')
      for (let i = 0; i < count; i++) bytes = gzipSync(bytes)
      res.writeHead(200, { 'Content-Encoding': Array(count).fill('gzip').join(', '), 'Content-Length': bytes.length })
      res.end(count > 5 ? undefined : bytes)
    })
    server.listen(0, '127.0.0.1', async () => {
      try {
        const url = 'http://127.0.0.1:' + server.address().port
        for (const count of [4, 5]) assert.equal(await (await fetch(url + '/' + count)).text(), 'qa-body')
        await assert.rejects(fetch(url + '/6'))
        await new Promise(resolve => setTimeout(resolve, 200))
        assert.equal(await (await fetch(url + '/4')).text(), 'qa-body')
      } catch (error) { console.error(error); process.exitCode = 1 }
      finally { server.closeAllConnections(); server.close() }
    })
  `], { timeout: 8000, encoding: 'utf8', stdio: 'pipe' })
})

test('GHSA-4qv8-2p9j-2685: SSE retained items stop at the upstream 1024-item bounded-parser limit', async () => {
  const { EventSourceStream } = require(path.join(path.dirname(undiciPath), 'lib/web/eventsource/eventsource-stream.js'))
  for (const kind of ['data-lines', 'buffered-chunks']) {
    for (const count of [1023, 1024, 1025]) {
      const stream = new EventSourceStream({ maxEventSize: 4096 })
      let error
      stream.on('error', value => { error = value })
      stream.resume()
      if (kind === 'data-lines') stream.write(Buffer.from('data:\n'.repeat(count)))
      else for (let i = 0; i < count; i++) stream.write(Buffer.from('A'))
      await new Promise(resolve => setImmediate(resolve))
      try {
        if (count > 1024) assert.match(error?.message || '', /EventSource message size exceeded/, kind)
        else assert.equal(error, undefined, kind)
      } finally { stream.destroy() }
    }
  }
})

test('GHSA-f72v-6w45-q472: SRI verifies uppercase and mixed-case algorithms, preserving valid pins', async t => {
  const { fetch, Agent } = require(undiciPath)
  const dispatcher = new Agent()
  t.after(() => dispatcher.close())
  const url = await listen(t, (req, res) => res.end('qa-body'))
  for (const algorithm of ['sha256', 'SHA256', 'Sha256', 'SHA384', 'Sha512']) {
    const digest = text => require('node:crypto').createHash(algorithm.toLowerCase()).update(text).digest('base64')
    assert.equal(await (await fetch(url, { dispatcher, integrity: algorithm + '-' + digest('qa-body') })).text(), 'qa-body')
    await assert.rejects(fetch(url, { dispatcher, integrity: algorithm + '-' + digest('different-body') }))
  }
})

test('GHSA-w74x-v6f9-j3xg: URI normalization cannot activate a percent-encoded scheme', () => {
  for (const input of ['%6Aavascript:alert(1)', '%u006Aavascript:alert(1)', '%64ata:text/plain,fixture']) {
    assert.ok(uri.parse(input).error)
    assert.doesNotMatch(uri.normalize(input), /^(javascript|data):/i)
    assert.throws(() => uri.resolve('https://qa.invalid/', input), /URI scheme is malformed/)
  }
  assert.equal(uri.equal('%68ttp://qa.invalid/', 'http://qa.invalid/'), false)
})

test('GHSA-wjr9-j795-jxcr: URI parsing flags host rewriting instead of silently canonicalizing it', () => {
  for (const input of ['http://a@b@evil.invalid/', 'http://exam\tple.invalid/', 'http://exam\rple.invalid/', 'http://exam\nple.invalid/']) {
    assert.ok(uri.parse(input).error, JSON.stringify(input))
  }
  assert.equal(uri.parse('https://user@example.invalid/path').host, 'example.invalid')
  assert.equal(uri.parse('https://EXAMPLE.invalid/path').error, undefined)
})

test('GHSA-xhq7-xmqj-769h: normalizing relative references preserves their resolved resource', () => {
  const base = 'https://qa.invalid/dir/file'
  for (const [ref, expected] of [['a/../b', 'https://qa.invalid/dir/b'], ['../x', 'https://qa.invalid/x']]) {
    assert.equal(uri.resolve(base, ref), expected)
    assert.equal(uri.resolve(base, uri.normalize(ref)), expected)
  }
  assert.equal(uri.equal('../x', 'x'), false)
})

test('GHSA-333x-w4r6-6crp: suffix references cannot acquire a scheme from a first-segment colon', () => {
  for (const input of ['javascript:alert(1)', 'data:text/plain,fixture', 'vbscript:fixture']) {
    // scheme:x selects a path-only suffix rather than parsing a host:port authority.
    // Malformed authority input is deliberately preserved by normalize(), and
    // must be rejected via parse().error by consumers (upstream README).
    assert.equal(uri.parse(uri.normalize(input, { reference: 'suffix', scheme: 'x' })).scheme, undefined)
    assert.equal(uri.parse(uri.serialize({ path: input }, { reference: 'suffix' })).scheme, undefined)
  }
  assert.equal(uri.resolve('https://qa.invalid/dir/', 'file.sol'), 'https://qa.invalid/dir/file.sol')
  assert.equal(uri.normalize('https://EXAMPLE.invalid/a/../b'), 'https://example.invalid/b')
})

test('GHSA-m5mm-p8h7-m29v: serialized function endings cannot close the containing HTML script', () => {
  const terserRequire = createRequire(require.resolve('terser-webpack-plugin'))
  const serialize = terserRequire('serialize-javascript')
  const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
  for (const suffix of ['', '\n', ' ', '>']) {
    const fixture = function () {}
    fixture.toString = () => 'function fixture() {}//</script' + suffix
    const other = function () {}
    other.toString = () => 'function other() {} > <img src=x onerror=fixture>'
    const html = new JSDOM('<script>' + serialize({ nested: { fixture }, other }, { space: 2 }) + '</script>')
    assert.equal(html.window.document.querySelectorAll('img').length, 0)
    html.window.close()
  }
  const fn = require('node:vm').runInNewContext('(' + serialize(function increment (n) { return n + 1 }) + ')')
  assert.equal(fn(213), 214)
})
