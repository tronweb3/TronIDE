'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const api = import('../../../libs/remix-code-reader/src/services/aiModelDiscovery.js')
const never = () => new Promise(() => {})
const bounded = promise => Promise.race([promise, new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Missing request deadline')), 1000)
  promise.finally(() => clearTimeout(timer)).catch(() => {})
})])

for (const phase of ['headers', 'body']) test(`Bank model loading bounds pending ${phase} and aborts the transport`, async () => {
  const { fetchBankOfAIModels } = await api
  let signal
  const request = fetchBankOfAIModels({ apiKey: 'synthetic-key', timeoutMs: 20, fetchImpl: async (url, options) => {
    signal = options.signal
    return phase === 'headers' ? never() : { ok: true, json: never }
  } })
  await assert.rejects(bounded(request), /Model-list refresh timed out/)
  assert.equal(signal.aborted, true)
})

test('Bank cancellation settles even when the injected transport ignores abort', async () => {
  const { fetchBankOfAIModels } = await api
  const controller = new AbortController()
  let transportSignal; let started
  const didStart = new Promise(resolve => { started = resolve })
  const pending = fetchBankOfAIModels({ apiKey: 'synthetic-key', signal: controller.signal, fetchImpl: async (url, options) => {
    transportSignal = options.signal
    started()
    return never()
  } })
  await didStart
  controller.abort()
  await assert.rejects(bounded(pending), { name: 'AbortError' })
  assert.equal(transportSignal.aborted, true)
  let calls = 0
  await assert.rejects(fetchBankOfAIModels({ apiKey: 'synthetic-key', signal: controller.signal, fetchImpl: async () => { calls++ } }), { name: 'AbortError' })
  assert.equal(calls, 0)
})

test('a successful Bank refresh remains successful after its deadline and can be repeated', async () => {
  const { fetchBankOfAIModels } = await api
  for (let i = 0; i < 2; i++) {
    let signal
    const models = await fetchBankOfAIModels({ apiKey: 'synthetic-key', timeoutMs: 20, fetchImpl: async (url, options) => {
      signal = options.signal
      return { ok: true, json: async () => ({ data: [{ id: 'qa-model', supported_endpoint_types: ['anthropic'] }] }) }
    } })
    assert.equal(models[0].value, 'qa-model')
    await new Promise(resolve => setTimeout(resolve, 35))
    assert.equal(signal.aborted, false, 'settled requests clean up their timer')
  }
})
