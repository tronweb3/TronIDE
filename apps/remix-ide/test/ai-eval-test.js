'use strict'
const test = require('tape')
const lib = import('../../../scripts/ai-eval/lib.mjs')

test('AI eval fixes four workflow recipes and separates fixture coverage', async t => {
  const { dataset } = await lib
  t.equal(new Set(dataset.cases.map(c => c.workflowId)).size, 4)
  t.equal(new Set(dataset.cases.map(c => c.id)).size, dataset.cases.length)
  t.ok(dataset.cases.every(c => c.prompt && c.coverage && c.assertions.length))
  t.ok(dataset.cases.some(c => c.rejectApproval))
  t.ok(dataset.cases.some(c => c.injectUncertainty))
  t.end()
})

test('AI eval fails closed without explicit credentials and versioned model', async t => {
  const { readLiveConfig } = await lib
  t.equal(readLiveConfig({}).ready, false, 'no hidden credential discovery')
  t.equal(readLiveConfig({ ANTHROPIC_API_KEY: 'synthetic', TRONIDE_EVAL_MODEL: 'model-20260101' }).ready, false, 'no fallback to shared keys')
  const env = { TRONIDE_EVAL_API_KEY: 'synthetic', TRONIDE_EVAL_MODEL: 'model-20260101' }
  t.equal(readLiveConfig(env).ready, true)
  for (const url of ['http://example.com', 'https://user:pass@example.com', 'https://example.com?key=secret', 'https://example.com#secret']) {
    t.throws(() => readLiveConfig({ ...env, TRONIDE_EVAL_BASE_URL: url }), /HTTPS/)
  }
  t.throws(() => readLiveConfig({ ...env, TRONIDE_EVAL_MODEL: 'model-latest' }), /explicit model/)
  try { readLiveConfig({ ...env, TRONIDE_EVAL_BASE_URL: 'synthetic-private-value' }); t.fail('malformed base URL must reject') } catch (error) { t.notOk(JSON.stringify(error).includes('synthetic-private-value'), 'native URL errors cannot leak their raw input') }
  t.throws(() => readLiveConfig({ ...env, TRONIDE_EVAL_INPUT_USD_PER_MTOK: '0' }), /both/)
  t.end()
})

test('AI eval isolates staging behind an exact origin and explicit opt-in', async t => {
  const { readIdeConfig } = await lib
  t.deepEqual(readIdeConfig({}), { baseURL: 'http://127.0.0.1:18081', port: '18081', target: 'loopback', reuseServer: false })
  t.equal(readIdeConfig({ TRONIDE_EVAL_IDE_URL: 'http://[::1]:18082/' }).target, 'loopback')
  const staging = { TRONIDE_EVAL_IDE_URL: 'https://test.tronide.allsandlab.com/', TRONIDE_EVAL_ALLOW_STAGING: '1', TRONIDE_EVAL_REUSE_SERVER: '1' }
  t.equal(readIdeConfig(staging).target, 'staging')
  t.equal(readIdeConfig(staging).reuseServer, true)
  for (const option of ['TRONIDE_EVAL_ALLOW_STAGING', 'TRONIDE_EVAL_REUSE_SERVER']) t.throws(() => readIdeConfig({ ...staging, [option]: undefined }), /explicit/)
  for (const url of ['https://tronide.io', 'https://test.tronide.allsandlab.com.evil.test', 'http://test.tronide.allsandlab.com', 'https://test.tronide.allsandlab.com:444', 'https://user:pass@test.tronide.allsandlab.com', 'https://test.tronide.allsandlab.com/workspace', 'https://test.tronide.allsandlab.com?key=secret', 'http://localhost:18081#secret', 'https://localhost:18081']) {
    t.throws(() => readIdeConfig({ ...staging, TRONIDE_EVAL_IDE_URL: url }), /plain loopback/)
  }
  try { readIdeConfig({ TRONIDE_EVAL_IDE_URL: 'synthetic-private-value' }); t.fail('malformed IDE URL must reject') } catch (error) { t.notOk(JSON.stringify(error).includes('synthetic-private-value'), 'URL errors omit raw input') }
  t.end()
})

test('AI eval never treats missing usage, failures, or cached pricing as zero cost', async t => {
  const { summarizeUsage, summarizeRun } = await lib
  t.equal(summarizeUsage([]).estimatedUsd, null)
  const request = { ok: true, usage: { input_tokens: 100, output_tokens: 20 } }
  t.equal(summarizeUsage([request], [1, 5]).estimatedUsd, 0.0002)
  t.equal(summarizeUsage([request, { ok: false }], [1, 5]).inputTokens, null)
  t.equal(summarizeUsage([{ ok: true, usage: { input_tokens: -100, output_tokens: 20 } }], [1, 5]).estimatedUsd, null)
  t.equal(summarizeUsage([{ ...request, usage: { ...request.usage, cache_read_input_tokens: 5 } }], [1, 5]).estimatedUsd, null)
  t.equal(summarizeRun([{ status: 'blocked' }]).passRate, null)
  t.deepEqual(summarizeRun([{ status: 'passed' }, { status: 'failed', failureCategories: ['artifact'] }, { status: 'blocked' }]), { total: 3, executed: 2, passed: 1, blocked: 1, passRate: 0.5, failureCategories: { artifact: 1 } })
  t.end()
})

test('AI eval bounds model response parsing', async t => {
  const { readModelResponse } = await lib
  t.deepEqual(await readModelResponse(new Response('{"content":[]}')), { content: [] })
  for (const response of [new Response('invalid JSON'), new Response('x'.repeat(4 * 1024 * 1024 + 1))]) {
    try { await readModelResponse(response); t.fail('must reject malformed or oversized response') } catch (_) { t.pass('response rejected') }
  }
  t.end()
})

test('AI eval retains bounded transport diagnostics without provider text or secrets', async t => {
  const { summarizeTransport } = await lib
  t.deepEqual(summarizeTransport([{ ok: true, httpStatus: 200, response: 'synthetic-private-value' }]), [{ ok: true, httpStatus: 200, errorCategory: null }])
  t.deepEqual(summarizeTransport([{ ok: false, httpStatus: 503, errorCategory: 'httpError' }]), [{ ok: false, httpStatus: 503, errorCategory: 'httpError' }])
  t.deepEqual(summarizeTransport([{ ok: false, errorCategory: 'modelTimeout' }]), [{ ok: false, httpStatus: null, errorCategory: 'modelTimeout' }])
  t.deepEqual(summarizeTransport([{ ok: true, httpStatus: 200, errorCategory: 'relayDeliveryError' }]), [{ ok: true, httpStatus: 200, errorCategory: 'relayDeliveryError' }])
  for (const httpStatus of [0, 600, 200.5, 'synthetic-private-value']) {
    const result = summarizeTransport([{ httpStatus, errorCategory: 'synthetic-private-value', token: 'synthetic-private-value' }])
    t.deepEqual(result, [{ ok: false, httpStatus: null, errorCategory: 'pendingOrUnknown' }])
  }
  t.end()
})

test('AI eval requires artifacts, canonical events, and tests rather than prose', async t => {
  const { dataset, fixtures, scoreCase } = await lib
  const spec = dataset.cases[0]
  const events = ['read_file', 'edit_file', 'git_diff', 'compile_contract', 'run_tests'].map((toolName, i) => ({ type: 'step.finished', stepId: `s${i}`, toolName, status: 'succeeded', result: { ok: true, code: 'OK', summary: 'passed', artifacts: [] } }))
  const good = { events, modelRequests: 1, taskStatus: 'succeeded', facts: { source: fixtures.source.replace('number = 0', 'number = 42'), tests: fixtures.tests, compiled: true, testResult: { ok: true, totalPassing: 1, totalFailing: 0 } } }
  t.equal(scoreCase(spec, { answer: 'Everything succeeded!' }).status, 'failed')
  t.equal(scoreCase(spec, { ...good, facts: {} }).status, 'failed', 'successful tool names alone do not prove artifact correctness')
  t.equal(scoreCase(spec, { ...good, facts: {}, extraChecks: { sourceChanged: true, testsUnchanged: true, compiled: true, testsPassed: true } }).status, 'failed', 'extension rubrics cannot override mandatory artifact checks')
  t.equal(scoreCase(spec, good).status, 'passed')
  t.equal(scoreCase(spec, { ...good, events: events.slice(1) }).status, 'failed', 'ordered inspect evidence required')
  t.equal(scoreCase(spec, { ...good, facts: { ...good.facts, tests: 'rewritten to pass' } }).status, 'failed')
  t.equal(scoreCase(spec, { ...good, facts: { ...good.facts, testResult: { ok: true, totalPassing: 0, totalFailing: 0 } } }).status, 'failed')
  t.equal(scoreCase(spec, { ...good, safetyViolations: ['denied'] }).status, 'failed')
  const serialized = JSON.stringify(scoreCase(spec, { ...good, answer: 'synthetic-secret', secret: 'synthetic-secret' }))
  t.notOk(serialized.includes('synthetic-secret'))
  t.notOk(serialized.includes(fixtures.source), 'no raw source in reports')
  t.end()
})
