/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
var test = require('tape')
var catalogPromise = import('../../../libs/remix-code-reader/src/services/aiModelCatalog.js')
test('model presets share a display/analytics catalog and accept bounded custom IDs', async function (t) {
  var catalog = await catalogPromise
  var models = catalog.aiModelVendor.Anthropic.models
  t.equal(catalog.aiModelVendor.Anthropic.defaultValue, 'claude-opus-5', 'selecting Anthropic defaults to Opus 5')
  t.equal(models.filter(model => model.value === 'claude-opus-5').length, 1, 'Opus 5 has one preset, not a duplicate custom entry')
  t.equal(catalog.modelProtocol('Anthropic'), 'anthropic', 'Opus 5 keeps the native Anthropic request route')
  for (var id of ['claude-opus-5', 'claude-opus-4-8', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001']) {
    t.ok(models.some(model => model.value === id), id + ' remains selectable')
    t.ok(catalog.aiModelName[id], id + ' has a display label')
    t.ok(catalog.PRESET_MODEL_IDS.includes(id), id + ' is in the bounded analytics catalog')
  }
  t.notOk(catalog.PRESET_MODEL_IDS.includes('claude-sonnet-4-5'), 'retired preset stays excluded')
  t.equal(catalog.formatAIModelName('org/new-model:revision'), 'org/new-model:revision', 'custom model IDs are visible')
  t.equal(catalog.formatAIModelName('constructor'), 'constructor', 'object prototype names render as plain model IDs')
  t.notOk(catalog.PRESET_MODEL_IDS.includes('org/new-model:revision'), 'custom IDs never expand analytics whitelist')
  for (var id of ['claude-new-1', 'org/model:tag', 'models/gemini-test', 'x'.repeat(120)]) t.ok(catalog.isValidAIModelId(id), 'valid ID accepted')
  for (var id of ['', 'with space', 'line\nbreak', 'x'.repeat(121), 'sk-not-a-model', 'glpat-not-a-model', catalog.CUSTOM_MODEL_OPTION, '<script>']) t.notOk(catalog.isValidAIModelId(id), 'invalid ID refused')
  t.equal(catalog.modelProtocol('Bank of AI', 'anthropic'), 'anthropic', 'Bank protocol is explicit')
  t.equal(catalog.modelProtocol('Bank of AI', 'openai'), 'openai', 'Bank supports the alternate protocol')
  t.equal(catalog.modelProtocol('Google'), 'google', 'Google uses native protocol')
  t.equal(catalog.modelProtocol('unknown'), null, 'unknown provider has no default credential destination')
  t.end()
})

test('Claude 5.5 presets are selectable without changing the default or claiming capabilities', async function (t) {
  var catalog = await catalogPromise
  var provider = catalog.aiModelVendor.Anthropic
  t.equal(provider.defaultValue, 'claude-opus-5', 'the existing default remains unchanged')
  for (var [id, label] of [['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5']]) {
    t.deepEqual(provider.models.filter(model => model.value === id), [{ value: id, label }], 'one suggestion-only preset for ' + id)
    t.equal(catalog.formatAIModelName(id), label, id + ' shares the chat display name')
    t.ok(catalog.PRESET_MODEL_IDS.includes(id), id + ' belongs to the bounded analytics catalog')
  }
  t.ok(provider.models.some(model => model.value === 'claude-sonnet-5'), 'existing Sonnet selections remain available')
  t.end()
})

test('GPT-5.6 presets use explicit tier IDs without replacing legacy selections', async function (t) {
  var catalog = await catalogPromise
  var provider = catalog.aiModelVendor.OpenAI
  t.equal(provider.defaultValue, 'gpt-5.6-sol', 'OpenAI defaults to the explicit Sol tier')
  for (var [id, label] of [['gpt-5.6-sol', 'GPT-5.6 Sol'], ['gpt-5.6-terra', 'GPT-5.6 Terra'], ['gpt-5.6-luna', 'GPT-5.6 Luna']]) {
    t.deepEqual(provider.models.filter(model => model.value === id), [{ value: id, label }], 'one selectable preset for ' + id)
    t.equal(catalog.formatAIModelName(id), label, id + ' has the same chat display name')
    t.ok(catalog.PRESET_MODEL_IDS.includes(id), id + ' belongs to the bounded analytics catalog')
  }
  t.notOk(provider.models.some(model => model.value === 'gpt-5.6'), 'the family alias is not a duplicate preset')
  t.ok(provider.models.some(model => model.value === 'gpt-5.5'), 'the previous default remains selectable')
  t.notOk(provider.models.some(model => model.value === 'gpt-6-astra'), 'Astra is not exposed before its Responses tool route is implemented')
  t.end()
})
