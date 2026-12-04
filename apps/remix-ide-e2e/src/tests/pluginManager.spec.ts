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

const e2eBaseUrl = (process.env.E2E_BASE_URL || 'http://127.0.0.1:8080').replace(/\/$/, '')
const loopbackPluginHost = (() => {
  try {
    const hostname = new URL(e2eBaseUrl).hostname.replace(/^\[|\]$/g, '')
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  } catch {
    return false
  }
})()

const testData = {
  pluginName: 'remixIde',
  pluginDisplayName: 'Remix IDE',
  pluginUrl: e2eBaseUrl + '/assets/plugins/restorebackupzip/'
}

// A deployed TronIDE page must reject its own public HTTPS origin as a
// "local" plugin URL. Keep the full create/duplicate/reload lifecycle for the
// loopback CI server, and turn the live-site variant into an explicit security
// assertion instead of waiting 100 seconds for a plugin that must not exist.
const localPluginTests = loopbackPluginHost
  ? {
    'Should connect a local plugin': function (browser: NightwatchBrowser) {
      browser.waitForElementVisible('*[data-id="pluginManagerComponentPluginManager"]')
        .click('*[data-id="pluginManagerComponentPluginSearchButton"]')
        .waitForElementVisible('*[data-id="modalDialogContainer"]')
        .waitForElementPresent('*[data-id="localPluginName"]')
        .scrollInto('*[data-id="localPluginName"]')
        .waitForElementVisible('*[data-id="localPluginName"]')
        .setValue('*[data-id="localPluginName"]', testData.pluginName)
        .setValue('*[data-id="localPluginDisplayName"]', testData.pluginDisplayName)
        .setValue('*[data-id="localPluginUrl"]', testData.pluginUrl)
        .modalFooterOKClick()
        .waitForElementVisible('*[data-id="pluginManagerComponentDeactivateButtonremixIde"]', 100000)
    },

    'Should display error message for creating already existing plugin': function (browser: NightwatchBrowser) {
      browser.waitForElementVisible('*[data-id="pluginManagerComponentPluginManager"]')
        .click('*[data-id="pluginManagerComponentPluginSearchButton"]')
        .waitForElementVisible('*[data-id="modalDialogContainer"]')
        .waitForElementPresent('*[data-id="localPluginName"]')
        .scrollInto('*[data-id="localPluginName"]')
        .waitForElementVisible('*[data-id="localPluginName"]')
        .clearValue('*[data-id="localPluginName"]').setValue('*[data-id="localPluginName"]', testData.pluginName)
        .clearValue('*[data-id="localPluginDisplayName"]').setValue('*[data-id="localPluginDisplayName"]', testData.pluginDisplayName)
        .clearValue('*[data-id="localPluginUrl"]').setValue('*[data-id="localPluginUrl"]', testData.pluginUrl)
        .modalFooterOKClick()
        .pause(5000)
        .waitForElementVisible('*[data-shared="tooltipPopup"]:nth-last-of-type(1)')
        .pause(2000)
        .assert.containsText('*[data-shared="tooltipPopup"]:nth-last-of-type(1)', 'Cannot create Plugin : This name has already been used')
    },

    'Should load back installed plugins after reload': function (browser: NightwatchBrowser) {
      browser.waitForElementVisible('*[data-id="pluginManagerComponentPluginManager"]')
        .getInstalledPlugins((plugins) => {
          browser.refresh()
            .waitForElementVisible('*[data-id="remixIdeSidePanel"]')
            .pause(3000)
            .perform((done) => {
              plugins.forEach(plugin => {
                if (plugin !== testData.pluginName) {
                  browser.waitForElementVisible(`[plugin="${plugin}"]`)
                }
              })
              done()
            })
        })
        .end()
    }
  }
  : {
    'Should reject a public URL as a local plugin': function (browser: NightwatchBrowser) {
      browser.waitForElementVisible('*[data-id="pluginManagerComponentPluginManager"]')
        .click('*[data-id="pluginManagerComponentPluginSearchButton"]')
        .waitForElementVisible('*[data-id="modalDialogContainer"]')
        .waitForElementPresent('*[data-id="localPluginName"]')
        .scrollInto('*[data-id="localPluginName"]')
        .waitForElementVisible('*[data-id="localPluginName"]')
        .setValue('*[data-id="localPluginName"]', testData.pluginName)
        .setValue('*[data-id="localPluginDisplayName"]', testData.pluginDisplayName)
        .setValue('*[data-id="localPluginUrl"]', testData.pluginUrl)
        .modalFooterOKClick()
        .scrollInto('[data-id="modalDialogModalBody"] [role="alert"]')
        .waitForElementVisible('[data-id="modalDialogModalBody"] [role="alert"]', 10000)
        .assert.containsText('[data-id="modalDialogModalBody"] [role="alert"]', 'Remote plugin URLs are disabled. Use localhost, 127.0.0.1, or ::1.')
        .assert.attributeEquals('[data-id="localPluginUrl"]', 'aria-invalid', 'true')
        .assert.not.elementPresent('*[data-id="pluginManagerComponentDeactivateButtonremixIde"]')
    }
  }

module.exports = {
  before: function (browser: NightwatchBrowser, done: VoidFunction) {
    init(browser, done, 'http://127.0.0.1:8080', false)
  },

  'Should Load Plugin Manager': function (browser: NightwatchBrowser) {
    browser.clickLaunchIcon('pluginManager')
      .waitForElementVisible('*[data-id="pluginManagerComponentPluginManager"]')
      .assert.containsText('*[data-id="sidePanelSwapitTitle"]', 'PLUGIN MANAGER')
  },

  'Should Search for plugins': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('*[data-id="pluginManagerComponentPluginManager"]')
      .setPluginSearch('debugger')
      .waitForElementVisible('#remixPluginManagerListItem_debugger')
      .setPluginSearch('restore')
      .waitForElementVisible('#remixPluginManagerListItem_restorebackupzip')
      .setPluginSearch('')
  },

  'Should activate plugins': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('*[data-id="pluginManagerComponentPluginManager"]')
      .clickIfPresent('*[data-id="pluginManagerComponentActivateButtondebugger"]')
      .pause(2000)
      .waitForElementVisible('*[data-id="pluginManagerComponentDeactivateButtondebugger"]', 60000)
      .clickIfPresent('*[data-id="pluginManagerComponentActivateButtonrestorebackupzip"]')
      .waitForElementVisible('*[data-id="pluginManagerComponentDeactivateButtonrestorebackupzip"]', 60000)
  },

  'Should deactivate plugins': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('*[data-id="pluginManagerComponentPluginManager"]')
      .waitForElementVisible('*[data-id="pluginManagerComponentDeactivateButtondebugger"]', 60000)
      .pause(2000)
      .clickIfPresent('*[data-id="pluginManagerComponentDeactivateButtondebugger"]')
      .waitForElementVisible('*[data-id="pluginManagerComponentActivateButtondebugger"]', 60000)
      .waitForElementVisible('*[data-id="pluginManagerComponentDeactivateButtonrestorebackupzip"]', 60000)
      .clickIfPresent('*[data-id="pluginManagerComponentDeactivateButtonrestorebackupzip"]')
      .waitForElementVisible('*[data-id="pluginManagerComponentActivateButtonrestorebackupzip"]', 60000)
  },

  /*
  'Should grant plugin permission (ZOKRATES)': function (browser) {
    browser.waitForElementVisible('*[data-id="pluginManagerComponentPluginManager"]')
    .click('*[data-id="pluginManagerPermissionsButton"]')
    .waitForElementVisible('*[data-id="pluginManagerSettingsPermissionForm"]')
    .assert.containsText('*[data-id="pluginManagerSettingsPermissionForm"]', 'No Permission requested yet')
    .modalFooterOKClick()
    .click('*[data-id="verticalIconsFileExplorerIcons"]')
    .openFile('3_Ballot.sol')
    .click('*[plugin="ZoKrates"]')
    .pause(5000)
    .frame(0)
    .useXpath().click("//span[text()='Compile']")
    .pause(2000)
    .frameParent()
    .useCss().waitForElementVisible('*[data-id="modalDialogContainer"]')
    .assert.containsText('*[data-id="permissionHandlerMessage"]', 'ZOKRATES" WOULD LIKE TO ACCESS "FILE MANAGER" :')
    .pause(2000)
    .click('*[data-id="permissionHandlerRememberChoice"]')
    .pause(2000)
    .modalFooterOKClick()
  },

  'Should revert plugin permission (ZOKRATES)': function (browser) {
    browser.waitForElementVisible('*[data-id="verticalIconsSettingsIcons"]')
    .click('*[data-id="verticalIconsSettingsIcons"]')
    .waitForElementVisible('*[data-id="pluginManagerPermissionsButton"]')
    .click('*[data-id="pluginManagerPermissionsButton"]')
    .waitForElementVisible('*[data-id="modalDialogContainer"]')
    .click('*[data-id="pluginManagerSettingsPermissionForm"]')
    .pause(2000)
    .click('*[data-id="pluginManagerSettingsClearAllPermission"]')
    .pause(2000)
    .assert.containsText('*[data-id="pluginManagerSettingsPermissionForm"]', 'No Permission requested yet')
    .modalFooterOKClick()
  },
  */

  ...localPluginTests
}
