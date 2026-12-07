/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var Module = require('module')
var test = require('tape')

function loadTestTabWithStubs () {
  var originalLoad = Module._load

  function ViewPlugin (profile) {
    this.profile = profile
  }
  ViewPlugin.prototype.on = function () {}
  ViewPlugin.prototype.off = function () {}

  function TestTabLogic () {
    this.pathUpdates = []
  }
  TestTabLogic.prototype.setCurrentPath = function (path) {
    this.pathUpdates.push(path)
  }

  var html = function () { return { value: arguments.length > 1 ? arguments[1] : undefined } }
  html.update = function () {}

  var stubs = {
    '@remixproject/engine-web': { ViewPlugin: ViewPlugin },
    '../../lib/helper': {
      removeMultipleSlashes: function (value) { return value },
      removeTrailingSlashes: function (value) { return value }
    },
    '@remix-project/remix-solidity': {
      canUseWorker: function () { return true },
      urlFromVersion: function (value) { return value }
    },
    // TestTab now imports the locale-aware wrapper, which may already be in
    // require.cache by the time this suite runs. Stub that boundary directly
    // rather than expecting a nested `yo-yo` require to run again.
    '../../../../../libs/remix-ui/i18n/dom': {
      html: html,
      i18nText: function (message) { return message }
    },
    async: require('async'),
    '../ui/tooltip': function () {},
    '../ui/renderer': function Renderer () {},
    './styles/test-tab-styles': {},
    '@remix-project/remix-tests': {},
    './testTab/testTab': TestTabLogic
  }

  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request]
    return originalLoad.call(this, request, parent, isMain)
  }

  var babelRegister = require('@babel/register')
  babelRegister({ extensions: ['.js'], cache: false })
  var modulePath = require.resolve('../src/app/tabs/test-tab')
  delete require.cache[modulePath]
  try {
    return require(modulePath)
  } finally {
    Module._load = originalLoad
    babelRegister.revert()
  }
}

// Load once while this file is being registered, not from the individual Tape
// callbacks. Other callbacks in the shared suite also temporarily patch the
// process-global Module._load hook; concurrent callback-time module loads can
// otherwise consume another test's stubs and produce false failures.
var TestTab = loadTestTabWithStubs()

test('Solidity Unit Testing serializes a setWorkspace event received before its view exists', async function (t) {
  var workspaceHandler
  var preRenderResult
  var fileEvents = {
    on: function () {},
    removeListener: function () {}
  }
  var appManager = {
    event: { on: function () {} }
  }
  var tab = new TestTab(
    { events: fileEvents, currentFile: function () { return '' } },
    {},
    {},
    {},
    appManager,
    {}
  )

  // Reproduce the original lifecycle ordering deterministically: filePanel
  // emits setWorkspace synchronously as soon as listenToEvents subscribes,
  // before render has created inputPath/uiPathList.
  tab.on = function (plugin, event, handler) {
    if (plugin === 'filePanel' && event === 'setWorkspace') {
      workspaceHandler = handler
      preRenderResult = handler()
    }
  }
  tab.onActivationInternal()

  try {
    await preRenderResult
    t.pass('pre-render setWorkspace is queued without touching missing DOM fields')
  } catch (error) {
    t.fail('pre-render setWorkspace rejected: ' + error.message)
  }
  t.equal(tab._workspaceRefreshPending, true, 'the pre-render refresh remains pending')
  t.deepEqual(tab.testTabLogic.pathUpdates, ['tests'], 'backing logic is initialized without touching missing DOM fields')

  var refreshOrder = []
  var injectSecondWorkspaceEvent = true
  tab.inputPath = { value: 'custom-tests' }
  tab.updateDirList = async function () {
    refreshOrder.push('dir')
    if (injectSecondWorkspaceEvent) {
      injectSecondWorkspaceEvent = false
      workspaceHandler()
    }
  }
  tab.updateForNewCurrent = async function () {
    refreshOrder.push('tests')
  }
  tab._viewReady = true

  await tab.requestWorkspaceRefresh()

  t.equal(tab.inputPath.value, 'tests', 'the rendered input resets to the default test path')
  t.deepEqual(tab.testTabLogic.pathUpdates, ['tests', 'tests', 'tests'], 'a second event raised during refresh is drained in a serialized second pass')
  t.deepEqual(refreshOrder, ['dir', 'tests', 'dir', 'tests'], 'directory and test-list refreshes never overlap or reorder')
  t.equal(tab._workspaceRefreshPending, false, 'no workspace refresh is stranded')
  t.equal(tab._workspaceRefreshPromise, null, 'the completed refresh releases its task slot')
  t.end()
})

test('Solidity Unit Testing discards a stale directory list from an older workspace request', async function (t) {
  var appManager = { event: { on: function () {} } }
  var tab = new TestTab(
    { events: { on: function () {}, removeListener: function () {} } },
    {},
    {},
    {},
    appManager,
    {}
  )
  var resolveFirst
  var resolveSecond
  tab.testTabLogic = {
    dirList: function (path) {
      return new Promise(function (resolve) {
        if (path === 'workspace-a') resolveFirst = resolve
        else resolveSecond = resolve
      })
    }
  }
  var appended = []
  tab.uiPathList = {
    querySelectorAll: function () { return [] },
    appendChild: function (option) { appended.push(option.value) }
  }

  var first = tab.updateDirList('workspace-a')
  var second = tab.updateDirList('workspace-b')
  resolveSecond(['workspace-b/tests'])
  await second
  resolveFirst(['workspace-a/tests'])
  await first

  t.deepEqual(appended, ['workspace-b/tests'], 'only the newest workspace response populates the datalist')
  t.end()
})

test('Solidity Unit Testing removes the same file handlers that it registered', function (t) {
  var registered = []
  var removed = []
  var fileEvents = {
    on: function (event, handler) { registered.push({ event: event, handler: handler }) },
    removeListener: function (event, handler) { removed.push({ event: event, handler: handler }) }
  }
  var tab = new TestTab(
    { events: fileEvents },
    {},
    {},
    {},
    { event: { on: function () {} } },
    {}
  )

  tab.onActivationInternal()
  tab.onDeactivation()

  t.equal(registered.length, 2, 'activation registers both file selection handlers')
  t.equal(removed.length, 2, 'deactivation removes both file selection handlers')
  registered.forEach(function (entry) {
    var match = removed.find(function (candidate) { return candidate.event === entry.event })
    t.ok(match, entry.event + ' is removed')
    t.equal(match && match.handler, entry.handler, entry.event + ' uses the original handler reference')
  })
  t.end()
})


test('Editor navigation preserves test results and selected files', async function (t) {
  var tab = new TestTab({}, {}, {}, {}, { event: { on: function () {} } }, {})
  var refreshes = 0
  var controls = []
  tab._viewReady = true
  tab.data.allTests = ['tests/A_test.sol', 'tests/B_test.sol']
  tab.data.selectedTests = ['tests/A_test.sol']
  tab.testTabLogic = { getTests: async callback => callback(null, tab.data.allTests) }
  tab.updateForNewCurrent = function () { refreshes++ }
  tab.clearResults = function () { t.fail('results must survive editor navigation') }
  tab.updateGenerateFileAction = function () {}
  tab.updateRunAction = function (file) { controls.push(file) }
  await tab._onCurrentFileChanged('contracts/A.sol')
  await tab._onNoFileSelected()
  t.equal(refreshes, 0, 'file events do not refresh the test scope')
  t.deepEqual(tab.data.selectedTests, ['tests/A_test.sol'], 'selection preserved')
  t.deepEqual(controls, ['contracts/A.sol', undefined], 'idle controls refresh')
  tab.areTestsRunning = true
  await tab._onCurrentFileChanged('README.md')
  t.equal(controls.length, 2, 'navigation cannot re-enable Run during a run')
  tab.areTestsRunning = false
  tab.testTabLogic.getTests = async callback => callback(null, ['tests/B_test.sol', 'tests/C_test.sol'])
  tab.updateTestFileList = function () { refreshes++ }
  await tab._onCurrentFileChanged('tests/C_test.sol')
  t.deepEqual(tab.data.selectedTests, ['tests/C_test.sol'], 'deleted tests removed, new test selected, prior unselected test preserved')
  t.equal(refreshes, 1, 'changed file list is refreshed without clearing output')
  t.end()
})

test('Solidity Unit Testing stops before a lazy runner finishes loading', async function (t) {
  var tab = new TestTab({}, {}, {}, {}, { event: { on: function () {} } }, {})
  var resolveRunner
  var calls = 0
  var results = []
  tab.loadTestRunner = function () { return new Promise(function (resolve) { resolveRunner = resolve }) }
  tab.updateRunProgress = function () {}
  tab.resultStatistics = {}
  tab.updateFinalResult = function (error) { results.push(error) }
  tab.runTest('tests/Storage_test.sol', function () { calls++ }, 'contract Test {}')
  tab.hasBeenStopped = true
  tab.activeTestController.abort()
  t.equal(calls, 1, 'Stop settles immediately without waiting for the chunk')
  t.deepEqual(results, [null], 'a deliberate Stop is not reported as a test failure')
  t.equal(tab.activeTestTimeout, null, 'Stop releases the timeout')
  resolveRunner({ runTestSources: function () { t.fail('a stopped run must not start after loading') } })
  await new Promise(function (resolve) { setImmediate(resolve) })
  t.equal(calls, 1, 'a late runner load cannot finish or start the run again')
  t.end()
})

test('Solidity Unit Testing bounds lazy loading and recovers from a failed chunk', async function (t) {
  var tab = new TestTab({}, {}, {}, {}, { event: { on: function () {} } }, {})
  var resolveRunner
  tab.loadTestRunner = function () { return new Promise(function (resolve) { resolveRunner = resolve }) }
  try {
    await tab.testFromSource('contract Test {}', 'tests/Test.sol', { timeoutMs: 10 })
    t.fail('a stalled chunk should time out')
  } catch (error) {
    t.equal(error.code, 'AI_TEST_TIMEOUT', 'the AI timeout includes runner loading')
  }
  resolveRunner({ runTestSources: function () { t.fail('a timed-out run must not start after loading') } })
  await new Promise(function (resolve) { setImmediate(resolve) })
  tab.loadTestRunner = function () { return Promise.reject(new Error('Chunk unavailable')) }
  tab.updateRunProgress = function () {}
  tab.resultStatistics = {}
  tab.updateFinalResult = function () {}
  var error = await new Promise(function (resolve) { tab.runTest('tests/Test.sol', resolve, 'contract Test {}') })
  t.equal(error.message, 'Chunk unavailable', 'chunk failure reaches the existing result error UI')
  t.equal(tab.activeTestController, null, 'a failed load releases its controller for a retry')
  t.equal(tab.activeTestTimeout, null, 'a failed load releases its timer')
  t.end()
})

test('Generating a sample in the same directory and file-created events retain excluded tests', async function (t) {
  var tab = new TestTab({ exists: async () => true, events: { on () {} } }, {}, {}, {}, { event: { on () {} } }, {})
  const handlers = {}
  tab.on = (plugin, event, handler) => { handlers[event] = handler }
  tab._eventsListening = false
  tab.listenToEvents()
  tab._viewReady = true
  tab.data.allTests = ['tests/A_test.sol', 'tests/Excluded_test.sol']
  tab.data.selectedTests = ['tests/A_test.sol']
  tab.inputPath = { value: 'tests', setAttribute () {} }
  tab.createTestFolder = {}; tab.directoryError = { replaceChildren () {} }
  tab.updateGenerateFileAction = () => ({})
  tab.updateRunAction = () => {}
  tab.updateTestFileList = () => {}
  let files = [...tab.data.allTests]
  tab.testTabLogic = { currentPath: 'tests', setCurrentPath (path) { this.currentPath = path }, pathExists: async () => true, getTests: async cb => cb(null, files) }
  let reset = 0
  tab.updateForNewCurrent = async () => { reset++ }
  await tab.handleEnter()
  t.deepEqual(tab.data.selectedTests, ['tests/A_test.sol'], 'Generate validation preserves the chosen scope')
  files.push('tests/New_test.sol')
  await handlers.newTestFileCreated('tests/New_test.sol')
  t.deepEqual(tab.data.selectedTests, ['tests/A_test.sol', 'tests/New_test.sol'], 'only the new file is auto-selected')
  await tab.handleEnter()
  t.equal(reset, 0, 'same directory never resets results')
  tab.inputPath.value = 'other'
  await tab.handleEnter()
  t.equal(reset, 1, 'an actual directory change still resets scope')
  t.end()
})

test('directory readiness still refreshes when editor navigation supersedes the test-file list', async function (t) {
  const tab = new TestTab({ events: { on () {}, removeListener () {} } }, {}, {}, {}, { event: { on () {} } }, {})
  tab._viewReady = true
  tab.updateTestFileList = tab.clearResults = tab.updateGenerateFileAction = tab.updateRunAction = () => {}
  // A file-open event can supersede the list while the directory is loading.
  // It must not strand the initial Create/Generate controls in their defaults.
  tab.testTabLogic = { getTests: async cb => { tab._testListRequestId++; cb(null, []) } }
  let checks = 0
  tab.handleTestDirInput = async () => { checks++ }
  await tab.updateForNewCurrent()
  t.equal(checks, 1, 'the current directory is validated independently of stale test-file results')
  t.end()
})

test('Stop before source preparation finishes cannot start or overwrite a newer run', async function (t) {
  const oldDocument = global.document
  const controls = new Map()
  global.document = {
    getElementById: id => {
      if (!controls.has(id)) controls.set(id, { setAttribute () {}, removeAttribute () {}, replaceChildren () {} })
      return controls.get(id)
    }
  }
  const pending = []
  const tab = new TestTab({
    saveCurrentFileChecked: () => new Promise(resolve => pending.push(resolve)),
    readFile: async () => 'contract Snapshot {}'
  }, {}, {}, {}, { event: { on () {} } }, {})
  tab.data.selectedTests = ['tests/Snapshot_test.sol']
  tab.resultStatistics = {}
  tab.testsExecutionStopped = {}
  tab.clearResults = tab.startRunProgressTimer = () => {}
  tab.createResultLabel = () => ({})
  let completed = 0
  const started = []
  tab.updateFinalResult = () => { completed++; tab.areTestsRunning = false }
  tab.runTest = (file, callback, source, generation) => { started.push({ file, source, generation }); callback() }
  try {
    const oldRun = tab.runTests()
    tab.stopTests()
    t.equal(tab.areTestsRunning, false, 'Stop settles before durable-save acknowledgement')
    t.equal(completed, 1, 'the cancelled preparation settles exactly once')
    const newRun = tab.runTests()
    pending[0]()
    await oldRun
    t.deepEqual(started, [], 'late old save never starts the old test after the newer run resets hasBeenStopped')
    t.equal(completed, 1, 'late old save never settles the new run')
    t.equal(tab.areTestsRunning, true, 'new run still owns its pending preparation')
    pending[1]()
    await newRun
    t.equal(started.length, 1, 'only the newest run starts')
    t.equal(started[0].source, 'contract Snapshot {}', 'the actual snapshot reaches the runner')
    t.equal(started[0].generation, tab.interactiveRunGeneration, 'runner callbacks carry their generation')
  } finally { global.document = oldDocument }
  t.end()
})

test('Changing a valid test directory stops the old run before resetting its results', async function (t) {
  const tab = new TestTab({ exists: async () => true }, {}, {}, {}, { event: { on () {} } }, {})
  tab.inputPath = { value: 'other-tests', setAttribute () {} }
  tab.createTestFolder = {}
  tab.directoryError = { replaceChildren () {} }
  tab.updateGenerateFileAction = () => ({})
  tab.areTestsRunning = true
  const events = []
  tab.stopTests = () => { events.push('stop'); tab.areTestsRunning = false }
  tab.testTabLogic = {
    currentPath: 'tests',
    pathExists: async () => true,
    setCurrentPath (path) { events.push('path:' + path); this.currentPath = path }
  }
  tab.updateForNewCurrent = async () => { events.push('clear') }
  tab.updateForActiveFile = async () => { events.push('same') }
  await tab.handleEnter()
  t.deepEqual(events, ['stop', 'path:other-tests', 'clear'], 'scope switch invalidates the old run before clearing results')
  events.length = 0
  tab.areTestsRunning = true
  await tab.handleEnter()
  t.deepEqual(events, ['path:other-tests', 'same'], 'same-directory validation does not cancel the current run')
  t.end()
})

test('Test-result keyboard activation preserves the pointer action and ignores navigation keys', function (t) {
  const tab = new TestTab({}, {}, {}, {}, { event: { on () {} } }, {})
  let clicks = 0
  let prevented = 0
  const event = key => ({ key, preventDefault () { prevented++ }, currentTarget: { click () { clicks++ } } })
  tab.activateResultFromKeyboard(event('Enter'))
  tab.activateResultFromKeyboard(event(' '))
  tab.activateResultFromKeyboard(event('Tab'))
  tab.activateResultFromKeyboard(event('ArrowDown'))
  t.equal(clicks, 2, 'Enter and Space invoke the existing source/clear action')
  t.equal(prevented, 2, 'activation keys prevent the default page scroll; navigation keys are untouched')
  t.end()
})

test('Late test-runner events after Stop cannot republish old results', async function (t) {
  const tab = new TestTab({}, {}, {}, { getCurrentCompilerConfig: () => ({ currentVersion: 'builtin' }) }, { event: { on () {} } }, {})
  let late
  let published = 0
  let summaries = 0
  let completions = 0
  let acknowledged = 0
  tab.resultStatistics = {}
  tab.updateRunProgress = () => {}
  tab.updateFinalResult = () => { completions++ }
  tab.testCallback = () => { published++ }
  tab.resultsCallback = (_error, _result, callback) => { summaries++; callback() }
  tab.loadTestRunner = async () => ({ runTestSources: (_sources, _config, event, summary, finish) => { late = { event, summary, finish } } })
  tab.runTest('tests/Old_test.sol', () => {}, 'contract Old {}', tab.interactiveRunGeneration)
  await new Promise(resolve => setImmediate(resolve))
  tab.hasBeenStopped = true
  tab.abortActiveTestRun()
  tab.interactiveRunGeneration++
  tab.hasBeenStopped = false
  late.event({ type: 'testPass', value: 'stale result' })
  late.summary(null, {}, () => { acknowledged++ })
  late.finish(null, { totalPassing: 1 })
  t.equal(published, 0, 'late assertion events do not append output')
  t.equal(summaries, 0, 'late suite summaries do not update output')
  t.equal(acknowledged, 1, 'the cancelled producer callback is released without publishing')
  t.equal(completions, 1, 'only the synchronous cancellation settles the run')
  t.end()
})

const compilerDiagnostic = require('../src/app/tabs/testTab/compilerDiagnostic')
const diagnosticFile = 'tests/Parser_test.sol'
const diagnosticSource = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract T {\n  function malformed( }\n}\n'
const diagnosticPrefix = "\nimport 'remix_tests.sol';\n"

function diagnosticContext (source = diagnosticSource, compiled = diagnosticPrefix + source) {
  return { filename: diagnosticFile, source, sources: { [diagnosticFile]: { content: compiled } } }
}

function parserError (file = diagnosticFile, line = 6) {
  return {
    type: 'ParserError',
    severity: 'error',
    message: 'Expected type name',
    formattedMessage: `ParserError: Expected type name\n --> ${file}:${line}:23:\n  |\n${line} |   function malformed( }\n  |                       ^\n`
  }
}

test('Unit compiler diagnostics map only the observed root import insertion', function (t) {
  const error = parserError()
  const originalError = JSON.stringify(error)
  const context = diagnosticContext()
  const originalContext = JSON.stringify(context)
  const mapped = compilerDiagnostic(error, context)
  t.deepEqual(mapped.position, { file: diagnosticFile, line: 4, column: 23 }, 'modern error points to the original source line and column')
  t.equal(mapped.errorType, 'ParserError', 'modern renderer receives its error type')
  t.ok(mapped.message.includes(`${diagnosticFile}:4:23:`), 'the displayed location agrees with the original source')
  t.ok(mapped.message.includes('4 |   function malformed( }'), 'only the source gutter number is mapped')
  t.ok(mapped.message.includes('Expected type name'), 'compiler explanation remains verbatim')
  t.equal(JSON.stringify(error), originalError, 'original compiler error is not mutated')
  t.equal(JSON.stringify(context), originalContext, 'neither user snapshot nor compiler source is mutated')
  const legacy = compilerDiagnostic({ message: `${diagnosticFile}:6:23: ParserError: Expected type name` }, context)
  t.deepEqual(legacy.position, mapped.position, 'legacy file:line:column diagnostics use the same proven mapping')
  t.equal(legacy.message, `${diagnosticFile}:4:23: ParserError: Expected type name`, 'legacy explanation is preserved')
  const explicitSource = 'import "remix_tests.sol";\n' + diagnosticSource
  const explicit = compilerDiagnostic(parserError(diagnosticFile, 5), diagnosticContext(explicitSource, explicitSource))
  t.equal(explicit.position.line, 5, 'an explicit framework import has no synthetic offset')
  t.equal(explicit.message, parserError(diagnosticFile, 5).formattedMessage, 'explicit-import diagnostics remain byte-for-byte unchanged')
  const importedError = parserError('contracts/Broken.sol')
  const imported = compilerDiagnostic(importedError, context)
  t.equal(imported.position.line, 6, 'a real imported file is never shifted by the root prefix')
  t.equal(imported.message, importedError.formattedMessage, 'imported-file source and gutter are untouched')
  const unknown = compilerDiagnostic(error, diagnosticContext(diagnosticSource, '// unknown transform\n' + diagnosticSource))
  t.equal(unknown.message, error.formattedMessage, 'unknown transformations are not guessed')
  const changed = compilerDiagnostic(error, diagnosticContext(diagnosticSource, diagnosticPrefix + 'different content'))
  t.equal(changed.message, error.formattedMessage, 'a nonmatching source snapshot is not mapped')
  const noContext = compilerDiagnostic({ formattedMessage: error.formattedMessage })
  t.equal(noContext.errorType, 'ParserError', 'modern type can be recovered from a compiler-formatted header')
  t.equal(noContext.position.line, 6, 'missing run context does not imply an offset')
  const remoteFile = 'https://example.invalid/library.sol'
  t.equal(compilerDiagnostic(parserError(remoteFile), context).position.file, remoteFile, 'URL scheme colons remain part of the source path')
  t.end()
})

test('Unit compiler diagnostics keep unrelated secondary locations and payload numbers intact', function (t) {
  const error = parserError()
  error.formattedMessage = error.formattedMessage.replace('Expected type name', 'Expected type name, value 6 and contracts/Broken.sol:6:23: are payload') +
    'Note: related location\n --> contracts/Broken.sol:9:2:\n  |\n9 | code();\n  | ^\n'
  const mapped = compilerDiagnostic(error, diagnosticContext())
  t.ok(mapped.message.includes('value 6 and contracts/Broken.sol:6:23: are payload'), 'numbers and location-like explanation text are not rewritten')
  t.ok(mapped.message.includes('contracts/Broken.sol:9:2:\n  |\n9 | code();'), 'another file resets snippet mapping')
  t.deepEqual(mapped.position, { file: diagnosticFile, line: 4, column: 23 }, 'navigation uses the primary source location')
  t.end()
})

test('Interactive Unit runner retains its actual compiled source beside the immutable snapshot', async function (t) {
  const tab = new TestTab({}, {}, {}, { getCurrentCompilerConfig: () => ({ currentVersion: 'builtin' }) }, { event: { on () {} } }, {})
  let published
  tab.resultStatistics = {}
  tab.updateRunProgress = () => {}
  tab.updateFinalResult = (error, result, filename, context) => { published = { error, filename, context } }
  tab.loadTestRunner = async () => ({
    runTestSources: (sources, _config, _event, _summary, finish) => {
      sources[diagnosticFile].content = diagnosticPrefix + sources[diagnosticFile].content
      finish({ errors: [parserError()] })
    }
  })
  await new Promise(resolve => tab.runTest(diagnosticFile, resolve, diagnosticSource, tab.interactiveRunGeneration))
  t.equal(published.context.source, diagnosticSource, 'the original source survives runner mutation')
  t.equal(published.context.sources[diagnosticFile].content, diagnosticPrefix + diagnosticSource, 'finish receives the exact object supplied to the runner')
  t.equal(compilerDiagnostic(published.error.errors[0], published.context).position.line, 4, 'the real run boundary supplies enough evidence for mapping')
  t.end()
})

test('Unit compiler diagnostic navigation preserves an open session and waits for another file', async function (t) {
  let current = diagnosticFile
  let workspace = 'A'
  const actions = []
  let finishOpen
  const manager = {
    currentFile: () => current,
    currentWorkspace: () => workspace,
    mode: 'browser',
    editor: { gotoLine: (line, column) => actions.push(['goto', line, column]) },
    open: file => { actions.push(['open', file]); return new Promise(resolve => { finishOpen = resolve }) }
  }
  const tab = new TestTab(manager, {}, {}, {}, { event: { on () {} } }, {})
  let rendered
  tab.renderer.error = (message, output, options) => { rendered = { message, options } }
  tab.renderTestError(parserError(), diagnosticContext())
  t.equal(rendered.options.errorType, 'ParserError', 'actual TestTab passes the modern renderer discriminator')
  await rendered.options.click()
  t.deepEqual(actions, [['goto', 3, 23]], 'same-file click does not reopen or reset unsaved content/Undo')
  current = 'contracts/Other.sol'
  actions.length = 0
  const opening = rendered.options.click()
  t.deepEqual(actions, [['open', diagnosticFile]], 'navigation waits for asynchronous file opening')
  current = diagnosticFile
  finishOpen()
  await opening
  t.deepEqual(actions, [['open', diagnosticFile], ['goto', 3, 23]], 'cursor moves only after target file is active')
  current = 'contracts/Other.sol'
  actions.length = 0
  const superseded = rendered.options.click()
  finishOpen()
  await superseded
  t.deepEqual(actions, [['open', diagnosticFile]], 'a different current file after await is not moved')
  actions.length = 0
  const switchedWorkspace = rendered.options.click()
  current = diagnosticFile
  workspace = 'B'
  finishOpen()
  await switchedWorkspace
  t.deepEqual(actions, [['open', diagnosticFile]], 'a same-named file in a later workspace is not moved')
  current = 'contracts/Other.sol'
  actions.length = 0
  const switchedMode = rendered.options.click()
  current = diagnosticFile
  manager.mode = 'localhost'
  finishOpen()
  await switchedMode
  t.deepEqual(actions, [['open', diagnosticFile]], 'a same-named file in another provider mode is not moved')
  tab.renderTestError(new Error('Runner unavailable'), undefined, 'error')
  t.equal(rendered.message, 'Runner unavailable', 'noncompiler errors retain their original text')
  t.equal(rendered.options.click, undefined, 'locationless errors do not invent a navigation target')
  t.end()
})
