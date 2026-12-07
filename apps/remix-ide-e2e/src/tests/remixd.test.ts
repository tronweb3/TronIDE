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

const assetsTestContract = `import "./contract.sol";
contract Assets {
    uint[] proposals;
    function add(uint8 _numProposals) public {
        proposals.length = _numProposals;
    }
}
`

const remixdCompanyContract = `pragma solidity ^0.5.10;
${assetsTestContract}`

const changedContract = 'contract test1Changed { function get () returns (uint) { return 10; }}'

const gmbhTestContract = `contract gmbh {
    uint[] proposals;
    function register(uint8 _numProposals) public {
        proposals.length = _numProposals;
    }
}
`
const sources = [
  {
    'localhost/folder1/contract2.sol': { content: 'contract test2 { function get () public returns (uint) { return 11; }}' }
  },
  {
    'localhost/src/gmbh/company.sol': { content: assetsTestContract }
  },
  {
    'localhost/src/gmbh/company.sol': { content: assetsTestContract },
    'localhost/src/gmbh/contract.sol': { content: gmbhTestContract }
  },
  {
    'test_import_node_modules.sol': { content: 'import "openzeppelin-solidity/contracts/math/SafeMath.sol";' }
  },
  {
    'test_import_node_modules_with_github_import.sol': { content: 'import "openzeppelin-solidity/contracts/sample.sol";' }
  }
]

module.exports = {
  before: function (browser, done) {
    init(browser, done)
  },

  afterEach: function (browser: NightwatchBrowser, done: VoidFunction) {
    const results = browser.currentTest.results
    if (!results || (!results.failed && !results.errors)) return done()
    browser.execute(function () {
      const selector = document.querySelector('[data-id="workspacesSelect"]') as HTMLSelectElement
      return {
        compilerVersion: (document.querySelector('#versionSelector') as HTMLSelectElement)?.value,
        compileButtonText: document.querySelector('[data-id="compilerContainerCompileBtn"]')?.textContent,
        compileButtonDisabled: (document.querySelector('[data-id="compilerContainerCompileBtn"]') as HTMLButtonElement)?.disabled,
        compilerErrors: document.querySelector('[data-id="compiledErrors"]')?.textContent,
        compiledOptions: Array.from(document.querySelectorAll('[data-id="compiledContracts"] option')).map(option => option.textContent),
        activeTabs: Array.from(document.querySelectorAll('remix-tab[active]')).map(tab => tab.id),
        workspace: selector?.value,
        workspaceBusy: selector?.disabled,
        paths: Array.from(document.querySelectorAll('[data-path]')).map(element => element.getAttribute('data-path')),
        modalText: document.querySelector('#modal-dialog')?.textContent,
        transport: (window as any).__nwRemixdTransport || []
      }
    }, [], result => {
      console.log('REMIXD_CONNECTION_STATE ' + JSON.stringify(result.value))
      done()
    })
  },

  '@sources': function () {
    return sources
  },

  Remixd: function (browser) {
    runTests(browser)
  },
  'Import from node_modules ': function (browser) {
    /*
      when a relative import is used (i.e import "openzeppelin-solidity/contracts/math/SafeMath.sol")
      remix (as well as truffle) try to resolve it against the node_modules and installed_contracts folder.
    */

    browser.waitForElementVisible('#icon-panel', 2000)
      // .clickLaunchIcon('filePanel')
      .click('[data-path="ballot.sol"]')
      .clickLaunchIcon('solidity')
      // Use a version published by the TRON compiler manifest; the old
      // Ethereum-only 0.5.0 build is no longer in the local-only source list.
      // Select after the import entry is active, not while ballot.sol's ^0.4.0 pragma is active.
      .testContracts('test_import_node_modules.sol', sources[3]['test_import_node_modules.sol'], ['SafeMath'], 'soljson-v0.5.4+commit.d15a3125.js')
  },
  'Import from node_modules and reference a github import': function (browser) {
    browser.waitForElementVisible('#icon-panel', 2000)
      .clickLaunchIcon('filePanel')
      .clickLaunchIcon('solidity')
      .setSolidityCompilerVersion('soljson-v0.8.0+commit.7c2e6412.js') // open-zeppelin moved to pragma ^0.8.0
      .testContracts('test_import_node_modules_with_github_import.sol', sources[4]['test_import_node_modules_with_github_import.sol'], ['ERC20', 'test11'])
  },

  'Close Remixd': function (browser) {
    browser
      .clickLaunchIcon('pluginManager')
      .scrollAndClick('#pluginManager article[id="remixPluginManagerListItem_remixd"] button')
      .end()
  }
}

function runTests (browser: NightwatchBrowser) {
  const browserName = browser.options.desiredCapabilities.browserName
  if (browserName === 'safari' || browserName === 'internet explorer') {
    console.log('do not run remixd test for ' + browserName + ': sauce labs doesn\'t seems to handle websocket')
    browser.end()
    return
  }

  browser
    .waitForElementVisible('#icon-panel', 2000)
    .clickLaunchIcon('filePanel')
    .clickLaunchIcon('pluginManager')
    .scrollAndClick('#pluginManager article[id="remixPluginManagerListItem_remixd"] button')
    // The connection dialog is taller than the CI headless viewport; use the
    // DOM-safe modal helper instead of requiring the footer to be in view.
    .modalFooterOKClick()
    .clickLaunchIcon('filePanel')
    .perform((done) => {
      // Product budgets: token + WebSocket handshake 20s, then workspace
      // activation up to 15s. Wait for that state, not an arbitrary sleep.
      browser.waitUntil(function () {
        return new Promise(resolve => {
          browser.execute(function () {
            const selector = document.querySelector('[data-id="workspacesSelect"]') as HTMLSelectElement
            return selector?.value === ' - connect to localhost - ' && !selector.disabled
          }, [], result => resolve(Boolean(result.value)))
        })
      }, 35000, 100, 'the real localhost workspace is ready after the handshake').perform(() => done())
    })
    .waitForElementVisible('[data-path="folder1"]')
    .click('[data-path="folder1"]')
    .waitForElementVisible('[data-path="contract1.sol"]')
    .assert.containsText('[data-path="contract1.sol"]', 'contract1.sol')
    .assert.containsText('[data-path="contract2.sol"]', 'contract2.sol')
    .waitForElementVisible('[data-path="folder1/contract1.sol"]')
    .assert.containsText('[data-path="folder1/contract1.sol"]', 'contract1.sol')
    .assert.containsText('[data-path="folder1/contract2.sol"]', 'contract2.sol') // load and test sub folder
    .click('[data-path="folder1/contract2.sol"]')
    .click('[data-path="folder1/contract1.sol"]') // open localhost/folder1/contract1.sol
    .pause(1000)
    .testEditorValue('contract test1 { function get () returns (uint) { return 10; }}') // check the content and replace by another
    .setEditorValue(changedContract)
    .testEditorValue(changedContract)
    .click('[data-path="folder1/contract_' + browserName + '.sol"]') // rename a file and check
    .pause(1000)
    .renamePath('folder1/contract_' + browserName + '.sol', 'renamed_contract_' + browserName + '.sol', 'folder1/renamed_contract_' + browserName + '.sol')
    .pause(1000)
    .removeFile('folder1/contract_' + browserName + '_toremove.sol', 'localhost')
    .waitForElementVisible('[data-path="src"]', 100000)
    .click('[data-path="src"]')
    .waitForElementVisible('[data-path="src/gmbh"]', 100000)
    .click('[data-path="src/gmbh"]')
    .waitForElementVisible('[data-path="src/gmbh/company.sol"]', 100000)
    .click('[data-path="src/gmbh/company.sol"]')
    .pause(1000)
    .testEditorValue(remixdCompanyContract)
    .waitForElementVisible('[data-path="src/gmbh/contract.sol"]', 100000)
    .click('[data-path="src/gmbh/contract.sol"]')
    .pause(1000)
    .testEditorValue(gmbhTestContract)
    .clickLaunchIcon('filePanel')
    .waitForElementVisible('[data-path="folder1"]')
    .click('[data-path="folder1"]')
    .click('[data-path="folder1"]') // click twice because remixd does not return nested folder details after update
    .waitForElementVisible('[data-path="folder1/contract1.sol"]')
    .waitForElementVisible('[data-path="folder1/renamed_contract_' + browserName + '.sol"]') // check if renamed file is preset
    .waitForElementNotPresent('[data-path="folder1/contract_' + browserName + '.sol"]') // check if renamed (old) file is not present
    .waitForElementNotPresent('[data-path="folder1/contract_' + browserName + '_toremove.sol"]') // check if removed (old) file is not present
    // Native terminal Git was intentionally disabled after its command bridge
    // became an RCE boundary. Browser-local Git has separate required coverage;
    // this gate verifies only the real remixd filesystem capabilities.
}
