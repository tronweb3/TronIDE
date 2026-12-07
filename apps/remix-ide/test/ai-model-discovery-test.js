/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
var test = require('tape')
var apiPromise = import('../../../libs/remix-code-reader/src/services/aiModelDiscovery.js')
var sentinel = 'qa-synthetic-model-list-key'
var config = vendor => ({ aiModelVendor: vendor, apiKey: sentinel })
var json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
var one = { data: [{ id: 'qa-future-model', display_name: 'Untrusted metadata ignored', price: 'not retained', capabilities: { supported: true } }] }

test('metadata URL validation is shared without changing legacy inference transport policy', async t => {
  const provider = await import('../../../libs/remix-code-reader/src/services/aiProviderConfig.js')
  const capabilities = await import('../../../libs/remix-code-reader/src/services/aiModelCapabilities.js')
  const discovery = await apiPromise
  for (const baseUrl of ['https://relay.example/v1?tenant=qa', 'https://relay.example/v1#qa', 'https://user:synthetic@relay.example/v1']) {
    t.equal(provider.isSafeAIBaseUrl(baseUrl), true, 'legacy HTTPS transport policy stays compatible')
    t.equal(provider.isAIModelMetadataBaseUrl(baseUrl), false, 'UI can explain the unsupported structure')
    t.equal(discovery.modelDiscoveryEndpoint({ aiModelVendor: 'OpenAI', baseUrl }), null, 'discovery uses the same validation')
    t.equal(capabilities.capabilityContext({ aiModelVendor: 'OpenAI', model: 'qa-model', baseUrl }), null, 'capability checks use the same validation')
  }
  for (const baseUrl of ['', 'https://relay.example/tenant/v1', 'http://localhost:8787/v1']) t.equal(provider.isAIModelMetadataBaseUrl(baseUrl), true, 'official defaults and supported prefixes remain usable')
  t.end()
})
var vendors = [
  ['Anthropic', 'https://api.anthropic.com/v1/models?limit=100', one, 'x-api-key'],
  ['OpenAI', 'https://api.openai.com/v1/models', one, 'Authorization'],
  ['Google', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', { models: [{ name: 'models/qa-future-model', supportedGenerationMethods: ['generateContent'] }] }, 'x-goog-api-key'],
  ['DeepSeek', 'https://api.deepseek.com/models', one, 'Authorization'],
  ['Qwen', 'https://dashscope-intl.aliyuncs.com/api/v1/models?capabilities=TG&supports=inference&page_size=100&page_no=1', { output: { total: 1, page_size: 100, page_no: 1, models: [{ model: 'qa-future-model', capabilities: ['TG'] }] } }, 'Authorization'],
  ['xAI', 'https://api.x.ai/v1/language-models', { models: [{ id: 'qa-future-model' }] }, 'Authorization'],
  ['OpenAI-compatible', 'https://custom.example/proxy/v1/models', one, 'Authorization']
]
for (const [vendor, url, body, auth] of vendors) test('model discovery uses ' + vendor + ' protocol, destination and auth', async t => {
  const api = await apiPromise
  const c = { ...config(vendor), ...(vendor === 'OpenAI-compatible' ? { baseUrl: 'https://custom.example/proxy/v1/' } : {}) }
  let requests = 0
  const result = await api.fetchAIProviderModels(c, { fetchImpl: async (actualUrl, options) => {
    requests++
    t.equal(actualUrl, url, 'documented endpoint (including provider-specific paths)')
    t.equal(options.method, 'GET', 'no inference request')
    t.equal(options.body, undefined, 'no prompt or workspace payload')
    t.equal(options.headers[auth], auth === 'Authorization' ? 'Bearer ' + sentinel : sentinel, 'only the current endpoint receives its key')
    t.equal(options.redirect, 'error', 'redirects cannot forward credentials')
    t.equal(options.credentials, 'omit', 'browser cookies are not attached')
    t.equal(options.cache, 'no-store', 'key-scoped metadata is not cached')
    if (vendor === 'Anthropic') t.equal(options.headers['anthropic-version'], '2023-06-01', 'native Anthropic API version')
    t.notOk(actualUrl.includes(sentinel), 'key never enters URL')
    return json(body)
  } })
  t.equal(requests, 1, 'one explicit list request; no automatic probe')
  t.deepEqual(result, { models: [{ value: 'qa-future-model', label: 'qa-future-model' }], truncated: false }, 'only bounded identifiers reach the UI, not claimed capabilities')
  t.notOk(JSON.stringify(result).includes(sentinel), 'no key in result')
  t.end()
})

test('custom gateways keep their full path and never send keys to official hosts', async t => {
  const api = await apiPromise
  for (const [vendor] of vendors) {
    const endpoint = api.modelDiscoveryEndpoint({ aiModelVendor: vendor, baseUrl: 'https://relay.example/a/proxy/' })
    t.equal(new URL(endpoint.url).origin, 'https://relay.example', vendor + ' never changes origin')
    t.equal(new URL(endpoint.url).pathname, '/a/proxy/' + (vendor === 'Anthropic' ? 'v1/models' : vendor === 'Google' ? 'v1beta/models' : 'models'), vendor + ' keeps custom prefix')
  }
  t.equal(api.modelDiscoveryEndpoint({ aiModelVendor: 'Qwen', baseUrl: 'https://workspace-123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' }).schema, 'dashscope', 'documented Qwen workspace domains use same-origin native discovery')
  t.equal(api.modelDiscoveryEndpoint({ aiModelVendor: 'Qwen', baseUrl: 'https://dashscope-intl.aliyuncs.com.evil.example/compatible-mode/v1' }).schema, 'openai', 'lookalike is only a custom gateway, not an official API')
  t.equal(api.modelDiscoveryEndpoint({ aiModelVendor: 'OpenAI', baseUrl: '   ' }).url, 'https://api.openai.com/v1/models', 'blank URL matches inference default')
  t.equal(api.modelDiscoveryEndpoint({ aiModelVendor: 'Bank of AI' }), null, 'Bank keeps its existing separate loader')
  t.notEqual(api.modelDiscoveryContext({ aiModelVendor: 'OpenAI', baseUrl: 'https://relay.example/a' }), api.modelDiscoveryContext({ aiModelVendor: 'OpenAI', baseUrl: 'https://relay.example/b' }), 'same-origin path changes invalidate context')
  t.end()
})

test('unsafe URL, missing key and unknown vendor fail before a network call', async t => {
  const api = await apiPromise
  const cases = [
    { ...config('OpenAI'), baseUrl: 'http://remote.example/v1' },
    { ...config('OpenAI'), baseUrl: 'https://user:pass@relay.example/v1' },
    { ...config('OpenAI'), baseUrl: 'https://relay.example/v1?key=synthetic' },
    { ...config('OpenAI'), baseUrl: 'https://relay.example/v1#fragment' },
    { ...config('OpenAI'), apiKey: '' }, config('Unknown'), config('OpenAI-compatible'), config('Bank of AI')
  ]
  let calls = 0
  for (const c of cases) {
    try { await api.fetchAIProviderModels(c, { fetchImpl: async () => { calls++; return json(one) } }); t.fail('invalid configuration accepted') }
    catch (e) { t.equal(e.reason, 'configuration', 'invalid configuration is explicit') }
  }
  t.equal(calls, 0, 'no request on invalid input')
  t.ok(api.modelDiscoveryEndpoint({ aiModelVendor: 'OpenAI-compatible', baseUrl: 'http://127.0.0.1:12345/v1' }), 'loopback remains supported')
  t.end()
})

test('native pagination stays bounded on the same endpoint with safely encoded cursors', async t => {
  const api = await apiPromise
  for (const vendor of ['Anthropic', 'Google', 'Qwen']) {
    const urls = []
    const result = await api.fetchAIProviderModels(config(vendor), { fetchImpl: async url => {
      urls.push(url)
      const second = urls.length === 2; const id = second ? 'qa-second' : 'qa-first'
      if (vendor === 'Anthropic') return json({ data: [{ id }], has_more: !second, last_id: 'id/with?query=1' })
      if (vendor === 'Google') return json({ models: [{ name: 'models/' + id, supportedGenerationMethods: ['generateContent'] }], ...(!second ? { nextPageToken: 'opaque/+?token=1' } : {}) })
      return json({ output: { total: 2, page_size: 1, page_no: urls.length, models: [{ model: id, capabilities: ['TG'] }] } })
    } })
    t.deepEqual(result.models.map(m => m.value), ['qa-first', 'qa-second'], vendor + ' includes later-page new models')
    t.equal(urls.length, 2, 'exactly two pages')
    t.equal(new URL(urls[0]).pathname, new URL(urls[1]).pathname, 'pagination never follows supplied URL paths')
    const param = vendor === 'Anthropic' ? 'after_id' : vendor === 'Google' ? 'pageToken' : 'page_no'
    t.equal(new URL(urls[1]).searchParams.get(param), vendor === 'Anthropic' ? 'id/with?query=1' : vendor === 'Google' ? 'opaque/+?token=1' : '2', 'cursor is encoded as data')
  }
  t.end()
})

test('untrusted identifiers, duplicate rows and non-text-only metadata are not trusted', async t => {
  const api = await apiPromise
  const result = await api.fetchAIProviderModels(config('OpenAI'), { fetchImpl: async () => json({ data: [
    { id: 'qa-new', name: '<img src=x onerror=alert(1)>', capabilities: { tools: true } }, { id: 'qa-new' },
    { id: 'bad space' }, { id: 'sk-this-is-a-synthetic-secret' }, { id: sentinel }, { id: 'x'.repeat(121) },
    { id: 'constructor' }, { id: '<script>' }, null, { id: 123 }
  ] }) })
  t.deepEqual(result.models, [{ value: 'qa-new', label: 'qa-new' }, { value: 'constructor', label: 'constructor' }], 'IDs validated/deduplicated; metadata ignored; prototype names remain safe IDs')
  const google = await api.fetchAIProviderModels(config('Google'), { fetchImpl: async () => json({ models: [
    { name: 'models/qa-text', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/qa-embed', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/qa-malformed', supportedGenerationMethods: 'not-generateContent' }
  ] }) })
  t.deepEqual(google.models.map(m => m.value), ['qa-text'], 'Google requires the generation method used by the app')
  t.end()
})

test('HTTP, malformed and connection failures remain bounded without retry or raw-error exposure', async t => {
  const api = await apiPromise
  for (const [status, reason] of [[401, 'authorization'], [403, 'authorization'], [404, 'unavailable'], [405, 'unavailable'], [429, 'http'], [503, 'http']]) {
    let requests = 0
    try { await api.fetchAIProviderModels(config('OpenAI'), { fetchImpl: async () => { requests++; return new Response('secret upstream body ' + sentinel, { status }) } }); t.fail('HTTP failure accepted') }
    catch (e) { t.equal(e.reason, reason, 'explicit safe failure for ' + status); t.notOk(JSON.stringify(e).includes(sentinel) || e.message.includes(sentinel), 'no upstream body exposed') }
    t.equal(requests, 1, 'failure does not retry or probe alternative hosts')
  }
  for (const [body, reason] of [['<html>login</html>', 'invalid'], [JSON.stringify({ data: [] }), 'empty'], ['{}', 'invalid'], [' '.repeat(1024 * 1024 + 1), 'invalid']]) {
    try { await api.fetchAIProviderModels(config('OpenAI'), { fetchImpl: async () => new Response(body) }); t.fail('invalid body accepted') }
    catch (e) { t.equal(e.reason, reason, 'invalid/empty/oversized list is not a successful refresh') }
  }
  try { await api.fetchAIProviderModels(config('OpenAI'), { fetchImpl: async () => { throw Object.assign(new Error(sentinel), { name: 'ModelDiscoveryError', displayMessage: { message: sentinel } }) } }); t.fail('connection failure accepted') }
  catch (e) { t.equal(e.reason, 'connection', 'untrusted error cannot impersonate internal errors'); t.notOk(JSON.stringify(e).includes(sentinel), 'error fields are not reflected') }
  t.end()
})

test('pagination errors do not return a misleading successful partial refresh', async t => {
  const api = await apiPromise
  for (const body of [{ data: one.data, has_more: true }, { data: one.data, has_more: 'false' }, { data: one.data, has_more: true, last_id: sentinel }]) {
    try { await api.fetchAIProviderModels(config('Anthropic'), { fetchImpl: async () => json(body) }); t.fail('invalid cursor accepted') }
    catch (e) { t.equal(e.reason, 'invalid', 'missing/invalid/credential-bearing cursor is rejected') }
  }
  let calls = 0
  try { await api.fetchAIProviderModels(config('Anthropic'), { fetchImpl: async () => { calls++; return json({ data: one.data, has_more: true, last_id: 'repeated' }) } }); t.fail('cursor cycle accepted') }
  catch (e) { t.equal(e.reason, 'invalid', 'repeating cursor rejected') }
  t.equal(calls, 2, 'cursor cycle is bounded')
  calls = 0
  try { await api.fetchAIProviderModels(config('Google'), { fetchImpl: async () => ++calls === 1 ? json({ models: [{ name: 'models/first', supportedGenerationMethods: ['generateContent'] }], nextPageToken: 'page-two' }) : new Response('outage', { status: 503 }) }); t.fail('second-page failure accepted') }
  catch (e) { t.equal(e.reason, 'http', 'partial pages discarded on failure') }
  t.end()
})

test('large model catalogs are explicitly marked partial, never silently complete', async t => {
  const api = await apiPromise
  const result = await api.fetchAIProviderModels(config('OpenAI'), { fetchImpl: async () => json({ data: Array.from({ length: 501 }, (_, i) => ({ id: 'model-' + i })) }) })
  t.equal(result.models.length, 500, 'bounded number of UI entries')
  t.equal(result.truncated, true, 'model limit is visible')
  let calls = 0
  const paged = await api.fetchAIProviderModels(config('Anthropic'), { fetchImpl: async () => { calls++; return json({ data: [{ id: 'model-' + calls }], has_more: true, last_id: 'cursor-' + calls }) } })
  t.equal(calls, 10, 'at most ten pages')
  t.equal(paged.truncated, true, 'page limit is visible')
  t.end()
})

test('timeout, cancellation and late responses cannot send additional pages', async t => {
  const api = await apiPromise
  for (const mode of ['timeout', 'cancel', 'pre-aborted']) {
    const controller = new AbortController(); let calls = 0; let release; let started
    const didStart = new Promise(resolve => { started = resolve })
    if (mode === 'pre-aborted') controller.abort()
    const promise = api.fetchAIProviderModels(config('Anthropic'), { signal: controller.signal, timeoutMs: mode === 'timeout' ? 5 : 1000, fetchImpl: () => { calls++; started(); return new Promise(resolve => { release = resolve }) } })
    if (mode === 'cancel') { await didStart; controller.abort() }
    try { await promise; t.fail('aborted refresh resolved') }
    catch (e) { t.equal(mode === 'timeout' ? e.reason : e.name, mode === 'timeout' ? 'timeout' : 'AbortError', 'bounded ' + mode) }
    release?.(json({ data: one.data, has_more: true, last_id: 'next-page' }))
    await new Promise(resolve => setTimeout(resolve, 0))
    t.equal(calls, mode === 'pre-aborted' ? 0 : 1, 'no next page even if fetch ignored the abort')
  }
  let bodyCancelled = false
  const stream = new ReadableStream({ start () {}, cancel () { bodyCancelled = true } })
  try { await api.fetchAIProviderModels(config('OpenAI'), { timeoutMs: 5, fetchImpl: async () => new Response(stream) }); t.fail('hanging body accepted') }
  catch (e) { t.equal(e.reason, 'timeout', 'deadline includes reading the body') }
  t.ok(bodyCancelled, 'stream reader is cancelled on deadline')
  t.end()
})

test('refreshed options preserve curated names and current selections without mutating presets', async t => {
  const api = await apiPromise
  const presets = [{ value: 'existing', label: 'Existing name' }, { value: 'fallback', label: 'Fallback' }]
  const before = JSON.stringify(presets)
  const groups = api.modelListGroups(presets, [{ value: 'existing', label: 'Untrusted rename' }, { value: 'new-id', label: 'new-id' }], 'previous-live-id')
  t.deepEqual(groups.live.map(m => m.label), ['Existing name', 'new-id'], 'known display label stays stable; new ID is selectable')
  t.deepEqual(groups.presets.map(m => m.value), ['fallback', 'previous-live-id'], 'missing current ID is retained, not silently switched')
  t.equal(JSON.stringify(presets), before, 'bundled catalog stays unchanged')
  t.deepEqual(api.modelListGroups(presets, null).presets, presets, 'failure/reset falls back to presets')
  t.end()
})
