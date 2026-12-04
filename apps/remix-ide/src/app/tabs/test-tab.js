/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the MIT License.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { ViewPlugin } from '@remixproject/engine-web'
import { removeMultipleSlashes, removeTrailingSlashes } from '../../lib/helper'
import { BUILTIN_SOLC_VERSION, canUseWorker, urlFromVersion } from '@remix-project/remix-solidity'
const { html: yo, i18nText, bindAttribute } = require('../../../../../libs/remix-ui/i18n/dom')
const { helpTooltip } = require('../../../../../libs/remix-ui/helper-tooltip')
var async = require('async')
var tooltip = require('../ui/tooltip')
var Renderer = require('../ui/renderer')
var css = require('./styles/test-tab-styles')

// The AI tool runtime has a shorter queue timeout than the compiler's own
// worker watchdog. Bound one AI run (and each file) so a blocked worker or
// remote compiler returns a structured failure before the tool call expires;
// interactive runs have their own bound as well so a broken compiler cannot
// leave the Run/Stop controls stuck indefinitely.
const AI_TEST_RUN_TIMEOUT_MS = 90000
const AI_TEST_FILE_TIMEOUT_MS = 60000
const INTERACTIVE_TEST_FILE_TIMEOUT_MS = 90000

const workerCompilerVersion = (currentVersion) => currentVersion === 'builtin' ? BUILTIN_SOLC_VERSION : currentVersion

const TestTabLogic = require('./testTab/testTab')
const compilerDiagnostic = require('./testTab/compilerDiagnostic')
const formatCompilerImportError = require('../../../../../libs/remix-ui/solidity-compiler/src/lib/logic/import-diagnostic')

const profile = {
  name: 'solidityUnitTesting',
  displayName: 'Solidity unit testing',
  methods: ['testFromPath', 'testFromSource', 'aiRunTests'],
  events: [],
  icon: 'assets/img/unitTesting.webp',
  description: 'Fast tool to generate unit tests for your contracts',
  location: 'sidePanel',
  documentation: 'https://developers.tron.network/docs/tron-ide'
}

module.exports = class TestTab extends ViewPlugin {
  constructor (fileManager, offsetToLineColumnConverter, filePanel, compileTab, appManager, contentImport) {
    super(profile)
    this.compileTab = compileTab
    this.contentImport = contentImport
    this._view = { el: null }
    this.fileManager = fileManager
    this.filePanel = filePanel
    this.data = {}
    this.appManager = appManager
    this.renderer = new Renderer(this)
    this.hasBeenStopped = false
    this.runningTestsNumber = 0
    this.readyTestsNumber = 0
    this.areTestsRunning = false
    this.testRunPhase = ''
    this.testRunStartedAt = 0
    this.testRunElapsedTimer = null
    this.activeTestController = null
    this.activeTestTimeout = null
    this.interactiveRunGeneration = 0
    this.defaultPath = 'tests'
    this.offsetToLineColumnConverter = offsetToLineColumnConverter
    // filePanel can emit setWorkspace synchronously while this plugin is being
    // activated. The event subscription is installed before render creates the
    // path input and datalist, so queue refreshes until the complete view exists.
    // A second event received while an async refresh is running is drained in a
    // following pass instead of being lost or racing the first refresh.
    this._viewReady = false
    this._workspaceRefreshPending = false
    this._workspaceRefreshPromise = null
    this._dirListRequestId = 0
    this._testListRequestId = 0
    this._testDirectoryValid = false
    this._eventsListening = false
    // EventEmitter requires the exact same function reference for removal.
    // Keep stable handlers across deactivate/reactivate cycles so listeners do
    // not accumulate and issue concurrent refreshes against a later view.
    this._onNoFileSelected = () => this.updateForActiveFile()
    this._onCurrentFileChanged = (file) => this.updateForActiveFile(file)

    appManager.event.on('activate', (name) => {
      if (name === 'solidity') this.updateRunAction()
    })
    appManager.event.on('deactivate', (name) => {
      if (name === 'solidity') this.updateRunAction()
    })
  }

  onActivationInternal (rendering = false) {
    // ViewPlugin may retain the existing DOM across deactivate/reactivate. In
    // that lifecycle render() is not called again, so the cached input/list
    // become ready immediately and still need a fresh workspace refresh.
    this._viewReady = !rendering && Boolean(this._view.el && this.inputPath && this.uiPathList)
    this.testTabLogic = new TestTabLogic(this.fileManager)
    this.testTabLogic.setCurrentPath(this.defaultPath)
    this.listenToEvents()
    if (this._viewReady) this.requestWorkspaceRefresh()
  }

  onDeactivation () {
    this.abortActiveTestRun()
    this.stopRunProgressTimer()
    this._viewReady = false
    this._workspaceRefreshPending = false
    this._dirListRequestId++
    this._testListRequestId++
    this.off('filePanel', 'newTestFileCreated')
    this.off('filePanel', 'setWorkspace')
    this.fileManager.events.removeListener('noFileSelected', this._onNoFileSelected)
    this.fileManager.events.removeListener('currentFileChanged', this._onCurrentFileChanged)
    this._eventsListening = false
  }

  abortActiveTestRun () {
    if (this.activeTestController && !this.activeTestController.signal.aborted) this.activeTestController.abort()
  }

  listenToEvents () {
    if (this._eventsListening) return
    this._eventsListening = true
    this.on('filePanel', 'newTestFileCreated', () => this.updateForActiveFile())

    this.on('filePanel', 'setWorkspace', () => this.requestWorkspaceRefresh())

    // Both editor events refresh file-dependent actions without discarding a run.
    this.fileManager.events.on('noFileSelected', this._onNoFileSelected)

    this.fileManager.events.on('currentFileChanged', this._onCurrentFileChanged)
  }

  requestWorkspaceRefresh () {
    if (this.areTestsRunning) this.stopTests()
    this._workspaceRefreshPending = true
    if (!this._viewReady) return this._workspaceRefreshPromise || Promise.resolve()
    if (!this._workspaceRefreshPromise) {
      // Start on a microtask so the promise is assigned before drain begins.
      // Without this boundary, a synchronous setWorkspace raised by the first
      // refresh can observe a null promise and start a concurrent second drain.
      this._workspaceRefreshPromise = Promise.resolve()
        .then(() => this.drainWorkspaceRefresh())
        .catch((error) => console.error('[solidityUnitTesting] workspace refresh failed', error))
        .finally(() => {
          this._workspaceRefreshPromise = null
          // If the current pass failed after another setWorkspace event was
          // queued, start a fresh pass rather than stranding that update.
          if (this._viewReady && this._workspaceRefreshPending) this.requestWorkspaceRefresh()
        })
    }
    return this._workspaceRefreshPromise
  }

  async drainWorkspaceRefresh () {
    while (this._viewReady && this._workspaceRefreshPending) {
      this._workspaceRefreshPending = false
      this.testTabLogic.setCurrentPath(this.defaultPath)
      this.inputPath.value = this.defaultPath
      await this.updateDirList(this.defaultPath)
      if (!this._viewReady) return
      await this.updateForNewCurrent()
    }
  }

  async updateForActiveFile (file) {
    // Editor navigation is not a change of test scope. Keep results and the
    // user's selection until a new run, directory or workspace is chosen.
    if (!this._viewReady) return
    this.updateGenerateFileAction()
    if (this.areTestsRunning) return
    this.updateRunAction(file)
    const requestId = ++this._testListRequestId
    await this.testTabLogic.getTests((error, tests) => {
      if (requestId !== this._testListRequestId || !this._viewReady || this.areTestsRunning) return
      if (error) {
        this.showTestDirectoryReadError()
        return tooltip(error)
      }
      const previous = this.data.allTests || []
      if (JSON.stringify(previous) === JSON.stringify(tests)) return
      const selected = this.data.selectedTests || []
      this.data.selectedTests = tests.filter(test => selected.includes(test) || !previous.includes(test))
      this.data.allTests = tests
      this.updateTestFileList(tests)
    }).catch(error => {
      if (requestId === this._testListRequestId && this._viewReady && !this.areTestsRunning) this.showTestDirectoryReadError()
      console.debug('[unitTesting] could not refresh test files', error)
    })
  }

  async updateForNewCurrent (file) {
    this._testDirectoryValid = false
    const requestId = ++this._testListRequestId
    this.data.allTests = []
    this.data.selectedTests = []
    this.updateTestFileList()
    this.clearResults()
    this.updateGenerateFileAction()
    if (!this.areTestsRunning) this.updateRunAction(file)
    let readError = false
    try {
      await this.testTabLogic.getTests((error, tests) => {
        if (requestId !== this._testListRequestId || !this._viewReady) return
        if (error) {
          readError = true
          this.showTestDirectoryReadError()
          return tooltip(error)
        }
        this.data.allTests = tests
        this.data.selectedTests = [...this.data.allTests]
        this.updateTestFileList(tests)
        if (!this.testsOutput) return // eslint-disable-line
      })
      // File-list refreshes may overlap editor navigation; validate the current
      // input independently so an empty workspace still enables Create.
      if (this._viewReady && !readError) await this.handleTestDirInput({})
    } catch (e) {
      if (requestId === this._testListRequestId && this._viewReady) this.showTestDirectoryReadError()
      console.log(e)
    }
  }

  showTestDirectoryReadError () {
    this._testDirectoryValid = false
    this.data.allTests = []
    this.data.selectedTests = []
    this.updateTestFileList()
    this.createTestFolder.disabled = true
    this.updateGenerateFileAction()
    this.inputPath.setAttribute('aria-invalid', 'true')
    this.directoryError.replaceChildren(i18nText('Could not read this directory. Check the path and try again.'))
  }

  createSingleTest (testFile) {
    return yo`
      <div class="d-flex align-items-center py-1">
        <input class="singleTest" id="singleTest${testFile}" onchange=${(e) => this.toggleCheckbox(e.target.checked, testFile)} type="checkbox" checked=${this.data.selectedTests?.includes(testFile)}>
        <label class="singleTestLabel text-nowrap pl-2 mb-0" for="singleTest${testFile}">${testFile}</label>
      </div>
    `
  }

  listTests () {
    if (!this.data.allTests || !this.data.allTests.length) return []
    return this.data.allTests.map(
      testFile => this.createSingleTest(testFile)
    )
  }

  toggleCheckbox (eChecked, test) {
    if (!this.data.selectedTests) {
      this.data.selectedTests = this._view.el.querySelectorAll('.singleTest:checked')
    }
    let selectedTests = this.data.selectedTests
    selectedTests = eChecked ? [...new Set([...selectedTests, test])] : selectedTests.filter(el => el !== test)
    this.data.selectedTests = selectedTests
    const checkAll = this._view.el.querySelector('[id="checkAllTests"]')
    const runBtn = document.getElementById('runTestsTabRunAction')

    checkAll.checked = selectedTests.length === this.data.allTests.length
    checkAll.indeterminate = selectedTests.length > 0 && !checkAll.checked
    if (!this.areTestsRunning && selectedTests.length && this.appManager.isActive('solidity')) {
      runBtn.removeAttribute('disabled')
    } else {
      runBtn.setAttribute('disabled', 'disabled')
    }
  }

  checkAll (event) {
    const checkBoxes = this._view.el.querySelectorAll('.singleTest')
    const checked = event.target.checked
    const checkboxesLabels = this._view.el.querySelectorAll('.singleTestLabel')
    // checks/unchecks all
    for (let i = 0; i < checkBoxes.length; i++) {
      checkBoxes[i].checked = checked
      this.toggleCheckbox(checked, checkboxesLabels[i].innerText)
    }
  }

  async discardHighlight () {
    await this.call('editor', 'discardHighlight')
  }

  async highlightLocation (location, runningTests, fileName) {
    if (location) {
      var split = location.split(':')
      var file = split[2]
      location = {
        start: parseInt(split[0]),
        length: parseInt(split[1])
      }
      location = this.offsetToLineColumnConverter.offsetToLineColumnWithContent(
        location,
        parseInt(file),
        runningTests[fileName].content
      )
      await this.call('editor', 'discardHighlight')
      await this.call('editor', 'highlight', location, fileName)
    }
  }

  activateResultFromKeyboard (event) {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.currentTarget.click()
  }

  testCallback (result, runningTests) {
    this.updateRunProgress('Running assertions…')
    this.testsOutput.hidden = false
    if (result.type === 'contract') {
      this.testSuite = result.value
      this.rawFileName = result.filename
      this.runningTestFileName = this.cleanFileName(this.rawFileName, this.testSuite)
      this.suiteHeaderSequence = (this.suiteHeaderSequence || 0) + 1
      if (this.testsOutput.querySelector(`#${this.runningTestFileName}`)) this.runningTestFileName += `-run-${this.suiteHeaderSequence}`
      if (!this.suiteTestCounts) this.suiteTestCounts = new Map()
      this.suiteTestCounts.set(this.runningTestFileName, 0)
      this.outputHeader = yo`
        <div id="${this.runningTestFileName}" data-id="testTabSolidityUnitTestsOutputheader" class="pt-1">
          <span class="font-weight-bold">${this.testSuite} (${this.rawFileName})</span>
        </div>
      `
      this.testsOutput.appendChild(this.outputHeader)
      if (!this.testSuites) this.testSuites = []
      this.testSuites.push({ name: this.testSuite, filename: this.rawFileName, id: this.runningTestFileName, header: this.outputHeader })
    } else if (result.type === 'testPass') {
      this.suiteTestCounts.set(this.runningTestFileName, (this.suiteTestCounts.get(this.runningTestFileName) || 0) + 1)
      this.testsOutput.appendChild(yo`
        <div
          data-id="testTabSolidityUnitTestsOutputLog"
          role="button" tabindex="0"
          onkeydown=${(event) => this.activateResultFromKeyboard(event)}
          class="${css.testPass} ${css.testLog} bg-light mb-2 text-success border-0"
          onclick=${() => this.discardHighlight()}
        >
          ✓ ${result.value}
        </div>
      `)
    } else if (result.type === 'testFailure') {
      this.suiteTestCounts.set(this.runningTestFileName, (this.suiteTestCounts.get(this.runningTestFileName) || 0) + 1)
      if (!result.assertMethod) {
        this.testsOutput.appendChild(yo`
        <div
          class="bg-light mb-2 ${css.testFailure} ${css.testLog} d-flex flex-column text-danger border-0"
          id="UTContext${result.context}"
          role="button" tabindex="0"
          onkeydown=${(event) => this.activateResultFromKeyboard(event)}
          onclick=${() => this.highlightLocation(result.location, runningTests, result.filename)}
        >
          <span> ✘ ${result.value}</span>
          <span class="text-dark">${i18nText('Error Message:')}</span>
          <span class="pb-2 text-break">"${result.errMsg}"</span>
        </div>
      `)
      } else {
        const preposition = result.assertMethod === 'equal' || result.assertMethod === 'notEqual' ? 'to' : ''
        const method = result.assertMethod === 'ok' ? '' : result.assertMethod
        const expected = result.assertMethod === 'ok' ? '\'true\'' : result.expected
        this.testsOutput.appendChild(yo`
          <div
            class="bg-light mb-2 ${css.testFailure} ${css.testLog} d-flex flex-column text-danger border-0"
            id="UTContext${result.context}"
            role="button" tabindex="0"
            onkeydown=${(event) => this.activateResultFromKeyboard(event)}
            onclick=${() => this.highlightLocation(result.location, runningTests, result.filename)}
          >
            <span> ✘ ${result.value}</span>
            <span class="text-dark">${i18nText('Error Message:')}</span>
            <span class="pb-2 text-break">"${result.errMsg}"</span>
            <span class="text-dark">${i18nText('Assertion:')}</span>
            <div class="d-flex flex-wrap">
              <span>${i18nText('Expected value should be')}</span>
              <div class="mx-1 font-weight-bold">${method}</div>
              <div>${preposition} ${expected}</div>
            </div>
            <span class="text-dark">${i18nText('Received value:')}</span>
            <span>${result.returned}</span>
            <span class="text-dark text-sm pb-2">${i18nText('Skipping the remaining tests of the function.')}</span>
          </div>
        `)
      }
    }
  }

  resultsCallback (_err, result, cb) {
    // total stats for the test
    // result.passingNum
    // result.failureNum
    // result.timePassed
    cb()
  }

  cleanFileName (fileName, testSuite) {
    // Encode the full pair, not a lossy slash/dot replacement. The result is
    // also safe as a CSS identifier for Unicode paths and punctuation.
    return 'suite-' + Array.from(JSON.stringify([fileName, testSuite])).map(char => char.codePointAt(0).toString(16)).join('-')
  }

  setHeader (status, suite) {
    // Finalization must use the suite that produced this header, not the last
    // contract event's mutable display state. Keep the default for run errors.
    const name = suite ? suite.name : this.testSuite
    const filename = suite ? suite.filename : this.rawFileName
    const id = suite ? suite.id : this.runningTestFileName
    const header = suite ? suite.header : this.outputHeader
    if (status === 'empty') {
      header && yo.update(header, yo`
        <div id="${id}" data-id="testTabSolidityUnitTestsOutputheader" class="pt-1">
          <span class="alert-warning d-inline-block mb-1 mr-1 p-1">${i18nText('No tests found')}</span>
          <span class="font-weight-bold">${name} (${filename})</span>
        </div>
      `)
      return
    }
    if (status) {
      const label = yo`
        <div
          class="alert-success d-inline-block mb-1 mr-1 p-1 passed_${id}"
          data-i18n-title="All contract tests passed" title="All contract tests passed"
        > ${i18nText('PASS')} </div>
      `

      header && yo.update(header, yo`
        <div id="${id}" data-id="testTabSolidityUnitTestsOutputheader" class="pt-1">
          ${label} <span class="font-weight-bold">${name} (${filename})</span>
        </div>
      `)
    } else {
      const label = yo`
        <div
          class="alert-danger d-inline-block mb-1 mr-1 p-1 failed_${id}"
          data-i18n-title="At least one contract test failed" title="At least one contract test failed"
        > ${i18nText('FAIL')} </div>
      `

      header && yo.update(header, yo`
        <div id="${id}"  data-id="testTabSolidityUnitTestsOutputheader" class="pt-1">
          ${label} <span class="font-weight-bold">${name} (${filename})</span>
        </div>
      `)
    }
  }

  renderTestError (error, context, type = error.severity) {
    const diagnostic = compilerDiagnostic(error, context)
    const options = { type, errorType: diagnostic.errorType }
    if (diagnostic.position) {
      const { file, line, column } = diagnostic.position
      options.click = async () => {
        const workspace = this.fileManager.currentWorkspace()
        const mode = this.fileManager.mode
        try {
          // An already-open source can have unsaved edits and Undo history.
          if (this.fileManager.currentFile() !== file) await this.fileManager.open(file)
          if (this.fileManager.currentWorkspace() === workspace && this.fileManager.mode === mode && this.fileManager.currentFile() === file) {
            this.fileManager.editor.gotoLine(line - 1, column)
          }
        } catch (error) { tooltip(error.message || String(error)) }
      }
    }
    this.renderer.error(diagnostic.message, this.testsOutput, options)
  }

  updateFinalResult (_errors, result, filename, diagnosticContext) {
    ++this.readyTestsNumber
    this.testsOutput.hidden = false
    if (!result && (_errors && (_errors.errors || (Array.isArray(_errors) && (_errors[0].message || _errors[0].formattedMessage))))) {
      this.testCallback({ type: 'contract', filename })
      this.setHeader(false)
    }
    if (_errors && _errors.errors) {
      _errors.errors.forEach((err) => this.renderTestError(err, diagnosticContext))
    } else if (_errors && Array.isArray(_errors) && (_errors[0].message || _errors[0].formattedMessage)) {
      _errors.forEach((err) => this.renderTestError(err, diagnosticContext))
    } else if (_errors && !_errors.errors && !Array.isArray(_errors)) {
      // To track error like this: https://github.com/ethereum/remix/pull/1438
      this.renderTestError(_errors, diagnosticContext, 'error')
    }
    yo.update(this.resultStatistics, this.createResultLabel())
    if (result) {
      const totalTime = parseFloat(result.totalTime).toFixed(2)

      if (result.totalPassing > 0 && result.totalFailing > 0) {
        this.testsOutput.appendChild(yo`
          <div class="d-flex alert-secondary mb-3 p-3 flex-column">
            <span class="font-weight-bold">${i18nText('Result for {file}', { file: filename })}</span>
            <span class="text-success">${i18nText('Passing: {count}', { count: result.totalPassing })}</span>
            <span class="text-danger">${i18nText('Failing: {count}', { count: result.totalFailing })}</span>
            <span>${i18nText('Total time: {seconds}s', { seconds: totalTime })}</span>
          </div>
        `)
      } else if (result.totalPassing > 0 && result.totalFailing <= 0) {
        this.testsOutput.appendChild(yo`
          <div class="d-flex alert-secondary mb-3 p-3 flex-column">
            <span class="font-weight-bold">${i18nText('Result for {file}', { file: filename })}</span>
            <span class="text-success">${i18nText('Passing: {count}', { count: result.totalPassing })}</span>
            <span>${i18nText('Total time: {seconds}s', { seconds: totalTime })}</span>
          </div>
        `)
      } else if (result.totalPassing <= 0 && result.totalFailing > 0) {
        this.testsOutput.appendChild(yo`
          <div class="d-flex alert-secondary mb-3 p-3 flex-column">
            <span class="font-weight-bold">${i18nText('Result for {file}', { file: filename })}</span>
            <span class="text-danger">${i18nText('Failing: {count}', { count: result.totalFailing })}</span>
            <span>${i18nText('Total time: {seconds}s', { seconds: totalTime })}</span>
          </div>
        `)
      }
      // One selected root can execute imported suites too. Finalize only this
      // invocation's headers, preserving both source identity and occurrence.
      ;(this.testSuites || []).forEach(suite => {
        const failed = (result.errors || []).some(error => error.context === suite.name && (error.filename || filename) === suite.filename)
        this.setHeader(failed ? false : (this.suiteTestCounts?.get(suite.id) > 0 ? true : 'empty'), suite)
      })
      this.testsOutput.appendChild(yo`
        <div>
          <p class="text-info mb-2 border-top m-0"></p>
        </div>
      `)
    }
    this.testSuites = []
    if (this.hasBeenStopped && (this.readyTestsNumber !== this.runningTestsNumber)) {
      // if all tests has been through before stopping no need to print this.
      this.testsExecutionStopped.hidden = false
    }
    if (_errors) this.testsExecutionStoppedError.hidden = false
    if (_errors || this.hasBeenStopped || this.readyTestsNumber === this.runningTestsNumber) {
      // All tests are ready or the operation has been canceled or there was a compilation error in one of the test files.
      this.stopRunProgressTimer()
      this.testRunPhase = this.hasBeenStopped ? 'Stopped' : (_errors ? 'Stopped with errors' : 'Completed')
      this.areTestsRunning = false
      yo.update(this.resultStatistics, this.createResultLabel())
      const stopBtn = document.getElementById('runTestsTabStopAction')
      stopBtn.setAttribute('disabled', 'disabled')
      const stopBtnLabel = document.getElementById('runTestsTabStopActionLabel')
      stopBtnLabel.replaceChildren(i18nText('Stop'))
      if (this.data.selectedTests.length !== 0) {
        const runBtn = document.getElementById('runTestsTabRunAction')
        runBtn.removeAttribute('disabled')
      }
    }
  }

  async testFromPath (path, options = {}) {
    let fileContent
    try { fileContent = await this.fileManager.readFile(path) } catch (error) { options.captureSource?.(path); throw error }
    return this.testFromSource(fileContent, path, options)
  }

  // Programmatic test run for the AI assistant. `path` is an optional single
  // *_test.sol file or a directory of them; it defaults to the `tests` folder.
  // Each file runs through the same remix-tests pipeline the panel's Run button
  // uses (compile + deploy on the JS VM + assert), and the per-file results are
  // aggregated into one pass/fail summary the model can report and act on.
  async aiRunTests ({ path } = {}) {
    const { createSourceEvidence } = await import('../../../../../libs/remix-code-reader/src/services/aiSourceEvidence.cjs')
    const evidence = createSourceEvidence()
    if (!this.testTabLogic) this.testTabLogic = new TestTabLogic(this.fileManager)
    const target = (path && String(path).trim()) || this.defaultPath

    let files = []
    const isTestFile = (p) => /_test\.sol$/.test(p)
    if (await this.fileManager.exists(target)) {
      if (await this.fileManager.isDirectory(target)) {
        let entries = []
        try { entries = await this.fileManager.readdir(target) } catch (e) { entries = [] }
        files = Object.keys(entries || {}).filter(isTestFile)
      } else if (isTestFile(target)) {
        files = [target]
      } else {
        return evidence.finish({ ok: false, message: `"${target}" is not a Solidity test file — test files end in _test.sol.` }, true)
      }
    } else {
      return evidence.finish({ ok: false, message: `Path "${target}" was not found in the workspace.` }, true)
    }
    if (!files.length) {
      return evidence.finish({ ok: false, message: `No _test.sol files found in "${target}". Create tests (they end in _test.sol) or point run_tests at a specific file.` }, true)
    }

    let totalPassing = 0
    let totalFailing = 0
    const failures = []
    const compileErrors = []
    const isWorkerBootstrapFailure = message => {
      message = String(message && (message.message || message.value || message))
      return !message.includes('Unable to import source:') && /importScripts|worker/i.test(message)
    }
    const deadline = Date.now() + AI_TEST_RUN_TIMEOUT_MS
    for (const file of files) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        compileErrors.push({ file, message: `AI test run timed out after ${Math.ceil(AI_TEST_RUN_TIMEOUT_MS / 1000)}s.` })
        continue
      }
      const timeoutMs = Math.min(AI_TEST_FILE_TIMEOUT_MS, remaining)
      let result
      try {
        result = await this.testFromPath(file, { timeoutMs, captureSource: evidence.capture })
        // Some browser/dev-server combinations can create the compiler worker
        // but fail its importScripts(blob:...) bootstrap. A worker bootstrap
        // error is deterministic and local; retry this file once on the main
        // thread instead of reporting a misleading 0/0 test run.
        const workerBootstrapFailed = (result.errors || []).some(isWorkerBootstrapFailure)
        if (workerBootstrapFailed && Date.now() < deadline) {
          result = await this.testFromPath(file, { usingWorker: false, timeoutMs: Math.min(AI_TEST_FILE_TIMEOUT_MS, deadline - Date.now()), captureSource: evidence.capture })
        }
      } catch (e) {
        const message = (e && (e.message || String(e))) || 'test run failed'
        const timedOut = e && e.code === 'AI_TEST_TIMEOUT'
        // remix-tests may reject before returning a result when the worker
        // bootstrap itself fails. Retry that one file on the main thread;
        // unrelated compile/deploy failures remain ordinary compileErrors.
        if (!timedOut && isWorkerBootstrapFailure(message) && Date.now() < deadline) {
          try {
            result = await this.testFromPath(file, { usingWorker: false, timeoutMs: Math.min(AI_TEST_FILE_TIMEOUT_MS, deadline - Date.now()), captureSource: evidence.capture })
          } catch (fallbackError) {
            compileErrors.push({ file, message: (fallbackError && (fallbackError.message || String(fallbackError))) || message })
            continue
          }
        } else {
          // A compile/deploy failure rejects the whole file — surface it
          // instead of throwing so the other files still run and the model
          // sees the cause.
          compileErrors.push({ file, message })
          if (timedOut) break
          continue
        }
      }
      totalPassing += result.totalPassing || 0
      totalFailing += result.totalFailing || 0
      for (const err of (result.errors || [])) {
        failures.push({ file, test: err.context || '', message: err.message || String(err.value || '') })
      }
    }

    return evidence.finish({
      ok: totalFailing === 0 && compileErrors.length === 0,
      files: files.length,
      totalPassing,
      totalFailing,
      failures,
      compileErrors
    })
  }

  loadTestRunner () {
    return import(/* webpackChunkName: "solidity-test-runner" */ '@remix-project/remix-tests')
  }

  /*
    Test is not associated with the UI
  */
  testFromSource (content, path = 'browser/unit_test.sol', options = {}) {
    return new Promise((resolve, reject) => {
      const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 0
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      const signal = controller ? controller.signal : undefined
      let settled = false
      let timer
      const settle = (handler, value) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        handler(value)
      }
      if (timeoutMs) {
        timer = setTimeout(() => {
          const error = new Error(`Solidity test run timed out after ${Math.ceil(timeoutMs / 1000)}s.`)
          error.code = 'AI_TEST_TIMEOUT'
          settle(reject, error)
          if (controller) controller.abort()
        }, timeoutMs)
      }
      this.loadTestRunner().then((remixTests) => {
        if (settled) return
        const runningTest = {}
        runningTest[path] = { content }
        options.captureSource?.(path, content)
        const { currentVersion, evmVersion, optimize, runs } = this.compileTab.getCurrentCompilerConfig()
        const currentCompilerUrl = urlFromVersion(currentVersion)
        const compilerConfig = {
          currentCompilerUrl,
          evmVersion,
          optimize,
          usingWorker: options.usingWorker === undefined ? canUseWorker(workerCompilerVersion(currentVersion)) : options.usingWorker,
          runs
        }
        remixTests.runTestSources(runningTest, compilerConfig, () => {}, () => {}, (error, result) => {
          if (error) return settle(reject, error)
          settle(resolve, result)
        }, (url, cb) => {
          return this.contentImport.resolveAndSave(url).then((result) => { options.captureSource?.(url, result); cb(null, result) }).catch(async (error) => {
            let missing = false
            try { missing = !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(url) && await this.fileManager.exists(url) === false } catch (_) {}
            if (missing) {
              // No source bytes were consumed. Return an authored absence
              // reason, never an unverified transport/provider error body.
              cb(formatCompilerImportError(url, new Error('Source file was not found in the workspace.'), false))
            } else {
              options.captureSource?.(url)
              cb(formatCompilerImportError(url, error, false))
            }
          })
        }, { signal })
      }).catch((error) => {
        options.captureSource?.(path)
        settle(reject, error)
        if (controller) controller.abort()
      })
    })
  }

  runTest (testFilePath, callback, sourceSnapshot, generation) {
    if (this.hasBeenStopped) {
      this.updateFinalResult()
      return
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const signal = controller ? controller.signal : undefined
    let settled = false
    let timedOut = false
    let diagnosticContext
    const isCurrentRun = () => generation === undefined || generation === this.interactiveRunGeneration
    const finish = (error, result) => {
      if (settled) return
      settled = true
      if (signal) signal.removeEventListener('abort', onAbort)
      if (this.activeTestTimeout) clearTimeout(this.activeTestTimeout)
      this.activeTestTimeout = null
      if (this.activeTestController === controller) this.activeTestController = null
      let finalError = error
      if (timedOut) {
        finalError = new Error(`Solidity test run timed out after ${Math.ceil(INTERACTIVE_TEST_FILE_TIMEOUT_MS / 1000)}s.`)
        finalError.code = 'UI_TEST_TIMEOUT'
      } else if (this.hasBeenStopped && finalError && finalError.code === 'AI_TEST_ABORTED') {
        finalError = null
      }
      if (isCurrentRun()) this.updateFinalResult(finalError, result, testFilePath, diagnosticContext)
      callback(finalError)
    }
    // Stop and the timeout must also settle while the runner chunk is loading.
    const onAbort = () => {
      const error = new Error('Solidity test run was cancelled.')
      error.code = 'AI_TEST_ABORTED'
      finish(error)
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    this.activeTestController = controller
    this.updateRunProgress('Compiling and preparing {file}…', { file: testFilePath })
    this.activeTestTimeout = setTimeout(() => {
      timedOut = true
      if (controller) controller.abort()
      else finish(new Error('Solidity test run timed out.'))
    }, INTERACTIVE_TEST_FILE_TIMEOUT_MS)
    this.resultStatistics.hidden = false
    Promise.all([
      this.loadTestRunner(),
      sourceSnapshot === undefined ? this.fileManager.readFile(testFilePath) : sourceSnapshot
    ]).then(([remixTests, content]) => {
      if (settled || !isCurrentRun()) return
      const runningTests = {}
      runningTests[testFilePath] = { content }
      diagnosticContext = { filename: testFilePath, source: content, sources: runningTests }
      const { currentVersion, evmVersion, optimize, runs } = this.compileTab.getCurrentCompilerConfig()
      const currentCompilerUrl = urlFromVersion(currentVersion)
      const compilerConfig = {
        currentCompilerUrl,
        evmVersion,
        optimize,
        usingWorker: canUseWorker(workerCompilerVersion(currentVersion)),
        runs
      }
      remixTests.runTestSources(
        runningTests,
        compilerConfig,
        (result) => { if (!settled && isCurrentRun()) this.testCallback(result, runningTests) },
        (_err, result, cb) => {
          if (!settled && isCurrentRun()) this.resultsCallback(_err, result, cb)
          else cb()
        },
        finish, (url, cb) => {
          return this.contentImport.resolveAndSave(url).then((result) => cb(null, result)).catch((error) => cb(formatCompilerImportError(url, error)))
        }, { signal }
      )
    }).catch((error) => {
      finish(error)
    })
  }

  async handleCreateFolder () {
    this.inputPath.value = this.trimTestDirInput(this.inputPath.value)
    let path = removeMultipleSlashes(this.inputPath.value)
    if (path !== '/') path = removeTrailingSlashes(path)
    if (!path) path = this.defaultPath
    this.inputPath.value = path
    try {
      await this.testTabLogic.generateTestFolder(path)
      if (this.inputPath.value !== path) return
      if (await this.handleEnter()) this.uiPathList.appendChild(yo`<option>${path}</option>`)
    } catch (error) { tooltip(error.message || String(error)) }
  }

  clearResults () {
    yo.update(this.resultStatistics, yo`<span></span>`)
    this.call('editor', 'clearAnnotations')
    this.testsOutput.innerHTML = ''
    this.testsOutput.hidden = true
    this.testsExecutionStopped.hidden = true
    this.testsExecutionStoppedError.hidden = true
    // Drop pending suite descriptors and occurrence state on test-scope changes
    // and at the start of a new run; prior headers must not leak into this run.
    this.testSuites = []
    this.suiteHeaderSequence = 0
    this.suiteTestCounts = new Map()
  }

  async runTests () {
    if (this.areTestsRunning) return
    const tests = [...(this.data.selectedTests || [])]
    if (!tests.length) return
    const generation = ++this.interactiveRunGeneration
    this.areTestsRunning = true
    this.hasBeenStopped = false
    this.readyTestsNumber = 0
    this.runningTestsNumber = this.data.selectedTests.length
    const stopBtn = document.getElementById('runTestsTabStopAction')
    stopBtn.removeAttribute('disabled')
    const runBtn = document.getElementById('runTestsTabRunAction')
    runBtn.setAttribute('disabled', 'disabled')
    this.clearResults()
    this.startRunProgressTimer()
    yo.update(this.resultStatistics, this.createResultLabel())
    if (!tests || !tests.length) {
      this.areTestsRunning = false
      this.stopRunProgressTimer()
      return
    }
    this.resultStatistics.hidden = tests.length === 0
    try {
      // Flush the active buffer before capturing ALL selected test sources.
      // A run owns this immutable snapshot, never a later autosave version.
      await this.fileManager.saveCurrentFileChecked()
      if (generation !== this.interactiveRunGeneration) return
      if (this.hasBeenStopped) { this.updateFinalResult(); return }
      const snapshots = new Map()
      for (const file of tests) {
        snapshots.set(file, await this.fileManager.readFile(file))
        if (generation !== this.interactiveRunGeneration) return
        if (this.hasBeenStopped) { this.updateFinalResult(); return }
      }
      async.eachOfSeries(tests, (value, key, callback) => {
        if (generation !== this.interactiveRunGeneration || this.hasBeenStopped) return callback()
        this.runTest(value, callback, snapshots.get(value), generation)
      })
    } catch (error) {
      if (generation !== this.interactiveRunGeneration) return
      tooltip(error.message || String(error))
      this.updateFinalResult(error)
    }
  }

  stopTests () {
    // A fast cached run can finish between pointer-down and the click handler.
    // Ignore that stale click instead of replacing the already-reset controls
    // with a permanent "Stopping" state when there is no active run to abort.
    if (!this.areTestsRunning) return
    this.hasBeenStopped = true
    this.testsExecutionStopped.hidden = false
    const stopBtnLabel = document.getElementById('runTestsTabStopActionLabel')
    stopBtnLabel.replaceChildren(i18nText('Stopping'))
    const stopBtn = document.getElementById('runTestsTabStopAction')
    stopBtn.setAttribute('disabled', 'disabled')
    const runBtn = document.getElementById('runTestsTabRunAction')
    runBtn.setAttribute('disabled', 'disabled')
    // Abort last: AbortController listeners run synchronously and the final
    // callback restores Run/Stop. Updating "Stopping" after abort would
    // overwrite that restored state and strand both controls disabled.
    this.abortActiveTestRun()
    // Saving/snapshotting happens before a per-file AbortController exists.
    // Stop the test UI immediately without cancelling the user's durable save.
    // Its eventual resolution must not start tests or affect a newer run.
    if (this.areTestsRunning) this.updateFinalResult()
    this.interactiveRunGeneration++
  }

  updateGenerateFileAction () {
    const el = yo`
      <button
        class="btn border w-50"
        data-id="testTabGenerateTestFile"
        disabled=${!this._testDirectoryValid}
        data-i18n-title="Generate sample test file." title="Generate sample test file."
        onclick=${async () => { if (await this.handleEnter()) this.testTabLogic.generateTestFile() }}
      > ${i18nText('Generate sample')} </button>
    `
    if (!this.generateFileActionElement) {
      this.generateFileActionElement = el
    } else {
      yo.update(this.generateFileActionElement, el)
    }
    return this.generateFileActionElement
  }

  updateRunAction (currentFile) {
    const el = yo`
      <button id="runTestsTabRunAction" data-i18n-title="Run tests" title="Run tests" data-id="testTabRunTestsTabRunAction" class="w-50 btn btn-primary" onclick="${() => this.runTests()}">
        <span class="fas fa-play ml-2"></span>
        <label class="${css.labelOnBtn} btn btn-primary p-1 ml-2 m-0">${i18nText('Run')}</label>
      </button>
    `
    const isSolidityActive = this.appManager.isActive('solidity')
    if (!isSolidityActive || !this.data.selectedTests?.length || this.areTestsRunning) {
      el.setAttribute('disabled', 'disabled')
      const reason = !isSolidityActive ? 'The "Solidity Plugin" should be activated'
        : this.areTestsRunning ? 'Running assertions…' : 'No test file selected'
      el.setAttribute('data-i18n-title', reason)
      bindAttribute(el, 'title', reason)
    }
    if (!this.runActionElement) {
      this.runActionElement = el
    } else {
      yo.update(this.runActionElement, el)
    }
    return this.runActionElement
  }

  updateStopAction () {
    return yo`
      <button id="runTestsTabStopAction" data-id="testTabRunTestsTabStopAction" class="w-50 pl-2 ml-2 btn btn-secondary" disabled="disabled" data-i18n-title="Stop running tests" title="Stop running tests" onclick=${() => this.stopTests()}">
        <span class="fas fa-stop ml-2"></span>
        <label class="${css.labelOnBtn} btn btn-secondary p-1 ml-2 m-0" id="runTestsTabStopActionLabel">${i18nText('Stop')}</label>
      </button>
    `
  }

  updateTestFileList (tests) {
    const testsMessage = (tests && tests.length ? this.listTests() : i18nText('No test file available'))
    const el = yo`<div class="${css.testList} py-2 mt-0 border-bottom">${testsMessage}</div>`
    if (!this.testFilesListElement) {
      this.testFilesListElement = el
    } else {
      yo.update(this.testFilesListElement, el)
    }
    this.updateRunAction()
    const checkAll = this._view.el?.querySelector('[id="checkAllTests"]')
    if (checkAll) {
      const count = this.data.selectedTests?.length || 0
      checkAll.checked = count > 0 && count === this.data.allTests.length
      checkAll.indeterminate = count > 0 && !checkAll.checked
    }
    return this.testFilesListElement
  }

  selectAll () {
    return yo`
      <div class="d-flex align-items-center mx-3 pb-2 mt-2 border-bottom">
        <input id="checkAllTests"
          type="checkbox"
          data-id="testTabCheckAllTests"
          onclick="${(event) => { this.checkAll(event) }}"
          checked="true"
        >
        <label class="text-nowrap pl-2 mb-0" for="checkAllTests"> ${i18nText('Select all')} </label>
      </div>
    `
  }

  infoButton () {
    return yo`
      <a class="btn border text-decoration-none pr-0 d-flex w-50 ml-2" data-i18n-title="Check out documentation." title="Check out documentation." target="_blank" rel="noopener noreferrer" href="https://remix-ide.readthedocs.io/en/latest/unittesting.html#test-directory">
        <label class="btn p-1 ml-2 m-0">${i18nText('How to use...')}</label>
      </a>
    `
  }

  createResultLabel () {
    if (!this.data.selectedTests) return yo`<span></span>`
    const ready = this.readyTestsNumber ? `${this.readyTestsNumber}` : '0'
    const elapsed = this.testRunStartedAt ? Math.max(0, Math.floor((Date.now() - this.testRunStartedAt) / 1000)) : 0
    const detail = this.testRunPhase ? yo`<span> · ${i18nText(this.testRunPhase, this.testRunPhaseValues)}${this.areTestsRunning ? ` (${elapsed}s)` : ''}</span>` : ''
    return yo`<span class='text-info h6' data-id="testTabRunProgress">${i18nText('Progress: {ready} finished (of {total})', { ready, total: this.runningTestsNumber })}${detail}</span>`
  }

  updateRunProgress (phase, values = {}) {
    this.testRunPhase = phase
    this.testRunPhaseValues = values
    if (this.resultStatistics) yo.update(this.resultStatistics, this.createResultLabel())
  }

  startRunProgressTimer () {
    this.stopRunProgressTimer()
    this.testRunStartedAt = Date.now()
    this.testRunPhase = 'Preparing test runner…'
    this.testRunElapsedTimer = setInterval(() => {
      if (this.areTestsRunning && this.resultStatistics) yo.update(this.resultStatistics, this.createResultLabel())
    }, 1000)
  }

  stopRunProgressTimer () {
    if (this.testRunElapsedTimer) clearInterval(this.testRunElapsedTimer)
    this.testRunElapsedTimer = null
  }

  async updateDirList (path) {
    const requestId = ++this._dirListRequestId
    const target = this.uiPathList
    for (const o of target.querySelectorAll('option')) o.remove()
    let options
    try { options = await this.testTabLogic.dirList(path) } catch (error) {
      // Suggestions are optional. In particular, this must not stop a
      // workspace refresh before it clears the previous test scope.
      console.debug('[unitTesting] directory suggestions unavailable', error)
      return
    }
    // A later workspace/path refresh owns the list now. Discard this result so
    // a slow response from the previous workspace cannot append stale options.
    if (requestId !== this._dirListRequestId || target !== this.uiPathList) return
    options.forEach((path) => target.appendChild(yo`<option>${path}</option>`))
  }

  trimTestDirInput (input) {
    const path = input.split('/').map(e => e.trim()).join('/')
    return /^\/+$/.test(path) ? '/' : path.replace(/^\/+/, '')
  }

  pathAdded (text) {
    for (const option of this.uiPathList.querySelectorAll('option')) {
      if (option.innerHTML === text) return true
    }
    return false
  }

  async handleTestDirInput (e) {
    const original = this.inputPath.value
    let path = removeMultipleSlashes(this.trimTestDirInput(original))
    if (path !== '/') path = removeTrailingSlashes(path)
    if (!path) this.updateDirList('/')
    try {
      const exists = !!path && await this.fileManager.exists(path)
      const directory = exists && await this.testTabLogic.pathExists(path)
      if (this.inputPath.value !== original) return false
      this._testDirectoryValid = !!directory
      this.createTestFolder.disabled = !path || exists
      this.updateGenerateFileAction()
      this.inputPath.setAttribute('aria-invalid', String(exists && !directory))
      this.directoryError.replaceChildren(...(exists && !directory ? [i18nText('Choose a directory, not a file.')] : []))
      if (e.key === 'Enter' && directory) {
        this.inputPath.value = path
        const changed = this.testTabLogic.currentPath !== path
        if (changed && this.areTestsRunning) this.stopTests()
        this.testTabLogic.setCurrentPath(path)
        if (changed) await this.updateForNewCurrent()
        else await this.updateForActiveFile()
      }
      // Enter also reads the selected directory. A successful stat must not
      // authorize generation if that content read just failed.
      return directory && this._testDirectoryValid
    } catch (error) {
      if (this.inputPath.value !== original) return false
      this._testDirectoryValid = false
      this.createTestFolder.disabled = this.updateGenerateFileAction().disabled = true
      this.directoryError.replaceChildren(i18nText('Could not read this directory. Check the path and try again.'))
      return false
    }
  }

  async handleEnter () {
    return this.handleTestDirInput({ key: 'Enter' })
  }

  render () {
    this._viewReady = false
    this.onActivationInternal(true)
    this.testsOutput = yo`<div class="mx-3 mb-2 pb-4 border-top border-primary" hidden='true' id="solidityUnittestsOutput" data-id="testTabSolidityUnitTestsOutput"></a>`
    this.testsExecutionStopped = yo`<label class="text-warning h6" data-id="testTabTestsExecutionStopped">${i18nText('The test execution has been stopped')}</label>`
    this.testsExecutionStoppedError = yo`<label class="text-danger h6" data-id="testTabTestsExecutionStoppedError">${i18nText('The test execution has been stopped because of error(s) in your test file')}</label>`
    this.uiPathList = yo`<datalist id="utPathList"></datalist>`
    this.inputPath = yo`<input
      placeholder=${this.defaultPath}
      value=${this.defaultPath}
      list="utPathList"
      class="${css.inputFolder} custom-select"
      id="utPath"
      data-id="uiPathInput"
      name="utPath"
      aria-describedby="testDirectoryError"
      data-i18n-title="Press 'Enter' to change the path for test files." title="Press 'Enter' to change the path for test files."
      style="background-image: var(--primary);"
      onkeyup=${(e) => this.handleTestDirInput(e)}
      onchange=${async (e) => this.handleEnter(e)}
    />`

    this.createTestFolder = yo`
      <button
        class="btn border ml-2 text-nowrap flex-shrink-0"
        data-id="testTabGenerateTestFolder"
        data-i18n-title="Create a test folder" title="Create a test folder"
        disabled=true
        onclick=${(e) => this.handleCreateFolder()}
      > ${i18nText('Create')} </button>
    `

    this.directoryError = yo`<div class="small text-danger px-2" id="testDirectoryError" role="status"></div>`
    const availablePaths = yo`
      <div>
        <div class="d-flex p-2">
          ${this.inputPath}
          ${this.createTestFolder}
          ${this.uiPathList}
        </div>
        ${this.directoryError}
      </div>
    `
    this.updateDirList('/')
    this.testsExecutionStopped.hidden = true
    this.testsExecutionStoppedError.hidden = true
    this.resultStatistics = this.createResultLabel()
    this.resultStatistics.hidden = true
    const el = yo`
      <div class="${css.testTabView} px-2" id="testView">
        <div class="${css.infoBox}">
          <div><label for="utPath">${i18nText('Test directory:')}</label>${helpTooltip('Select directory to load and generate test files.', { dataId: 'testDirectoryHelp' })}</div>
          ${availablePaths}
        </div>
        <div class="${css.tests}">          
          <div class="d-flex p-2">
           ${this.updateGenerateFileAction()}
           ${this.infoButton()}
          </div>
          <p class="small text-muted px-2 mb-2" data-id="testTabSampleScope">${i18nText('Assertion samples only — not your contract behavior.')}${helpTooltip('Samples demonstrate assertions, not your contract behavior. Add your own contract tests.')}</p>
          <div class="d-flex p-2">
            ${this.updateRunAction()}
            ${this.updateStopAction()}
          </div>
          ${this.selectAll()}
          ${this.updateTestFileList()}
          <div class="align-items-start flex-column mt-2 mx-3 mb-0">
            ${this.resultStatistics}
            ${this.testsExecutionStopped}
            ${this.testsExecutionStoppedError}
          </div>
          ${this.testsOutput}
        </div>
      </div>
    `
    this._view.el = el
    this._viewReady = true
    this.requestWorkspaceRefresh()
    return el
  }
}
