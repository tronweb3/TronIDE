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

'use strict'
import { NightwatchBrowser } from 'nightwatch'
import init from '../helpers/init'
import sauce from './sauce'

module.exports = {
  before: function (browser: NightwatchBrowser, done: VoidFunction) {
    init(browser, done, 'http://127.0.0.1:8080?activate=solidity,udapp&call=fileManager//open//contracts/3_Ballot.sol&deactivate=home', false)
  },

  afterEach: function (browser: NightwatchBrowser, done: VoidFunction) {
    const results = browser.currentTest.results
    if (!results || (!results.failed && !results.errors)) return done()
    browser.execute(function () {
      const selector = document.querySelector('[data-id="workspacesSelect"]') as HTMLSelectElement
      return {
        workspace: selector?.value,
        busy: selector?.disabled,
        roots: Array.from(document.querySelectorAll('[data-id="filePanelFileExplorerTree"] span.remixui_label[data-path]')).map(element => element.getAttribute('data-path')),
        blanks: Array.from(document.querySelectorAll('[data-id$="/blank"]')).map(element => element.getAttribute('data-id')),
        modalText: Array.from(document.querySelectorAll('.modal.show, [data-id$="ModalDialogContainer-react"]')).map(element => element.textContent)
      }
    }, [], result => {
      console.log('WORKSPACE_FAILURE_STATE ' + JSON.stringify(result.value))
      done()
    })
  },

  CheckSolidityActivatedAndUDapp: function (browser: NightwatchBrowser) {
    browser
      .waitForElementVisible('#icon-panel', 10000)
      .clickLaunchIcon('solidity')
      .clickLaunchIcon('udapp')
  },

  'Editor should be focused on the 3_Ballot.sol': function (browser: NightwatchBrowser) {
    browser
      .pause(5000)
      .refresh()
      .pause(2000)
      .getEditorValue((content) => {
        browser.assert.ok(content.indexOf('contract Ballot {') !== -1, 'content doesn\'t include Ballot contract')
      })
  },

  'Home page should be deactivated': function (browser: NightwatchBrowser) {
    browser
      .waitForElementNotPresent('[data-id="landingPageHomeContainer"]')
  },

  'Should create two workspace and switch to the first one': function (browser: NightwatchBrowser) {
    browser
      .clickLaunchIcon('filePanel')
      .click('*[data-id="workspaceCreate"]') // create workspace_name
      .waitForElementVisible('*[data-id="modalDialogCustomPromptTextCreate"]')
      // eslint-disable-next-line dot-notation
      .execute(function () { document.querySelector('*[data-id="modalDialogCustomPromptTextCreate"]')['value'] = 'workspace_name' })
      .click('*[data-id="workspacesModalDialogModalDialogModalFooter-react"] .modal-ok')
      .perform(done => waitForWorkspaceReady(browser, 'workspace_name', done))
      .waitForElementVisible('*[data-id="treeViewLitreeViewItemtests"]')
      .addFile('test.sol', { content: 'test' })
      .waitForElementVisible('*[data-id="treeViewLitreeViewItemtest.sol"]')
      .click('*[data-id="workspaceCreate"]') // create workspace_name_1
      .waitForElementVisible('*[data-id="modalDialogCustomPromptTextCreate"]')
      // eslint-disable-next-line dot-notation
      .execute(function () { document.querySelector('*[data-id="modalDialogCustomPromptTextCreate"]')['value'] = 'workspace_name_1' })
      .click('*[data-id="workspacesModalDialogModalDialogModalFooter-react"] .modal-ok')
      .perform(done => waitForWorkspaceReady(browser, 'workspace_name_1', done))
      .waitForElementVisible('*[data-id="treeViewLitreeViewItemtests"]')
      .waitForElementNotPresent('*[data-id="treeViewLitreeViewItemtest.sol"]')
      .selectWorkspace('workspace_name')
      .waitForElementVisible('*[data-id="treeViewLitreeViewItemtests"]')
  },

  'Should rename a workspace': function (browser: NightwatchBrowser) {
    browser
      .click('*[data-id="workspaceRename"]') // rename workspace_name
      .waitForElementVisible('*[data-id="treeViewLitreeViewItemtests"]')
      .waitForElementVisible('*[data-id="modalDialogCustomPromptTextRename"]')
      // eslint-disable-next-line dot-notation
      .execute(function () { document.querySelector('*[data-id="modalDialogCustomPromptTextRename"]')['value'] = 'workspace_name_renamed' })
      .click('*[data-id="workspacesModalDialogModalDialogModalFooter-react"] .modal-ok')
      .selectWorkspace('workspace_name_1')
      .waitForElementNotPresent('*[data-id="treeViewLitreeViewItemtest.sol"]')
      .selectWorkspace('workspace_name_renamed')
      .waitForElementVisible('*[data-id="treeViewLitreeViewItemtest.sol"]')
  },

  'Should delete a workspace': function (browser: NightwatchBrowser) {
    browser
      .selectWorkspace('workspace_name_1')
      .click('*[data-id="workspaceDelete"]') // delete workspace_name_1
      .waitForElementVisible('*[data-id="workspacesModalDialogModalDialogModalFooter-react"] .modal-ok')
      .click('*[data-id="workspacesModalDialogModalDialogModalFooter-react"] .modal-ok')
      .waitForElementNotPresent('*[data-id="workspacesSelect"] option[value="workspace_name_1"]')
      .end()
  },

  tearDown: sauce
}

// The generic tests folder also exists in the previous workspace. Confirm the
// destination identity and completed mutation before interacting with its tree.
function waitForWorkspaceReady (browser: NightwatchBrowser, name: string, done: VoidFunction) {
  browser.waitUntil(function () {
    return new Promise(resolve => {
      browser.execute(function (workspaceName) {
        const selector = document.querySelector('[data-id="workspacesSelect"]') as HTMLSelectElement
        return Boolean(selector && selector.value === workspaceName && !selector.disabled)
      }, [name], result => resolve(Boolean(result.value)))
    })
  }, 60000, 100, `workspace ${name} is selected and idle`)
    // The explorer root has title="", not the workspace name. After the exact
    // workspace selection settles, verify its complete default public tree.
    .waitForElementVisible('[data-id="treeViewLitreeViewItemcontracts"]')
    .waitForElementVisible('[data-id="treeViewLitreeViewItemtests"]')
    .clickIfPresent('li[data-id="treeViewLitreeViewItemcontracts"][aria-expanded="false"]')
    .clickIfPresent('li[data-id="treeViewLitreeViewItemtests"][aria-expanded="false"]')
    .waitForElementVisible('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
    .waitForElementVisible('[data-id="treeViewLitreeViewItemcontracts/2_Owner.sol"]')
    .waitForElementVisible('[data-id="treeViewLitreeViewItemcontracts/3_Ballot.sol"]')
    .waitForElementVisible('[data-id="treeViewLitreeViewItemcontracts/4_Trc10.sol"]')
    .waitForElementVisible('[data-id="treeViewLitreeViewItemtests/4_Ballot_test.sol"]')
    .execute(function () {
      return Array.from(document.querySelectorAll('li[data-id^="treeViewLitreeViewItemcontracts/"], li[data-id^="treeViewLitreeViewItemtests/"]'))
        .map(element => element.getAttribute('data-id').replace('treeViewLitreeViewItem', '')).sort()
    }, [], result => {
      browser.assert.deepEqual(result.value, [
        'contracts/1_Storage.sol', 'contracts/2_Owner.sol', 'contracts/3_Ballot.sol',
        'contracts/4_Trc10.sol', 'tests/4_Ballot_test.sol'
      ], `workspace ${name} has the complete default tree before adding its file`)
    })
    .perform(() => done())
}
