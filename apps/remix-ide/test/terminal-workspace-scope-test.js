/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { install, createScopedConsole } = require('../src/assets/plugins/scriptRunner/console-bridge')
const { prepareTerminalScript } = require('../src/lib/terminal-script')
const runtimePaths = [path.dirname(require.resolve('@babel/core/package.json'))]
const helper = name => require(require.resolve('@babel/runtime/helpers/' + name, { paths: runtimePaths }))
const vendor = fs.readFileSync(path.join(__dirname, '../src/assets/plugins/scriptRunner/script-runner.js'), 'utf8')
// Exercise the runner's bundled TS 4.6, not the repository's newer transpiler.
const tsStart = vendor.indexOf('1278:[function(require,module,exports){') + '1278:[function(require,module,exports){'.length
const tsEnd = vendor.indexOf('\n},{"_process":1124', tsStart)
assert.ok(tsStart > 40 && tsEnd > tsStart)
const tsModule = { exports: {} }
const tsRequire = name => name === '_process' ? { browser: true, env: {}, cwd: () => '/' } : {}
new Function('require', 'module', 'exports', vendor.slice(tsStart, tsEnd))(tsRequire, tsModule, tsModule.exports) // eslint-disable-line no-new-func
const ts = tsModule.exports
const classStart = vendor.indexOf('var CodeExecutor =')
const classEnd = vendor.indexOf('\nwindow.remix = new CodeExecutor()', classStart)
assert.ok(classStart > 0 && classEnd > classStart)
function runner (files = {}) {
  const messages = []; const timers = []; const globalConsole = { other: () => 'retained' }
  class Client {
    emit (level, payload) { messages.push({ level, ...payload }) }
    async call (_plugin, method, filename) {
      if (method === 'exists') return filename in files
      if (method === 'readFile') return files[filename]
      throw new Error('Unexpected method ' + method)
    }
  }
  const context = {
    ts,
    path: { ...path.posix, resolve: (...args) => path.posix.resolve('/', ...args) },
    _plugin: { PluginClient: Client },
    _inherits: helper('inherits'),
    _createSuper: helper('createSuper'),
    _classCallCheck: helper('classCallCheck'),
    _createClass: helper('createClass'),
    _asyncToGenerator: helper('asyncToGenerator'),
    _toConsumableArray: helper('toConsumableArray'),
    _createForOfIteratorHelper: helper('createForOfIteratorHelper'),
    regeneratorRuntime: require(require.resolve('regenerator-runtime', { paths: runtimePaths })),
    scriptReturns: {},
    fileContents: {},
    mocha: {},
    console: globalConsole,
    setTimeout: fn => { timers.push(fn); return timers.length }
  }
  context.window = context
  // Same public require lookup used by the vendor, backed by actual imported source.
  context.require = module => {
    const values = context.scriptReturns[context.__execPath__]
    if (values && module in values) return values[module]
    throw new Error('Module not loaded yet')
  }
  vm.createContext(context)
  vm.runInContext(vendor.slice(classStart, classEnd) + '\nthis.runner = new CodeExecutor()', context)
  install(globalConsole, context.runner)
  context.__tronideCreateScopedConsole = workspace => createScopedConsole(globalConsole, context.runner, workspace)
  return { api: context.runner, messages, timers, context, globalConsole }
}

test('actual vendor execute binds delayed A/B console without replacing the global console', async () => {
  const f = runner(); const original = f.globalConsole.log
  await f.api.execute('console.log("A now"); setTimeout(() => console.warn("A later"), 10)', undefined, 'A')
  await f.api.execute('console.log("B now"); setTimeout(() => console.error("B later"), 10)', undefined, 'B')
  f.timers[1](); f.timers[0]()
  assert.deepEqual(f.messages.map(x => [x.level, x.data[0], x.workspace]), [['log', 'A now', 'A'], ['log', 'B now', 'B'], ['error', 'B later', 'B'], ['warn', 'A later', 'A']])
  assert.equal(f.globalConsole.log, original)
  assert.equal(f.context.__tronideCreateScopedConsole('A').other(), 'retained')
})

test('actual vendor expression promises, ordinary statements and console shadowing retain their semantics', async () => {
  const f = runner()
  await f.api.execute(prepareTerminalScript('Promise.resolve(42)'), undefined, 'origin')
  await f.api.execute('const console = { log: value => window.local = value }; console.log("own")', undefined, 'origin')
  await f.api.execute('var console = { log: value => window.other = value }; console.log("own var")', undefined, 'origin')
  await f.api.execute('console.info("normal");', undefined, 'origin')
  await f.api.execute('console.log("unscoped")')
  assert.equal(f.context.local, 'own'); assert.equal(f.context.other, 'own var')
  assert.deepEqual(f.messages.map(x => [x.data[0], x.workspace]), [[42, 'origin'], ['normal', 'origin'], ['unscoped', undefined]])
})

test('actual vendor TypeScript import propagates the origin through imported module logs', async () => {
  const f = runner({ '/scripts/module.ts': 'export const answer: number = 17; setTimeout(() => console.log("module later"), 1)' })
  await f.api.execute('import { answer } from "./module.ts"; console.log(answer)', 'scripts/main.ts', 'imports')
  f.timers.forEach(fn => fn())
  assert.deepEqual(f.messages.map(x => [x.data[0], x.workspace]), [[17, 'imports'], ['module later', 'imports']])
})

test('actual vendor execution errors retain the original workspace', async () => {
  const f = runner()
  await f.api.execute('throw new Error("origin failure")', undefined, 'original')
  assert.equal(f.messages[0].level, 'error'); assert.equal(f.messages[0].workspace, 'original')
  assert.match(f.messages[0].data[0], /origin failure/)
})
