/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')

var root = path.resolve(__dirname, '../../..')

function read (relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

function javascriptFiles (directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(function (entry) {
    var target = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', 'build', 'coverage'].includes(entry.name)) return []
      return javascriptFiles(target)
    }
    return entry.isFile() && /\.(?:js|jsx|ts|tsx)$/.test(entry.name) ? [target] : []
  })
}

test('AI vendor SDKs stay behind vendor-specific async chunks', function (t) {
  var source = read('libs/remix-code-reader/src/services/toolsApi.js')

  t.notOk(/import\s+[^;]+\s+from\s+['"](?:openai|@google\/genai|@anthropic-ai\/sdk)['"]/.test(source), 'vendor SDKs are not static entry dependencies')
  t.ok(source.includes('webpackChunkName: "ai-openai"'), 'OpenAI has a named async chunk')
  t.ok(source.includes('webpackChunkName: "ai-google"'), 'Google GenAI has a named async chunk')
  t.ok(source.includes('webpackChunkName: "ai-anthropic"'), 'Anthropic has a named async chunk')
  t.ok(source.includes('anthropicClient ? null : await loadAnthropic()'), 'injected test clients do not download the Anthropic SDK')
  t.ok(source.includes('googleClient ? null : await loadGoogleGenAI()'), 'injected test clients do not download the Google SDK')
  t.ok(source.includes('openAIClient ? null : await loadOpenAI()'), 'injected test clients do not download the OpenAI SDK')
  t.end()
})

test('the AI workbench stays behind a named post-shell chunk', function (t) {
  var source = read('apps/remix-ide/src/app/components/ai-panel.js')
  var landing = read('apps/remix-ide/src/app/ui/landing-page/landing-page.js')

  t.notOk(/import\s+[^;]+\s+from\s+['"]@remix-code-reader['"]/.test(source), 'the complete AI UI is not a static workbench dependency')
  t.ok(source.includes('webpackChunkName: "ai-panel"'), 'the AI UI has a stable async chunk name')
  t.ok(source.includes('requestIdleCallback(load, { timeout: 500 })'), 'the default visible panel waits until after the shell can render')
  t.ok(source.includes('await this.ensureCodeReader()'), 'explicit AI tasks wait for the panel before emitting work')
  t.ok(source.includes('await this.waitForCodeReaderReady()'), 'programmatic prompts wait until Chat has subscribed to panel events')
  t.notOk(source.includes('setTimeout(resolve, 160)'), 'AI task startup no longer depends on a race-prone fixed delay')
  t.ok(source.includes("code: 'AI_PANEL_LOAD_FAILED'"), 'a chunk failure returns a controlled task result')
  t.ok(source.includes("code: 'AI_PANEL_NOT_READY'"), 'a stalled Chat mount returns a controlled task result')
  t.ok(source.includes('data-id="aiPanelRetry"'), 'a transient chunk failure gives the user a retry action')
  t.ok(landing.includes("from '@remix-code-reader/ai-task-entries'"), 'Home imports only the lightweight task registry')
  t.notOk(landing.includes("from '@remix-code-reader'"), 'Home cannot pull the complete AI workbench back into main')
  t.end()
})

test('production keeps reusable workbench dependencies in a vendor cache', function (t) {
  var project = JSON.parse(read('apps/remix-ide/project.json'))
  var webpack = read('apps/remix-ide/webpack.config.js')
  var entryCheck = read('scripts/check-remix-ide-entry-consistency.cjs')
  var packageJson = JSON.parse(read('package.json'))

  t.equal(project.targets.build.configurations.production.vendorChunk, true, 'production emits the main-entry vendor bundle')
  t.ok(webpack.includes('entry: nxWebpackConfig.entry'), 'custom webpack preserves every Nx entry')
  t.notOk(webpack.includes("entry: './src/main.js'"), 'the custom config cannot collapse additional entries back into main')
  t.ok(entryCheck.includes('preservesNxEntries'), 'the CI entry gate understands the preserved Nx entry object')
  t.ok(entryCheck.includes('additionalEntryPoints'), 'the CI entry gate validates every standalone entry')
  t.ok(packageJson.scripts['analyze:prod-bundle'].includes('--cleanup-stats'), 'bundle analysis removes path-bearing stats from the deploy directory after reporting')
  t.end()
})

test('Git and legacy export dependencies load only when their feature is used', function (t) {
  var source = read('apps/remix-ide/src/app/files/dgitProvider.js')
  var app = read('apps/remix-ide/src/app.js')

  ;['isomorphic-git', 'isomorphic-git/http/web', 'ipfs-http-client', 'form-data', 'axios', 'jszip', 'file-saver'].forEach(function (dependency) {
    t.notOk(new RegExp(`^import[^\\n]+['"]${dependency.replace('/', '\\/')}['"]`, 'm').test(source), `${dependency} is not a static workbench dependency`)
  })
  ;['git-runtime', 'git-ipfs-runtime', 'git-pinata-runtime', 'git-zip-runtime'].forEach(function (chunkName) {
    t.ok(source.includes(`webpackChunkName: "${chunkName}"`), `${chunkName} has a stable async chunk name`)
  })
  t.ok(source.includes('await loadGitRuntime()'), 'Git commands wait for their runtime before use')
  t.ok(source.includes('import(/* webpackChunkName: "git-runtime" */ \'../../lib/github-git-access\')'), 'remote access diagnostics load with the Git runtime')
  t.notOk(source.includes("require('../../lib/github-public-read')"), 'public-read recovery is not a static shell dependency')
  t.notOk(app.includes('setTimeout(() => {\n      revealApp()\n    }, 1500)'), 'an initialized theme no longer leaves the workbench hidden for 1.5 seconds')
  t.ok(app.includes('window.requestAnimationFrame(revealApp)'), 'the workbench reveals on the next themed paint')
  t.end()
})

test('TronBox/FullNode UI enhancement stays behind a named async chunk', function (t) {
  var source = read('apps/remix-ide/src/app/udapp/run-tab.js')
  var integration = read('apps/remix-ide/src/app/udapp/tronbox-fullnode-integration.js')

  t.ok(source.includes('webpackChunkName: "tronbox-fullnode-ui"'), 'the helper/FullNode card has a stable async chunk')
  t.ok(source.includes('loadTronBoxFullNodeUi().then'), 'RunTab mounts the enhancement after the safe placeholder')
  t.ok(integration.includes('mountTronBoxFullNodeIntegration'), 'the deferred module owns the card event handlers')
  t.ok(source.includes("id: 'tronBoxFullNodeIntegrationCard'") && source.includes('_createCollapsibleModule'), 'the initial placeholder keeps the collapsible card discoverable')
  t.end()
})

test('optional TRON diagnostics stay behind named async chunks', function (t) {
  var source = read('apps/remix-ide/src/app/udapp/run-tab.js')

  t.notOk(/from\s+['"][^'"]*tron-dapp-workbench\.js['"]/.test(source), 'DApp project helpers are not static workbench dependencies')
  t.ok(source.includes('webpackChunkName: "tron-dapp-workbench"'), 'DApp project helpers have a stable async chunk')
  t.notOk(/from\s+['"][^'"]*tronide-conditional-capabilities\.js['"]/.test(source), 'conditional capability matrix is not a static workbench dependency')
  t.ok(source.includes('webpackChunkName: "tronide-conditional-capabilities"'), 'conditional capability matrix has a stable async chunk')
  t.end()
})

test('DApp workbench UI stays behind a named async chunk', function (t) {
  var source = read('apps/remix-ide/src/app/udapp/run-tab.js')
  var ui = read('apps/remix-ide/src/app/udapp/dapp-workbench-ui.js')

  t.ok(source.includes('webpackChunkName: "tron-dapp-workbench-ui"'), 'DApp workbench controls have a stable async chunk')
  t.ok(source.includes('loadDappWorkbenchUiModule().then'), 'the Deploy & Run panel mounts the DApp controls after loading the chunk')
  t.ok(ui.includes("require('./dapp-preview-window')"), 'isolated preview code travels with the deferred DApp controls')
  t.notOk(source.includes("require('./dapp-preview-window')"), 'the popup preview helper is not a static cold-start dependency')
  t.end()
})

test('AI transaction context and preflight helpers stay behind a named async chunk', function (t) {
  var source = read('apps/remix-ide/src/app/udapp/run-tab.js')

  t.notOk(/import\s+[^;]+\s+from\s+['"][^'"]*ai-transaction-intelligence\.js['"]/.test(source), 'AI transaction intelligence is not a static workbench dependency')
  t.ok(source.includes('webpackChunkName: "ai-transaction-intelligence"'), 'transaction context, preflight and status helpers share a named async chunk')
  t.ok(source.includes('await loadAITransactionIntelligence()'), 'AI transaction operations wait for their required safety helpers')
  t.end()
})

test('debugger activation waits for its lazy UI and can retry a failed chunk', async function (t) {
  const source = read('apps/remix-ide/src/app/tabs/debugger-tab.js')
  const logger = read('apps/remix-ide/src/app/ui/txLogger.js')
  t.ok(source.includes('webpackChunkName: "transaction-debugger-ui"'), 'debugger UI has a named async chunk')
  t.notOk(source.includes("from '@remix-ui/debugger-ui'"), 'the plugin does not eagerly import the UI barrel')
  t.notOk(logger.includes("require('@remix-ui/debugger-ui')"), 'transaction logging imports only trace capability checks')

  // Exercise the production activation method with a controlled module loader.
  const method = source.slice(source.indexOf('  async activate () {'), source.indexOf('\n  render () {'))
    .replace(/import\(\/\*[^*]*\*\/\s*'[^']+'\)/, 'loadUI()')
  let resolveUI
  let loads = 0
  let activations = 0
  const component = function DebuggerUI () {}
  const context = {
    loadUI: () => { loads++; return new Promise(resolve => { resolveUI = resolve }) },
    Base: class {
      activate () {
        t.equal(this.DebuggerUI, component, 'UI is ready before rendering or registering listeners')
        activations++
      }
    }
  }
  const Plugin = require('vm').runInNewContext(`(class extends Base { ${method} })`, context)
  const plugin = new Plugin()
  const pending = plugin.activate()
  t.equal(activations, 0, 'base activation cannot race the first chunk request')
  resolveUI({ DebuggerUI: component })
  await pending
  await plugin.activate()
  t.equal(loads, 1, 'reactivation reuses the loaded component')

  const retry = new Plugin()
  context.loadUI = async () => { throw new Error('chunk unavailable') }
  try {
    await retry.activate()
    t.fail('a failed chunk must reject activation')
  } catch (error) {
    t.equal(error.message, 'chunk unavailable', 'activation reports the load failure')
  }
  t.equal(activations, 2, 'failed loading cannot activate an incomplete debugger')
  context.loadUI = async () => ({ DebuggerUI: component })
  await retry.activate()
  t.equal(activations, 3, 'a later activation retries successfully')
  t.end()
})

test('the lazy OpenAI chunk resolves the real SDK on first request', async function (t) {
  var originalFetch = global.fetch
  var requestedUrl = ''
  global.fetch = async function (url) {
    requestedUrl = String(url)
    return new Response(JSON.stringify({
      id: 'lazy-sdk-test',
      object: 'chat.completion',
      created: 1,
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'LAZY-OPENAI-OK' }, finish_reason: 'stop' }]
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  try {
    var tools = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
    var response = await tools.getOpenaiChatByInstantiation({
      messages: [{ role: 'user', content: 'hello' }],
      apiKey: 'test-key',
      model: 'test-model',
      stream: false,
      aiModelVendor: 'OpenAI'
    })
    t.equal(response.choices[0].message.content, 'LAZY-OPENAI-OK', 'the dynamically imported SDK completes a request')
    t.equal(requestedUrl, 'https://api.openai.com/v1/chat/completions', 'the lazy client retains the official vendor endpoint')
  } finally {
    global.fetch = originalFetch
  }
  t.end()
})

test('AI code highlighting uses the small core and an explicit language set', function (t) {
  var source = read('libs/remix-code-reader/src/components/common/CodeHighlight/index.js')

  t.ok(source.includes('highlight.js/lib/core'), 'the full highlight.js language registry is excluded')
  t.notOk(/from\s+['"]highlight\.js['"]/.test(source), 'the full highlight.js entry cannot return')
  ;['javascript', 'typescript', 'json', 'bash', 'xml', 'css', 'markdown', 'python'].forEach(function (language) {
    t.ok(source.includes(`highlight.js/lib/languages/${language}`), `${language} remains available to AI code fences`)
  })
  t.ok(source.includes('hljsDefineSolidity(hljs)'), 'Solidity and Yul remain registered')
  t.end()
})

test('the reduced highlighter still parses Solidity and common code fences', function (t) {
  var hljs = require('highlight.js/lib/core')
  require('highlightjs-solidity')(hljs)
  hljs.registerLanguage('javascript', require('highlight.js/lib/languages/javascript'))
  hljs.registerLanguage('json', require('highlight.js/lib/languages/json'))

  t.ok(/hljs-keyword/.test(hljs.highlight('contract Store { uint256 value; }', { language: 'solidity' }).value), 'Solidity keywords are highlighted')
  t.ok(/hljs-keyword/.test(hljs.highlight('const value = 1', { language: 'javascript' }).value), 'JavaScript keywords are highlighted')
  t.ok(/hljs-attr/.test(hljs.highlight('{"value":1}', { language: 'json' }).value), 'JSON properties are highlighted')
  t.end()
})

test('runtime source avoids the Ant Design barrel import', function (t) {
  var roots = [path.join(root, 'apps/remix-ide/src'), path.join(root, 'libs')]
  var offenders = roots.flatMap(javascriptFiles).filter(function (file) {
    var source = fs.readFileSync(file, 'utf8')
    return /(?:from\s+['"]antd['"]|require\(\s*['"]antd['"]\s*\))/.test(source)
  }).map(function (file) { return path.relative(root, file) })

  t.deepEqual(offenders, [], 'components import only the Ant Design submodules they use')
  t.end()
})
