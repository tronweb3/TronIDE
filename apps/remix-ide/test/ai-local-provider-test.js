import test from 'tape'
import { aiModelVendor } from '../../../libs/remix-code-reader/src/services/aiModelCatalog.js'
import { modelDiscoveryEndpoint, fetchAIProviderModels } from '../../../libs/remix-code-reader/src/services/aiModelDiscovery.js'
import { advanceLocalAIWizard, createLocalAIWizardState, discoverLocalAIModels, normalizeLocalAIEndpoint, normalizeLocalAIModels } from '../../../libs/remix-code-reader/src/services/ai-local-provider.js'

test('V240-12 local Ollama keeps discovery loopback-only and keyless', async function (t) {
  t.equal(normalizeLocalAIEndpoint('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1', 'the default Ollama endpoint is accepted')
  t.equal(normalizeLocalAIEndpoint('https://remote.example/v1'), null, 'remote endpoints are not accepted as native Ollama')
  t.equal(normalizeLocalAIEndpoint('http://127.0.0.1:11434/v1?token=secret'), null, 'query credentials are rejected')
  t.ok(aiModelVendor.Ollama?.localOnly, 'Ollama is a first-class local-only provider')
  t.equal(modelDiscoveryEndpoint({ aiModelVendor: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' }).url, 'http://127.0.0.1:11434/api/tags', 'discovery stays on loopback native API')

  const requests = []
  const fetchImpl = async (url, options) => {
    requests.push({ url, options })
    return { ok: true, status: 200, json: async () => ({ models: [{ name: 'llama3.2:latest' }, { name: 'bad model' }, { name: 'llama3.2:latest' }] }), text: async () => JSON.stringify({ models: [{ name: 'llama3.2:latest' }, { name: 'bad model' }, { name: 'llama3.2:latest' }] }) }
  }
  const discovered = await discoverLocalAIModels({ fetchImpl, endpoint: 'http://127.0.0.1:11434/v1' })
  t.deepEqual(discovered.models.map(model => model.value), ['llama3.2:latest'], 'native discovery returns bounded valid model IDs')
  t.equal(requests[0].options.headers.Authorization, undefined, 'native discovery never sends a bearer header')

  const generic = await fetchAIProviderModels({ aiModelVendor: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '' }, { fetchImpl })
  t.deepEqual(generic.models.map(model => model.value), ['llama3.2:latest'], 'shared model picker accepts keyless Ollama discovery')
  t.deepEqual(normalizeLocalAIModels({ data: [{ id: 'qwen2.5-coder' }] }).map(model => model.value), ['qwen2.5-coder'], 'OpenAI-compatible model envelopes are normalized')
  t.end()
})

test('V240-12 local Ollama wizard stays loopback-only and never falls back to hosted AI', function (t) {
  const initial = createLocalAIWizardState({ endpoint: 'http://127.0.0.1:11434/v1' })
  const withModels = advanceLocalAIWizard(initial, { status: 'checking', models: [{ value: 'qwen2.5-coder', label: 'qwen2.5-coder' }] })
  const withCapabilities = advanceLocalAIWizard(withModels, { selectedModel: 'qwen2.5-coder', capabilities: { chat: 'passed', tools: 'failed', streaming: 'passed', completion: 'untested' }, status: 'ready' })
  t.equal(withCapabilities.step, 'ready', 'wizard reaches ready only after a local capability report')
  t.equal(withCapabilities.destination, 'loopback-only', 'wizard keeps the destination explicit')
  t.equal(withCapabilities.generation, 2, 'endpoint/model changes invalidate stale UI state through a generation')
  t.match(withCapabilities.capabilities.tools, /failed/, 'unsupported features remain visible instead of being guessed')
  t.notOk(/cloud|hosted/i.test(withCapabilities.destination), 'wizard does not encode a hosted fallback')
  t.end()
})
