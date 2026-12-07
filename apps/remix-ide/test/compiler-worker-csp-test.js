/*
 * Regression coverage for integrity-verified compiler loading under the
 * production Content-Security-Policy.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')

var root = path.join(__dirname, '..', '..', '..')

function readRoot (relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

test('verified compiler execution does not require blob scripts', function (t) {
  var worker = readRoot('libs/remix-solidity/src/lib/es-web-worker/compiler-worker.ts')
  var digestIndex = worker.indexOf("subtle.digest('SHA-256', bytes)")
  var evaluateIndex = worker.indexOf('workerScope.eval(source +')

  t.ok(digestIndex !== -1, 'worker verifies the downloaded compiler digest')
  t.ok(evaluateIndex > digestIndex, 'worker executes compiler bytes only after digest verification')
  t.ok(worker.indexOf('isBundledCompiler') !== -1, 'bundled compiler uses the asynchronous worker loader')
  t.ok(/!integrity && !isBundledCompiler[\s\S]*?importScripts\(url\)/.test(worker), 'bundled compiler avoids synchronous importScripts')
  t.notOk(/createObjectURL\(|importScripts\(blobURL\)/.test(worker), 'verified compiler execution does not depend on blob: in script-src')
  t.end()
})

test('production compiler worker chunks use content-addressed filenames', function (t) {
  var webpackConfig = readRoot('apps/remix-ide/webpack.config.js')

  t.ok(/chunkFilename:[\s\S]*?\[name\]\.\[contenthash:12\]\.js/.test(webpackConfig), 'production async chunks include a content hash')
  t.ok(/config\.mode === 'production'/.test(webpackConfig), 'content-addressed filenames are applied to production builds')
  t.end()
})

async function loadCompilerWorker (source, options) {
  var vm = require('vm')
  var babel = require('@babel/core')
  var crypto = require('crypto')
  var settings = options || {}
  var messages = []
  var listener
  var settle
  var result = new Promise(function (resolve) { settle = resolve })
  var wrapperInputs = []
  var context = vm.createContext({
    exports: {},
    TextDecoder: TextDecoder,
    crypto: crypto.webcrypto,
    location: { href: 'https://ide.test/compiler-worker.js', origin: 'https://ide.test' },
    URL: URL,
    fetch: async function () {
      return { ok: true, arrayBuffer: async function () { return new TextEncoder().encode(source).buffer } }
    },
    require: function (name) {
      if (name === 'solc/wrapper') {
        return function (module) {
          wrapperInputs.push(module)
          return { version: function () { return module.version }, compile: function () { return '{"contracts":{}}' } }
        }
      }
      if (name === '../../compiler/compiler-utils') return { assertAllowedCompilerURL: function (url) { return url } }
      if (name === '../../compiler/types') return {}
      throw new Error('Unexpected worker dependency: ' + name)
    },
    addEventListener: function (name, handler) { if (name === 'message') listener = handler },
    postMessage: function (message) {
      messages.push(message)
      settle(message)
    }
  })
  vm.runInContext('self = this', context)
  context.importScripts = function () { vm.runInContext(source, context) }
  // Core CI already provides Babel. Erase only the type syntax used by this
  // worker; the actual loader body and message handler still execute below.
  var worker = babel.transformSync(readRoot('libs/remix-solidity/src/lib/es-web-worker/compiler-worker.ts'), {
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ['typescript'] },
    plugins: [function () {
      return { visitor: {
        TSTypeAnnotation: function (path) { path.remove() },
        TSTypeAliasDeclaration: function (path) { path.remove() },
        TSAsExpression: function (path) { path.replaceWith(path.node.expression) },
        Identifier: function (path) { path.node.optional = false }
      } }
    }, '@babel/plugin-transform-modules-commonjs']
  }).code
  vm.runInContext(worker, context)
  listener({ data: {
    cmd: 'loadVersion',
    data: settings.bundled ? 'https://ide.test/assets/js/soljson.js' : 'https://compiler.test/soljson.js',
    integrity: settings.bundled ? undefined : (settings.integrity || crypto.createHash('sha256').update(source).digest('hex'))
  } })
  var message = await result
  if (message.cmd === 'versionLoaded') listener({ data: { cmd: 'compile', job: 17, input: '{}' } })
  return { message: message, messages: messages, wrapperInputs: wrapperInputs, executed: context.compilerExecuted }
}

test('verified worker consumes both strict legacy and modern compiler modules', async function (t) {
  try {
    for (var strict of [true, false]) {
      var source = (strict ? '"use strict";' : '') + 'var Module = { cwrap: function () {}, version: "test-compiler" }; self.compilerExecuted = true;'
      var result = await loadCompilerWorker(source)
      t.equal(result.message.cmd, 'versionLoaded', (strict ? 'strict legacy' : 'modern') + ' compiler becomes active')
      t.equal(result.wrapperInputs.length, 1, 'wrapper receives exactly one module')
      t.equal(result.message.data, 'test-compiler', 'version comes from the evaluated module')
      t.equal(result.messages[1] && result.messages[1].cmd, 'compiled', 'loaded compiler handles the next actual worker compile message')
    }
  } catch (error) {
    t.fail(error.stack || String(error))
  }
  t.end()
})

test('bundled worker still loads without a remote integrity value', async function (t) {
  try {
    var result = await loadCompilerWorker('var Module = { cwrap: function () {}, version: "builtin-control" };', { bundled: true })
    t.equal(result.message.cmd, 'versionLoaded', 'bundled module loads through asynchronous evaluation')
    t.equal(result.message.data, 'builtin-control', 'bundled version is preserved')
    t.equal(result.messages[1] && result.messages[1].cmd, 'compiled', 'bundled compiler receives compile message')
  } catch (error) {
    t.fail(error.stack || String(error))
  }
  t.end()
})

test('compiler integrity failure prevents evaluation and wrapper construction', async function (t) {
  try {
    var result = await loadCompilerWorker('self.compilerExecuted = true; var Module = { cwrap: function () {} };', { integrity: '0'.repeat(64) })
    t.equal(result.message.cmd, 'loadFailed', 'bad hash rejects compiler')
    t.equal(result.message.error, 'Compiler integrity hash mismatch', 'specific verification failure is retained')
    t.equal(result.executed, undefined, 'unverified source is never evaluated')
    t.equal(result.wrapperInputs.length, 0, 'unverified source never reaches solc wrapper')
  } catch (error) {
    t.fail(error.stack || String(error))
  }
  t.end()
})
