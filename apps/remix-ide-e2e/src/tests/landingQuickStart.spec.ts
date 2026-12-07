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
    init(browser, done, undefined, false)
  },

  'Shows TRON Quick Start entries on the landing page': function (browser: NightwatchBrowser) {
    const quickStartNewFileInput = '[data-id="filePanelFileExplorerTree"] .remixui_items[contenteditable="true"]'

    browser
      // The workspace menu is intentionally hidden below the desktop breakpoint.
      // Set the viewport explicitly because direct ChromeDriver runs do not always
      // preserve the configured window-size capability.
      .resizeWindow(1440, 900)
      .clickIfPresent('remix-tabs remix-tab#home')
      .waitForElementVisible('*[data-id="landingPageHomeContainer"]', 15000)
      .waitForElementContainsText('*[data-id="landingHeroTitle"]', 'TRON Native Smart Contract IDE', 10000)
      .waitForElementVisible('*[data-id="headerGithubConnect"]', 10000)
      .waitForElementVisible('*[data-id="headerWalletConnect"]', 10000)
      .assert.attributeEquals('*[data-id="headerGithubConnect"]', 'title', 'Connect GitHub')
      .assert.attributeEquals('*[data-id="headerWalletConnect"]', 'title', 'Connect Wallet')
      .waitForElementVisible('*[data-id="quickStartCreateContract"]', 10000)
      .waitForElementVisible('*[data-id="landingDappStarterCard"]', 10000)
      .waitForElementVisible('*[data-id="landingOpenGlobalSearchButton"]', 10000)
      .waitForElementVisible('*[data-id="landingWalletConnectEntry"]', 10000)
      .click('*[data-id="headerWorkspaceDropdown"]')
      .waitForElementVisible('*[data-id="headerRestoreWorkspace"]', 10000)
      .click('*[data-id="headerRestoreWorkspace"]')
      .waitForElementContainsText('remix-tabs remix-tab.active', 'Restore Backup', 10000)
      .click('remix-tabs remix-tab#home')
      .click('*[data-id="headerWorkspaceDropdown"]')
      .waitForElementVisible('*[data-id="headerRestoreWorkspace"]', 10000)
      .click('*[data-id="headerRestoreWorkspace"]')
      .waitForElementContainsText('remix-tabs remix-tab.active', 'Restore Backup', 10000)
      .click('remix-tabs remix-tab#home')
      .clickLaunchIcon('solidity')
      .waitForElementVisible('*[data-id="quickStartCreateContract"]', 10000)
      .click('*[data-id="quickStartCreateContract"]')
      .assert.containsText('h6[data-id="sidePanelSwapitTitle"]', 'FILE EXPLORERS')
      // Quick Start starts file creation immediately, so the toolbar button is
      // replaced by the focused, pre-filled inline filename editor.
      .waitForElementVisible(quickStartNewFileInput, 10000)
      .waitUntil(function () {
        return new Promise((resolve) => {
          browser.execute(function () {
            const input = document.querySelector('[data-id="filePanelFileExplorerTree"] .remixui_items[contenteditable="true"]')
            return Boolean(input && document.activeElement === input && input.textContent.trim() === 'NewContract.sol')
          }, [], (result) => resolve(Boolean(result && result.value)))
        })
      }, 10000, 100)
      // Leave the shared default workspace untouched after verifying the flow.
      .sendKeys(quickStartNewFileInput, browser.Keys.ESCAPE)
      .end()
  }
}
