/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const root = path.resolve(__dirname, '../../..')
function load (relative, stubs = {}) {
  const file = path.join(root, relative)
  const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file))
  const normal = m.require.bind(m); m.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, file)
  return m.exports
}

test('QA250 #73 remote HTTPS IPv6 gateways remain distinct from local Ollama and HTTP policy', async () => {
  const config = await import('../../../libs/remix-code-reader/src/services/aiProviderConfig.js')
  const discovery = await import('../../../libs/remix-code-reader/src/services/aiModelDiscovery.js')
  for (const host of ['[2001:db8::1]', '[2001:0db8:0000:0000:0000:0000:0000:0002]', '[::1]', 'gateway.invalid', '127.0.0.1']) {
    const url = `https://${host}:8443/v1`
    for (const vendor of ['Anthropic', 'OpenAI', 'Bank of AI']) assert.equal(config.isSafeAIBaseUrl(url, vendor), true, vendor + ' ' + host)
    assert.equal(config.isAIModelMetadataBaseUrl(url), true)
    assert.ok(discovery.modelDiscoveryEndpoint({ aiModelVendor: 'OpenAI', baseUrl: url }))
  }
  for (const url of ['http://[2001:db8::1]/v1', 'http://[::1]/v1', 'http://gateway.invalid/v1', 'https://[bad::ipv6]/v1', 'ftp://[::1]/v1']) assert.equal(config.isSafeAIBaseUrl(url, 'OpenAI'), false, url)
  for (const url of ['https://[2001:db8::1]/v1', 'https://[::1]/v1', 'http://[::1]/v1']) assert.equal(config.isSafeAIBaseUrl(url, 'Ollama'), false, url)
  for (const host of ['localhost', '127.0.0.1']) assert.equal(config.isSafeAIBaseUrl(`http://${host}:11434/v1`, 'Ollama'), true)
  for (const suffix of ['?key=synthetic', '#fragment']) assert.equal(config.isAIModelMetadataBaseUrl('https://[2001:db8::1]/v1' + suffix), false)
  assert.equal(config.isAIModelMetadataBaseUrl('https://synthetic@[2001:db8::1]/v1'), false)
})

test('QA250 #73 MCP HTTPS IPv6 reaches the same read-only protocol without weakening URL structure', async () => {
  const { MCPConnectionManager, isSafeMCPUrl } = await import('../../../libs/remix-code-reader/src/services/ai-mcp-connection-manager.js')
  for (const host of ['[2001:db8::1]', '[2001:0db8:0000:0000:0000:0000:0000:0002]', '[::1]', 'gateway.invalid', '127.0.0.1']) assert.equal(isSafeMCPUrl(`https://${host}:8443/mcp`), true, host)
  for (const url of ['http://[::1]/mcp', 'http://[2001:db8::1]/mcp', 'http://gateway.invalid/mcp', 'https://[bad::ipv6]/mcp', 'https://synthetic@[2001:db8::1]/mcp', 'https://[2001:db8::1]/mcp?key=synthetic', 'https://[2001:db8::1]/mcp#fragment']) assert.equal(isSafeMCPUrl(url), false, url)
  const requests = []
  const manager = new MCPConnectionManager({
    storage: null,
    fetchFn: async (url, options) => {
      requests.push(url)
      assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error')
      const message = JSON.parse(options.body)
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 })
      const result = message.method === 'initialize' ? { protocolVersion: '2025-06-18' } : message.method === 'tools/list' ? { tools: [{ name: 'search_tron_docs' }] } : { content: [{ type: 'text', text: 'IPv6 synthetic docs' }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), { headers: { 'content-type': 'application/json' } })
    }
  })
  manager.saveConnection({ id: 'ipv6-docs', name: 'IPv6 Docs', serviceId: 'tron-docs', url: 'https://[2001:0db8:0:0:0:0:0:1]:8443/mcp/' })
  assert.equal((await manager.callReadonlyTool('ipv6-docs', 'search_tron_docs', {})).result.content[0].text, 'IPv6 synthetic docs')
  assert.equal(requests.length, 4)
  assert.ok(requests.every(url => url === 'https://[2001:db8::1]:8443/mcp'))
})

test('QA250 #73 iframe render-time policy no longer advertises unsupported IPv6 loopback', () => {
  const before = global.window
  global.window = { location: new URL('https://ide.invalid/') }
  try {
    const { resolvePluginUrl } = load('apps/remix-ide/src/app/components/secure-iframe-plugin.js', { '@remixproject/engine-web': { IframePlugin: class {} } })
    for (const scheme of ['http', 'https']) assert.throws(() => resolvePluginUrl(`${scheme}://[::1]:8443/plugin`, true), /Local plugin URL must use localhost or 127\.0\.0\.1\./)
    for (const host of ['localhost', '127.0.0.1']) {
      assert.equal(resolvePluginUrl(`https://${host}:8443/plugin`, true), `https://${host}:8443/plugin`)
      assert.throws(() => resolvePluginUrl(`http://${host}:8443/plugin`, true), /secure page requires/)
    }
    assert.equal(resolvePluginUrl('/assets/plugins/fixture/index.html'), 'https://ide.invalid/assets/plugins/fixture/index.html')
  } finally { global.window = before }
})

test('QA250 #73 legacy plugin tab rejects IPv6 while preserving same-origin and supported loopback', () => {
  const before = global.window; const warn = console.warn
  global.window = { location: new URL('https://ide.invalid/') }; console.warn = () => {}
  try {
    const PluginTab = load('apps/remix-ide/src/app/tabs/plugin-tab.js', { 'yo-yo': () => {}, './styles/plugin-tab-styles': {} })
    for (const scheme of ['http', 'https']) assert.equal(new PluginTab({ url: `${scheme}://[::1]:8443/plugin` }).safeSrc, null)
    for (const host of ['localhost', '127.0.0.1']) assert.equal(new PluginTab({ url: `https://${host}:8443/plugin` }).safeSrc, `https://${host}:8443/plugin/index.html`)
    assert.equal(new PluginTab({ url: '/assets/plugin' }).safeSrc, 'https://ide.invalid/assets/plugin/index.html')
    assert.equal(new PluginTab({ url: 'https://remote.invalid/plugin' }).safeSrc, null)
  } finally { global.window = before; console.warn = warn }
})

test('QA250 #73 plugin documentation states supported loopbacks without promising IPv6', () => {
  const policy = fs.readFileSync(path.join(root, 'apps/remix-ide/docs/plugin_manager.md'), 'utf8').split('connection policy')[1]
  assert.match(policy, /`localhost` or `127\.0\.0\.1`/)
  assert.match(policy, /IPv6.*not supported/)
})
