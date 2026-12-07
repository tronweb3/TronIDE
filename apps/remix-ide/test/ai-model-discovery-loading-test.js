'use strict'
// Actual facade and transport, with only the chunk loader and HTTP controlled.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { pathToFileURL } = require('node:url')
const ts = require('typescript')
const dir = path.resolve(__dirname, '../../../libs/remix-code-reader/src/services')
const filename = path.join(dir, 'aiModelDiscovery.js')
const actual = name => import(pathToFileURL(path.join(dir, name + '.js')).href)
const transport = actual('aiModelDiscoveryTransport')
const deps = Promise.all(['aiProviderConfig', 'aiModelCatalog', 'aiModelDiscoveryErrors'].map(async name => ['./' + name + '.js', await actual(name)])).then(Object.fromEntries)
const defer = () => { const state = {}; state.promise = new Promise((resolve, reject) => { state.resolve = resolve; state.reject = reject }); return state }
async function facade (loader) {
  const imports = await deps
  const mod = new Module(filename, module); mod.filename = filename
  mod.require = name => name === './aiModelDiscoveryTransport.js' ? loader() : imports[name]
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  mod._compile(code, filename)
  return mod.exports
}
function request (api, bank, options) {
  const config = { aiModelVendor: 'Anthropic', apiKey: 'synthetic-discovery-loading-key' }
  return bank ? api.fetchBankOfAIModels({ ...config, ...options }) : api.fetchAIProviderModels(config, options)
}
const reply = () => new Response(JSON.stringify({ data: [{ id: 'qa-current-model', supported_endpoint_types: ['anthropic'] }] }))
for (const bank of [false, true]) {
  test(`model discovery lazy load is explicit, and pre-aborted calls never load/fetch (bank=${bank})`, async () => {
    let loads = 0; let calls = 0
    const api = await facade(() => { loads++; return transport })
    assert.equal(loads, 0)
    const controller = new AbortController(); controller.abort()
    await assert.rejects(request(api, bank, { signal: controller.signal, fetchImpl: async () => { calls++; return reply() } }), { name: 'AbortError' })
    assert.equal(loads, 0); assert.equal(calls, 0)
  })
  for (const mode of ['timeout', 'cancel']) {
    test(`model discovery bounds ${mode} during chunk loading and refuses late HTTP (bank=${bank})`, async () => {
      const chunk = defer(); const started = defer(); let calls = 0; let loads = 0
      const api = await facade(() => { loads++; started.resolve(); return chunk.promise })
      const controller = new AbortController()
      const pending = request(api, bank, { timeoutMs: 20, signal: controller.signal, fetchImpl: async () => { calls++; return reply() } })
      // Observe rejection before yielding. A busy worker can run the 20ms
      // timeout before setImmediate, which also races the cancel assertion.
      const rejected = assert.rejects(pending, mode === 'cancel' ? { name: 'AbortError' } : /timed out/)
      await Promise.race([started.promise, pending])
      assert.equal(loads, 1); assert.equal(calls, 0)
      if (mode === 'cancel') controller.abort()
      await rejected
      chunk.resolve(await transport)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(calls, 0)
    })
  }
  test(`model discovery chunk failure is owned and explicit retry can recover (bank=${bank})`, async () => {
    let loads = 0; let calls = 0
    const api = await facade(() => ++loads === 1 ? Promise.reject(new Error('private chunk URL')) : transport)
    const options = { fetchImpl: async () => { calls++; return reply() } }
    await assert.rejects(request(api, bank, options), error => {
      assert.ok(api.modelDiscoveryDisplayMessage(error)); assert.equal(error.reason, 'connection')
      assert.ok(!error.message.includes('private chunk URL')); return true
    })
    assert.equal(calls, 0)
    const result = await request(api, bank, options)
    assert.equal((bank ? result : result.models)[0].value, 'qa-current-model')
    assert.equal(loads, 2); assert.equal(calls, 1)
  })
}

test('model discovery keeps the request destination/key captured before loading', async () => {
  const chunk = defer(); const api = await facade(() => chunk.promise)
  const config = { aiModelVendor: 'Anthropic', apiKey: 'synthetic-key-A', baseUrl: 'https://qa-a.invalid' }
  let sent
  const pending = api.fetchAIProviderModels(config, { fetchImpl: async (url, options) => { sent = { url, key: options.headers['x-api-key'] }; return reply() } })
  config.apiKey = 'synthetic-key-B'; config.baseUrl = 'https://qa-b.invalid'
  chunk.resolve(await transport); await pending
  assert.deepEqual(sent, { url: 'https://qa-a.invalid/v1/models?limit=100', key: 'synthetic-key-A' })
})
