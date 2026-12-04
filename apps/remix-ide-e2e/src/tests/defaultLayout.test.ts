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

module.exports = {
  before: function (browser: NightwatchBrowser, done: VoidFunction) {
    init(browser, done, 'http://127.0.0.1:8080', false)
  },

  'Loads Icon\'s Panel': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('div[data-id="remixIdeIconPanel"]', 10000)
      .waitForElementVisible('.top-header-wrapper [role="button"][aria-label="Home"]')
      .waitForElementVisible('div[plugin="filePanel"]')
      .waitForElementVisible('div[plugin="pluginManager"]')
      .waitForElementVisible('div[plugin="settings"]')
  },

  'Loads Side Panel': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('div[data-id="remixIdeSidePanel"]')
      .assert.containsText('h6[data-id="sidePanelSwapitTitle"]', 'FILE EXPLORERS')
      .waitForElementVisible('div[data-id="filePanelFileExplorerTree"]')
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
        ], 'the default workspace contains exactly the current four sample contracts and one test')
      })
  },

  'Loads Main View': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('div[data-id="mainPanelPluginsContainer"]')
      .waitForElementVisible('div[data-id="landingPageHomeContainer"]')
      .waitForElementVisible('div[data-id="landingRemix220Shell"]')
      .waitForElementVisible('.top-header-wrapper [role="button"][aria-label="Home"]')
      .waitForElementVisible('main[data-id="landingRemix220Main"]')
      .waitForElementVisible('section[data-id="landingRemix220Hero"]')
      .waitForElementVisible('section[data-id="landingPrimaryActionsPanel"]')
      .waitForElementVisible('section[data-id="landingAiTaskCards"]')
      .waitForElementVisible('section[data-id="landingMostUsedPlugins"]')
      .waitForElementVisible('section[data-id="landingAdvancedToolsPanel"]')
      .waitForElementVisible('div[data-id="terminalContainer"]')
  },

  'Loads terminal': function (browser: NightwatchBrowser) {
    browser
      .waitForElementVisible('div[data-id="terminalCli"]', 10000)
      .journalLastChildIncludes('Welcome to Tron IDE')
  },

  'Toggles Side Panel': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('div[data-id="remixIdeSidePanel"]')
      .assert.containsText('h6[data-id="sidePanelSwapitTitle"]', 'FILE EXPLORERS')
      .click('#icon-panel div[plugin="filePanel"]')
      .assert.hidden('div[data-id="remixIdeSidePanel"]')
      .click('#icon-panel div[plugin="filePanel"]')
      .assert.visible('div[data-id="remixIdeSidePanel"]')
      .assert.containsText('h6[data-id="sidePanelSwapitTitle"]', 'FILE EXPLORERS')
  },

  'Toggles Terminal': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('div[data-id="terminalContainer"]')
      .assert.visible('div[data-id="terminalContainerDisplay"]')
      .click('button[data-id="terminalToggleIcon"]')
      .checkElementStyle('div[data-id="terminalToggleMenu"]', 'height', '35px')
      .click('button[data-id="terminalToggleIcon"]')
      .assert.visible('div[data-id="terminalContainerDisplay"]')
  },

  'Toggles AI Panel without reserving right-side layout space': function (browser: NightwatchBrowser) {
    browser
      .waitForElementVisible('#ai-panel', 10000)
      .execute(function () {
        const aiPanel = document.querySelector('#ai-panel') as HTMLElement
        const closeButton = document.querySelector('#ai-panel .close-btn') as HTMLElement
        const beforeWidth = aiPanel ? aiPanel.getBoundingClientRect().width : 0
        closeButton?.click()
        return { beforeWidth }
      }, [], (result) => {
        browser.assert.ok((result.value as { beforeWidth: number }).beforeWidth > 0, 'AI panel is initially visible')
      })
      .perform((done) => {
        browser.waitUntil(function () {
          return new Promise((resolve) => {
            browser.execute(function () {
              const aiPanel = document.querySelector('#ai-panel') as HTMLElement
              return Boolean(aiPanel && window.getComputedStyle(aiPanel).display === 'none' && aiPanel.getBoundingClientRect().width === 0)
            }, [], (result) => resolve(Boolean(result && result.value)))
          })
        }, 10000, 250).perform(() => done())
      })
      .waitForElementVisible('.ai-show-btn', 10000)
  },

  'Switch Tabs using tabs icon': function (browser: NightwatchBrowser) {
    browser
      .waitForElementVisible('div[data-id="filePanelFileExplorerTree"]')
      .clickIfPresent('li[data-id="treeViewLitreeViewItemcontracts"][aria-expanded="false"]')
      .openFile('contracts/3_Ballot.sol')
      .assert.containsText('remix-tabs remix-tab.active[id="default_workspace/contracts/3_Ballot.sol"]', '3_Ballot.sol')
      .click('span[class^=dropdownCaret]')
      .click('#homeItem')
      .assert.containsText('remix-tabs remix-tab.active[id="home"]', 'Home')
      .end()
  }
}
