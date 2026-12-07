/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('tape')
const http = require('http')
const metrics = import('../../../libs/remix-code-reader/src/services/usageAnalytics.js')
const observerModule = import('../../../libs/remix-code-reader/src/services/aiUsageAnalytics.js')
const toolsModule = import('../../../libs/remix-code-reader/src/services/toolsApi.js')
const streamModule = import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')

function fakeWindow (host = 'tronide.io', initial = {}) {
  const values = new Map(Object.entries(initial))
  const cookies = new Map()
  const scripts = []
  const listeners = {}
  const win = {
    location: { protocol: 'https:', hostname: host, href: 'https://tronide.io/?api_key=SECRET#source=PRIVATE' },
    localStorage: { getItem: (key) => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    document: { createElement: () => ({}), head: { appendChild: (s) => scripts.push(s) }, title: 'PRIVATE FILE.sol', referrer: 'https://private.example/secret' },
    addEventListener: (name, cb) => { listeners[name] = cb }
  }
  Object.defineProperty(win.document, 'cookie', {
    get: () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
    set: (text) => { const [name, value] = text.split(';')[0].split('='); if (text.includes('Max-Age=0')) cookies.delete(name); else cookies.set(name, value) }
  })
  win.self = win.top = win
  return { win, values, cookies, scripts, listeners }
}
const events = (win, layer) => (win[layer] || []).map((item) => Array.from(item)).filter((item) => item[0] === 'event')

test('GA requires new consent, isolates legacy gtag, sanitizes page metadata and limits hosts', async (t) => {
  const m = await metrics
  const f = fakeWindow('tronide.io', { 'tronide.ai.metrics.enabled': 'true' })
  f.win.gtag = () => { throw new Error('legacy analytics must stay isolated') }
  const ga = m.createUsageAnalytics(f.win)
  ga.start()
  t.equal(f.scripts.length, 0, 'the old local-only preference is not upload consent')
  t.equal(ga.capture(), null, 'no consent, no eligible events')
  ga.setEnabled(true)
  t.equal(f.scripts.length, 1, 'script loads only after opt-in')
  t.equal(f.scripts[0].referrerPolicy, 'no-referrer', 'script fetch does not disclose current URL')
  const page = events(f.win, m.USAGE_DATA_LAYER)[0][2]
  t.equal(page.page_location, 'https://tronide.io/', 'URL query/hash are removed')
  t.equal(page.page_title, 'TronIDE', 'dynamic filename title is not sent')
  t.equal(page.page_referrer, '', 'referrer is not forwarded')
  for (const host of ['localhost', 'test.tronide.io', 'tronide.io.evil.example']) {
    const local = fakeWindow(host, { [m.USAGE_CONSENT_KEY]: 'granted' })
    m.createUsageAnalytics(local.win).start()
    t.equal(local.scripts.length, 0, `${host} never uploads`)
  }
  const framed = fakeWindow(); framed.win.top = {}
  const frameGA = m.createUsageAnalytics(framed.win); frameGA.setEnabled(true)
  t.equal(framed.scripts.length, 0, 'embedded copies do not upload')
  const deniedStorage = fakeWindow(); deniedStorage.win.localStorage.getItem = () => { throw new Error('denied') }
  const blocked = m.createUsageAnalytics(deniedStorage.win); blocked.start()
  t.equal(blocked.enabled(), false, 'unavailable storage fails closed')
  t.end()
})

test('test and production destinations are isolated, exact-host only and consent scoped', async (t) => {
  const m = await metrics; const { createAIUsageObserver } = await observerModule
  for (const [host, id, key, page, prefix, environment] of [
    ['tronide.io', m.GA_MEASUREMENT_ID, m.USAGE_CONSENT_KEY, 'https://tronide.io/', 'tronide_usage', 'production'],
    ['www.tronide.io', m.GA_MEASUREMENT_ID, m.USAGE_CONSENT_KEY, 'https://tronide.io/', 'tronide_usage', 'production'],
    ['test.tronide.allsandlab.com', m.TEST_GA_MEASUREMENT_ID, m.TEST_USAGE_CONSENT_KEY, 'https://test.tronide.allsandlab.com/', 'tronide_usage_test', 'test']
  ]) {
    const otherId = environment === 'test' ? m.GA_MEASUREMENT_ID : m.TEST_GA_MEASUREMENT_ID
    const otherKey = environment === 'test' ? m.USAGE_CONSENT_KEY : m.TEST_USAGE_CONSENT_KEY
    const f = fakeWindow(host, { [otherKey]: 'granted' })
    f.win.location.href = `https://${host}/private?measurement_id=${otherId}&key=SECRET#PRIVATE`
    const ga = m.createUsageAnalytics(f.win); ga.start()
    t.equal(ga.environment, environment, `${host}: exact environment`)
    t.equal(f.scripts.length, 0, `${host}: other environment consent does not opt in`)
    ga.setEnabled(true)
    t.equal(f.values.get(key), 'granted', `${host}: choice uses its own consent key`)
    t.equal(new URL(f.scripts[0].src).searchParams.get('id'), id, `${host}: loader destination ignores URL override`)
    const configuration = Array.from(f.win[m.USAGE_DATA_LAYER].find(x => x[0] === 'config'))
    t.equal(configuration[1], id, `${host}: config destination matches loader`)
    t.equal(configuration[2].cookie_prefix, prefix, `${host}: cookies isolated`)
    t.equal(configuration[2].cookie_domain, 'none', `${host}: cookies remain host-only`)
    const observer = createAIUsageObserver({ aiModelVendor: 'Bank of AI', gptv: 'gpt-5.4' }, 'chat', ga)
    observer({ status: 'succeeded', durationMs: 42 })
    const ev = events(f.win, m.USAGE_DATA_LAYER)
    t.deepEqual(ev.map(x => x[1]), ['page_view', 'ai_prompt', 'ai_request'], `${host}: visit and settled AI events`)
    t.ok(ev.every(x => x[2].send_to === id && x[2].page_location === page), `${host}: all events use only its sanitized destination`)
    t.notOk(JSON.stringify(ev).includes(otherId) || /SECRET|PRIVATE/.test(JSON.stringify(ev)), `${host}: no cross-routing or private URL`)
    f.cookies.set(prefix + '_ga', 'visitor'); f.cookies.set('workspace', 'preserved')
    ga.setEnabled(false)
    t.equal(f.win['ga-disable-' + id], true, `${host}: disables the selected property`)
    t.notOk(f.cookies.has(prefix + '_ga'), `${host}: own cookies removed`)
    t.equal(f.cookies.get('workspace'), 'preserved', `${host}: workspace untouched`)
    f.values.set(key, 'granted'); f.listeners.storage({ key })
    t.ok(ga.enabled(), `${host}: cross-tab consent uses the selected key`)
  }
  for (const host of ['test.tronide.allsandlab.com.evil.example', 'preview.tronide.allsandlab.com', 'constructor', '__proto__']) {
    const f = fakeWindow(host); const ga = m.createUsageAnalytics(f.win); ga.setEnabled(true)
    t.notOk(ga.supported() || f.scripts.length, `${host}: no production fallback`)
  }
  const insecure = fakeWindow('test.tronide.allsandlab.com'); insecure.win.location.protocol = 'http:'
  const insecureGA = m.createUsageAnalytics(insecure.win); insecureGA.setEnabled(true)
  t.equal(insecure.scripts.length, 0, 'HTTP test site fails closed')
  const framed = fakeWindow('test.tronide.allsandlab.com'); framed.win.top = {}
  m.createUsageAnalytics(framed.win).setEnabled(true)
  t.equal(framed.scripts.length, 0, 'test iframes fail closed')
  t.end()
})

test('one prompt, multiple completed requests; bounded fields and immutable provider/model', async (t) => {
  const m = await metrics; const { createAIUsageObserver } = await observerModule
  const f = fakeWindow(); const ga = m.createUsageAnalytics(f.win); ga.setEnabled(true)
  const config = { aiModelVendor: 'Bank of AI', gptv: 'claude-sonnet-4-6', baseUrl: '', apiKey: 'KEY', prompt: 'PRIVATE' }
  const report = createAIUsageObserver(config, 'workspace', ga)
  config.aiModelVendor = 'OpenAI'; config.gptv = 'changed'
  report({ status: 'succeeded', durationMs: 1250, source: 'SOURCE', error: { message: 'KEY' } })
  report({ status: 'failed', durationMs: 2500 })
  const ev = events(f.win, m.USAGE_DATA_LAYER)
  t.equal(ev.filter((e) => e[1] === 'ai_prompt').length, 1, 'one submission produces one prompt count')
  const requests = ev.filter((e) => e[1] === 'ai_request')
  t.equal(requests.length, 2, 'two settled rounds produce two requests')
  t.equal(requests[0][2].ai_provider, 'bankofai', 'late completion retains original provider')
  t.equal(requests[0][2].ai_model, 'claude-sonnet-4-6', 'late completion retains original model')
  t.equal(requests[1][2].ai_result, 'failed', 'result is recorded separately per request')
  t.equal(requests[1][2].ai_duration_ms, 2500, 'numeric duration retained')
  t.notOk(/KEY|SOURCE|PRIVATE/.test(JSON.stringify(ev)), 'no credentials/content/arbitrary event properties')
  const custom = createAIUsageObserver({ aiModelVendor: 'Bank of AI', gptv: 'sk-secret-private-model', baseUrl: 'https://private.example?token=SECRET' }, 'completion', ga)
  custom({ status: 'cancelled', durationMs: Infinity })
  const last = events(f.win, m.USAGE_DATA_LAYER).slice(-1)[0][2]
  t.equal(last.ai_provider, 'custom', 'a relay is not falsely counted as official Bank of AI')
  t.equal(last.ai_model, 'other', 'untrusted model names never upload')
  t.equal(last.ai_duration_ms, 0, 'non-finite duration is bounded')
  t.equal(events(f.win, m.USAGE_DATA_LAYER).filter((e) => e[1] === 'ai_prompt').length, 1, 'completion is not a question')
  t.end()
})

test('opt-out drops in-flight and queued events, deletes only analytics cookies, synchronizes tabs', async (t) => {
  const m = await metrics; const { createAIUsageObserver } = await observerModule
  const f = fakeWindow(); const ga = m.createUsageAnalytics(f.win)
  const config = { aiModelVendor: 'Bank of AI', gptv: 'gpt-5.4' }
  const before = createAIUsageObserver(config, 'chat', ga)
  ga.setEnabled(true); f.scripts[0].onload(); before({ status: 'succeeded', durationMs: 10 })
  t.equal(events(f.win, m.USAGE_DATA_LAYER).length, 1, 'opt-in does not upload prior activity')
  const pending = createAIUsageObserver(config, 'chat', ga)
  f.cookies.set('tronide_usage_ga', 'visitor'); f.cookies.set('workspace', 'keep')
  ga.setEnabled(false)
  t.equal(f.win['ga-disable-' + m.GA_MEASUREMENT_ID], true, 'loaded GA is immediately disabled')
  t.equal(events(f.win, m.USAGE_DATA_LAYER).length, 0, 'unsent queue emptied')
  t.notOk(f.cookies.has('tronide_usage_ga'), 'our analytics cookies removed')
  t.equal(f.cookies.get('workspace'), 'keep', 'workspace cookie untouched')
  ga.setEnabled(true); pending({ status: 'succeeded', durationMs: 10 })
  t.equal(events(f.win, m.USAGE_DATA_LAYER).length, 0, 're-opt-in never revives an older request')
  t.equal(f.scripts.length, 1, 're-opt-in does not install a duplicate script')
  const current = createAIUsageObserver(config, 'chat', ga)
  current({ status: 'succeeded', durationMs: 10 })
  t.equal(events(f.win, m.USAGE_DATA_LAYER).length, 2, 'new requests resume after re-opt-in')
  f.values.set(m.USAGE_CONSENT_KEY, 'denied'); f.listeners.storage({ key: m.USAGE_CONSENT_KEY })
  t.equal(ga.enabled(), false, 'other-tab opt-out is applied live')
  t.end()
})

test('script-load races stay bounded without limiting a long-lived loaded IDE', async (t) => {
  const m = await metrics; const { createAIUsageObserver } = await observerModule
  const f = fakeWindow(); const ga = m.createUsageAnalytics(f.win); ga.setEnabled(true)
  const config = { aiModelVendor: 'Bank of AI', gptv: 'gpt-5.4' }
  let report = createAIUsageObserver(config, 'workspace', ga)
  for (let i = 0; i < 300; i++) report({ status: 'succeeded', durationMs: 1 })
  t.ok(f.win[m.USAGE_DATA_LAYER].length <= 201, 'blocked script cannot accumulate an unbounded queue')
  ga.setEnabled(false); ga.setEnabled(true)
  t.equal(events(f.win, m.USAGE_DATA_LAYER).filter((e) => e[1] === 'page_view').length, 1, 'pre-load revocation does not lose the next consented page view')
  f.scripts[0].onload()
  report = createAIUsageObserver(config, 'workspace', ga)
  for (let i = 0; i < 300; i++) report({ status: 'succeeded', durationMs: 1 })
  t.equal(events(f.win, m.USAGE_DATA_LAYER).filter((e) => e[1] === 'ai_request').length, 300, 'loaded GA does not stop counting a long IDE session')
  t.end()
})

test('real tool-loop hooks emit two request completions and one question, including malformed failures', async (t) => {
  const { anthropicChatWithTools, openAICompatibleChatWithTools, geminiChatWithTools } = await toolsModule
  const { createAIUsageObserver } = await observerModule
  for (const kind of ['anthropic', 'openai', 'google']) {
    const sent = []; const analytics = { capture: () => 1, track: (name, data) => sent.push({ name, data }) }
    const report = createAIUsageObserver({ aiModelVendor: 'Bank of AI', gptv: 'claude-sonnet-4-6' }, 'workspace', analytics)
    let count = 0
    const params = { apiKey: 'fake', model: 'test', userContent: 'secret', onProviderRequest: report, executeTool: async () => 'ok' }
    if (kind === 'anthropic') await anthropicChatWithTools({ ...params, anthropicClient: { messages: { create: async () => ++count === 1 ? { content: [{ type: 'tool_use', id: '1', name: 'git_status', input: {} }], stop_reason: 'tool_use' } : { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } } } })
    if (kind === 'openai') await openAICompatibleChatWithTools({ ...params, openAIClient: { chat: { completions: { create: async () => ({ choices: [{ message: ++count === 1 ? { tool_calls: [{ id: '1', type: 'function', function: { name: 'git_status', arguments: '{}' } }] } : { content: 'done' } }] }) } } } })
    if (kind === 'google') await geminiChatWithTools({ ...params, googleClient: { models: { generateContent: async () => ({ candidates: [{ content: { parts: ++count === 1 ? [{ functionCall: { name: 'git_status', args: {} } }] : [{ text: 'done' }] } }] }) } } })
    t.equal(sent.filter((e) => e.name === 'ai_prompt').length, 1, `${kind}: one question`)
    t.equal(sent.filter((e) => e.name === 'ai_request').length, 2, `${kind}: every tool round counted`)
  }
  const failures = []
  await openAICompatibleChatWithTools({ apiKey: 'fake', model: 'test', userContent: 'secret', onProviderRequest: (e) => failures.push(e), openAIClient: { chat: { completions: { create: async () => ({ error: 'invalid' }) } } } }).catch(() => {})
  t.deepEqual(failures.map((e) => e.status), ['failed'], '200 error response is not falsely reported as success')
  t.end()
})

test('plain streaming/nonstreaming, cancellation, HTTP errors, preflight and completion use real SDK lifecycle', async (t) => {
  const { default: useStream } = await streamModule
  const { complete } = await toolsModule
  let responseKind = 'json'
  let firstChunk
  let release
  const server = http.createServer(async (req, res) => {
    for await (const _ of req) { /* consume request body without logging it */ }
    if (responseKind === 'malformed') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); return }
    if (responseKind === 'error') { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'invalid key' } })); return }
    if (responseKind === 'stream' || responseKind === 'cancel') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n')
      firstChunk?.()
      await new Promise((resolve) => { release = resolve })
      // The SDK consumes [DONE] internally; the provider's final choice also
      // carries the public completion marker before optional usage-only data.
      res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: 'hello' } }] }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
    const reported = []; const chunks = []
    const { fetchStreamData } = useStream({ setStreamData: (s) => chunks.push(s) })
    const params = { apiKey: 'fake', model: 'gpt-5.4', aiModelVendor: 'Bank of AI', endpointType: 'openai', baseUrl, messages: [], onProviderRequest: (e) => reported.push(e) }
    await fetchStreamData({ ...params, stream: false })
    t.deepEqual(reported.map((e) => e.status), ['succeeded'], 'non-streaming success counted once')
    reported.length = 0; responseKind = 'stream'
    const header = new Promise((resolve) => { firstChunk = resolve })
    const pending = fetchStreamData({ ...params, stream: true })
    await header
    t.equal(reported.length, 0, 'stream headers/first chunk are not completion')
    release(); await pending
    t.deepEqual(reported.map((e) => e.status), ['succeeded'], 'stream reports exactly once at the end')
    reported.length = 0; responseKind = 'cancel'
    const controller = new AbortController()
    const body = new Promise((resolve) => { firstChunk = resolve })
    const aborted = fetchStreamData({ ...params, stream: true, signal: controller.signal })
    await body; controller.abort(); release(); await aborted
    t.deepEqual(reported.map((e) => e.status), ['cancelled'], 'mid-stream abort counted exactly once')
    reported.length = 0; responseKind = 'error'
    await fetchStreamData({ ...params, stream: false })
    t.deepEqual(reported.map((e) => e.status), ['failed'], '401 counts as one failed request')
    reported.length = 0
    await fetchStreamData({ ...params, baseUrl: 'http://unsafe.example' })
    t.equal(reported.length, 0, 'invalid endpoint does not count as a request')
    responseKind = 'json'
    await complete({ ...params, prefix: 'private source' })
    t.deepEqual(reported.map((e) => e.status), ['succeeded'], 'completion uses its actual SDK response hook')
    reported.length = 0; responseKind = 'malformed'
    await complete({ ...params, prefix: 'private source' }).catch(() => {})
    t.deepEqual(reported.map((e) => e.status), ['failed'], 'malformed completion is not counted as success')
    reported.length = 0
    await fetchStreamData({ ...params, stream: false })
    t.deepEqual(reported.map((e) => e.status), ['failed'], 'malformed plain chat is not counted as success')
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)) }
  t.end()
})
