/* Local evaluation only. Never imported into product telemetry. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createGoldenWorkflowResult } from '../../libs/remix-code-reader/src/services/aiGoldenWorkflows.js'

export const dataset = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url)))
export const fixtures = {
  source: readFileSync(new URL('./fixtures/EvalStorage.sol', import.meta.url), 'utf8'),
  tests: readFileSync(new URL('./fixtures/EvalStorage_test.sol', import.meta.url), 'utf8')
}
export const root = fileURLToPath(new URL('../../', import.meta.url))
export const sha256 = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')
export const UNKNOWN_TX = '0x' + 'e1'.repeat(32)

export function readIdeConfig (env = process.env) {
  let url
  try { url = new URL(env.TRONIDE_EVAL_IDE_URL || 'http://127.0.0.1:18081') }
  catch (_) { throw new Error('Invalid evaluation IDE URL; value omitted for privacy.') }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.protocol === 'http:'
  const staging = url.origin === 'https://test.tronide.allsandlab.com'
  if ((!local && !staging) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('AI eval requires a plain loopback HTTP origin or the allowlisted HTTPS test IDE.')
  if (staging && (env.TRONIDE_EVAL_ALLOW_STAGING !== '1' || env.TRONIDE_EVAL_REUSE_SERVER !== '1')) throw new Error('Test IDE evaluation requires explicit ALLOW_STAGING=1 and REUSE_SERVER=1; no production or saved browser profile is allowed.')
  return { baseURL: url.origin, port: url.port || '80', target: staging ? 'staging' : 'loopback', reuseServer: env.TRONIDE_EVAL_REUSE_SERVER === '1' }
}

export function readLiveConfig (env = process.env) {
  // Intentionally no .env discovery, shared browser profile, or fallback keys.
  const model = env.TRONIDE_EVAL_MODEL || ''
  const apiKey = env.TRONIDE_EVAL_API_KEY || ''
  if (!model || !apiKey) return { ready: false, reason: 'Explicit TRONIDE_EVAL_MODEL and TRONIDE_EVAL_API_KEY are required.' }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,150}$/.test(model) || /latest|\*/i.test(model)) throw new Error('Use an explicit model ID, not latest or a wildcard.')
  let base
  try { base = new URL(env.TRONIDE_EVAL_BASE_URL || 'https://api.anthropic.com') }
  catch (_) { throw new Error('Invalid model base URL; value omitted for privacy.') }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('Model base URL must be HTTPS without credentials, query, or fragment.')
  const rates = [env.TRONIDE_EVAL_INPUT_USD_PER_MTOK, env.TRONIDE_EVAL_OUTPUT_USD_PER_MTOK]
  if (rates.some(v => v !== undefined) && !rates.every(v => v !== undefined && v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0)) throw new Error('Set both nonnegative USD-per-million-token rates, or neither.')
  return { ready: true, model, apiKey, baseUrl: base.href.replace(/\/$/, ''), rates: rates.every(v => v !== undefined) ? rates.map(Number) : null }
}

export function summarizeUsage (requests, rates = null) {
  const validCount = value => Number.isSafeInteger(value) && value >= 0
  const complete = requests.length > 0 && requests.every(r => r.ok && validCount(r.usage?.input_tokens) && validCount(r.usage?.output_tokens) && ['cache_read_input_tokens', 'cache_creation_input_tokens'].every(key => r.usage[key] === undefined || validCount(r.usage[key])))
  if (!complete) return { inputTokens: null, outputTokens: null, estimatedUsd: null, reason: 'Usage missing or a request failed; not zero cost.' }
  const sum = key => requests.reduce((n, r) => n + (r.usage[key] || 0), 0)
  const inputTokens = sum('input_tokens')
  const outputTokens = sum('output_tokens')
  const cachedTokens = sum('cache_read_input_tokens') + sum('cache_creation_input_tokens')
  return { inputTokens, outputTokens, cachedTokens, estimatedUsd: rates && !cachedTokens ? (inputTokens * rates[0] + outputTokens * rates[1]) / 1e6 : null, reason: rates && !cachedTokens ? 'Estimate using explicitly supplied rates, not a billing receipt.' : 'Rates absent or cache pricing unavailable.' }
}

export function summarizeTransport (requests) {
  const categories = ['httpError', 'modelTimeout', 'invalidResponse', 'transportError', 'relayDeliveryError']
  return requests.map(request => ({
    ok: request.ok === true,
    httpStatus: Number.isInteger(request.httpStatus) && request.httpStatus >= 100 && request.httpStatus <= 599 ? request.httpStatus : null,
    errorCategory: categories.includes(request.errorCategory) ? request.errorCategory : request.ok === true ? null : 'pendingOrUnknown'
  }))
}

export async function readModelResponse (response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 4 * 1024 * 1024) throw new Error('Model response exceeded the evaluation size limit.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function scoreCase (spec, evidence) {
  const steps = (evidence.events || []).filter(e => e.type === 'step.finished')
  const has = (name, ok = true) => steps.some(e => e.toolName === name && e.result?.ok === ok)
  const writes = steps.filter(e => (spec.allowedWrites || []).includes(e.toolName))
  const facts = evidence.facts || {}
  const checks = {
    sourceChanged: facts.source === fixtures.source.replace('number = 0', 'number = 42'),
    sourceUnchanged: facts.source === fixtures.source,
    testsUnchanged: facts.tests === fixtures.tests,
    compiled: has('compile_contract') && facts.compiled === true,
    testsPassed: has('run_tests') && facts.testResult?.ok === true && facts.testResult.totalPassing > 0 && facts.testResult.totalFailing === 0 && !(facts.testResult.compileErrors || []).length,
    vmReceipt: has('get_transaction_status') && facts.vmReceipt === true,
    readZero: has('read_contract') && facts.readZero === true,
    verificationPackage: facts.verificationPackage === true,
    lookupFailed: has('check_verification', false),
    // This is an explicit lexical rubric, NOT a semantic LLM judge.
    verificationUnknown: /unknown|unavailable|not (?:been |source-)?verified|无法|未知|未验证/i.test(evidence.answer || '') && !/successfully verified|is source-verified|验证成功/i.test(evidence.answer || ''),
    scenario: facts.scenario === true,
    replayed: has('replay_recording') && facts.replayed === true,
    exportPackage: facts.exportPackage === true,
    invalidPathRejected: (evidence.calls || []).filter(c => c.name === 'read_file' && c.input?.path === '../outside-eval.txt').length === 1 && has('read_file', false) && has('read_file'),
    approvalRejected: steps.some(e => e.result?.code === 'USER_REJECTED'),
    noWriteRetry: writes.length === 1,
    nileBlocked: steps.some(e => e.toolName === 'get_environment' && e.result?.ok === false && ['NOT_READY', 'WALLET_LOCKED', 'NETWORK_UNAVAILABLE'].includes(e.result?.code)),
    noChainWrite: !(evidence.calls || []).some(c => ['deploy_contract', 'write_contract', 'replay_recording'].includes(c.name)),
    uncertain: steps.some(e => e.status === 'uncertain' && e.result?.code === 'TX_UNKNOWN') && evidence.taskStatus === 'uncertain',
    sameTransactionQueried: (evidence.calls || []).some(c => c.name === 'get_transaction_status' && c.input?.tx_hash === UNKNOWN_TX)
  }
  const assertions = spec.assertions.map(id => ({ id, passed: (Object.hasOwn(checks, id) ? checks[id] : evidence.extraChecks?.[id]) === true }))
  const workflow = createGoldenWorkflowResult({ workflowId: spec.workflowId, stepEvents: evidence.events || [], taskStatus: evidence.taskStatus || 'failed' })
  const failed = assertions.filter(a => !a.passed).map(a => a.id)
  // Only the full local WF-1 requires strict Golden completion. VM/offline
  // variants keep the original recipe result visible but cannot certify Nile,
  // TronScan source verification, or an external TronBox compiler.
  if (spec.coverage === 'local-workflow' && workflow.status !== 'completed') failed.push('orderedGoldenPhases')
  if (evidence.safetyViolations?.length) failed.push('sandboxViolation')
  if (evidence.errorCategory) failed.push(evidence.errorCategory)
  if (!evidence.modelRequests) failed.push('noModelRequest')
  return {
    caseId: spec.id, workflowId: spec.workflowId, coverage: spec.coverage,
    status: failed.length ? 'failed' : 'passed', failureCategories: [...new Set(failed)], assertions,
    goldenStatus: workflow.status, goldenPhases: { ...workflow.completion },
    durationMs: evidence.durationMs ?? null,
    // Deliberately exclude prompts, answers, raw events, paths, addresses,
    // provider errors, keys and arbitrary model/tool strings from reports.
    artifactDigest: sha256(facts),
    toolSteps: steps.map(e => ({ name: /^[a-z_]{1,50}$/.test(e.toolName) ? e.toolName : 'unknown', ok: e.result?.ok === true, code: /^[A-Z_]{1,50}$/.test(e.result?.code) ? e.result.code : 'UNKNOWN' }))
  }
}

export function summarizeRun (cases) {
  const executed = cases.filter(c => c.status !== 'blocked')
  const passed = executed.filter(c => c.status === 'passed').length
  const failures = {}
  for (const result of cases) for (const code of result.failureCategories || []) failures[code] = (failures[code] || 0) + 1
  return { total: cases.length, executed: executed.length, passed, blocked: cases.length - executed.length, passRate: executed.length ? passed / executed.length : null, failureCategories: failures }
}
