/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')

test('V240-09 normalizes provider usage and only calculates cost with explicit pricing', async () => {
  const routing = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
  assert.deepEqual(routing.extractAIUsage({ usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } }, 'openai'), {
    protocol: 'openai', inputTokens: 12, outputTokens: 8, totalTokens: 20, source: 'provider'
  })
  assert.deepEqual(routing.extractAIUsage({ usage: { input_tokens: 3, output_tokens: 5 } }, 'anthropic'), {
    protocol: 'anthropic', inputTokens: 3, outputTokens: 5, totalTokens: 8, source: 'provider'
  })
  assert.deepEqual(routing.extractAIUsage({ usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 6, totalTokenCount: 10 } }, 'google'), {
    protocol: 'google', inputTokens: 4, outputTokens: 6, totalTokens: 10, source: 'provider'
  })
  assert.equal(routing.estimateAIRequestCost({ inputTokens: 1000, outputTokens: 500 }, {}), null)
  assert.deepEqual(routing.estimateAIRequestCost({ inputTokens: 1000, outputTokens: 500 }, { inputUsdPerMillion: 1, outputUsdPerMillion: 2 }), { amountUsd: 0.002, currency: 'USD', source: 'provider-pricing' })
  assert.deepEqual(routing.extractAIRequestCost({ usage: { costUsd: 0.004 } }), { amountUsd: 0.004, currency: 'USD', source: 'provider' })
})

test('V240-09 exposes only safe read tools until function calling is verified', async () => {
  const { AI_WORKSPACE_TOOLS } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  const routing = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
  const { getAIToolPolicy } = await import('../../../libs/remix-code-reader/src/services/aiToolPolicies.js')
  const base = { enableWorkspaceActions: true, aiModelVendor: 'OpenAI', aiEndpointType: 'openai', gptv: 'gpt-5', baseUrl: 'https://api.openai.com/v1' }
  const safe = routing.getAIWorkspaceToolsForConfig(AI_WORKSPACE_TOOLS, base)
  assert.ok(safe.length > 0)
  assert.ok(safe.length < AI_WORKSPACE_TOOLS.length)
  assert.ok(safe.every(tool => getAIToolPolicy(tool.name).riskLevel === 'R0'))
  const context = JSON.stringify([base.aiModelVendor, base.aiEndpointType, base.gptv, base.baseUrl])
  const verified = routing.getAIWorkspaceToolsForConfig(AI_WORKSPACE_TOOLS, { ...base, modelCapabilities: { context, results: { tools: { status: 'supported' } } } })
  assert.equal(verified.length, AI_WORKSPACE_TOOLS.length)
  const rejected = routing.getAIWorkspaceToolsForConfig(AI_WORKSPACE_TOOLS, { ...base, modelCapabilities: { context, results: { tools: { status: 'unsupported' } } } })
  assert.deepEqual(rejected, [])
})

test('V240-09 auto routing is explicit, destination-bound and never silently falls back', async () => {
  const routing = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
  const config = { aiModelVendor: 'OpenAI-compatible', aiEndpointType: 'openai', gptv: 'local-model', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'synthetic', context: 'currentFile' }
  const route = routing.resolveAIRequestRoute(config, { mode: routing.AI_ROUTE_MODE.AUTO, scope: routing.AI_ROUTE_SCOPE.LOCAL_ONLY, feature: 'chat' })
  assert.equal(route.mode, 'auto')
  assert.equal(route.vendor, 'OpenAI-compatible')
  assert.equal(route.destination, 'http://127.0.0.1:11434/v1')
  assert.equal(route.dataScope, 'current-file')
  assert.throws(() => routing.resolveAIRequestRoute({ ...config, baseUrl: 'https://cloud.example/v1', apiKey: '' }, { mode: 'auto', scope: routing.AI_ROUTE_SCOPE.LOCAL_ONLY }), /no configured provider/)
})

test('V240-09 session budget records provider usage and stops the next request', async () => {
  const { AISessionBudget, AIBudgetExceededError } = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
  const budget = new AISessionBudget({ maxTokens: 100 })
  budget.check({ estimatedTokens: 60 })
  const first = budget.record({ status: 'succeeded', usage: { inputTokens: 30, outputTokens: 40, totalTokens: 70, source: 'provider' } })
  assert.equal(first.totalTokens, 70)
  assert.equal(first.usageReportedRequests, 1)
  assert.throws(() => budget.check({ estimatedTokens: 40 }), AIBudgetExceededError)
  const unknown = budget.record({ status: 'succeeded' })
  assert.equal(unknown.usageUnknownRequests, 1)
  assert.equal(unknown.totalTokens, 70)
})

test('local budget errors retain owned recovery guidance after sanitization without trusting provider text', async () => {
  const { AISessionBudget } = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
  const { aiResponseErrorId, aiResponseErrorMessage } = await import('../../../libs/remix-code-reader/src/services/aiResponseErrors.js')
  const { sanitizeAIError } = await import('../../../libs/remix-code-reader/src/services/aiProviderConfig.js')
  let error
  try { new AISessionBudget({ maxTokens: 1 }).check({ estimatedTokens: 2 }) } catch (failure) { error = failure }
  assert.equal(aiResponseErrorId(sanitizeAIError(error)), 'aiSessionBudget')
  assert.match(aiResponseErrorMessage('aiSessionBudget'), /Advanced settings/)
  assert.equal(aiResponseErrorId(sanitizeAIError(Object.assign(new Error(error.message), { code: error.code }))), undefined)
})


test('QA100-I15 known session cost stops subsequent requests without a new price estimate', async () => {
  const { AISessionBudget, AIBudgetExceededError } = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
  for (const cost of [0.01, 0.02]) {
    const budget = new AISessionBudget({ maxCostUsd: 0.01 })
    budget.check({ estimatedTokens: 8192 })
    budget.record({ status: 'succeeded', cost: { amountUsd: cost, currency: 'USD', source: 'provider' } })
    assert.throws(() => budget.check({ estimatedTokens: 8192 }), AIBudgetExceededError)
    assert.equal(budget.snapshot().costUsd, cost)
    budget.reset()
    assert.doesNotThrow(() => budget.check({ estimatedTokens: 8192 }))
  }
})

test('QA100-I15 unknown and below-cap costs are not invented or prematurely blocked', async () => {
  const { AISessionBudget } = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
  const budget = new AISessionBudget({ maxCostUsd: 0.01 })
  budget.record({ status: 'succeeded' })
  assert.equal(budget.snapshot().costUsd, null)
  assert.doesNotThrow(() => budget.check({ estimatedTokens: 8192 }))
  budget.record({ status: 'succeeded', cost: { amountUsd: 0.004 } })
  assert.doesNotThrow(() => budget.check({ estimatedTokens: 8192 }))
  assert.throws(() => budget.check({ estimatedTokens: 8192, estimatedCostUsd: 0.007 }), /cost budget/)
  assert.doesNotThrow(() => budget.check({ estimatedTokens: 8192, estimatedCostUsd: 0.001 }))
  const unlimited = new AISessionBudget({ maxCostUsd: null })
  unlimited.record({ status: 'succeeded', cost: { amountUsd: 123 } })
  assert.doesNotThrow(() => unlimited.check({ estimatedTokens: 8192 }))
})

test('QA100-I16 cumulative Anthropic deltas recompute derived totals without discarding larger provider totals', async () => {
  const { extractAIUsage, mergeAIUsage, AISessionBudget } = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
  const start = extractAIUsage({ message: { usage: { input_tokens: 1000, output_tokens: 0 } } }, 'anthropic')
  const delta = extractAIUsage({ usage: { output_tokens: 500 } }, 'anthropic')
  const merged = mergeAIUsage(start, delta)
  assert.deepEqual(merged, { protocol: 'anthropic', inputTokens: 1000, outputTokens: 500, totalTokens: 1500, source: 'provider' })
  const budget = new AISessionBudget({ maxTokens: 9500 })
  budget.record({ status: 'succeeded', usage: merged })
  assert.throws(() => budget.check({ estimatedTokens: 8192 }), /token budget/)

  const explicit = extractAIUsage({ usage: { input_tokens: 1000, output_tokens: 0, total_tokens: 2000 } }, 'anthropic')
  assert.equal(mergeAIUsage(explicit, delta).totalTokens, 2000)
  assert.equal(mergeAIUsage(merged, extractAIUsage({ usage: { output_tokens: 0 } }, 'anthropic')).totalTokens, 1500)
  assert.equal(mergeAIUsage(null, extractAIUsage({}, 'anthropic')), null)
  assert.deepEqual(mergeAIUsage(merged, extractAIUsage({}, 'anthropic')), merged)
  const partial = mergeAIUsage(null, extractAIUsage({ usage: { output_tokens: 500 } }, 'anthropic'))
  assert.equal(partial.inputTokens, null)
  assert.equal(partial.totalTokens, null)
})
