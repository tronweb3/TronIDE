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
import { TronWeb } from 'tronweb'
import init from '../helpers/init'

module.exports = {
  before: function (browser: NightwatchBrowser, done: VoidFunction) {
    // this test suite also contribute testing https://github.com/ethereum/remix/pull/1497 and https://github.com/ethereum/remix-ide/pull/2898
    // quick explanation:
    // the goal of https://github.com/ethereum/remix-ide/pull/2898 is to keep track of all the compiled contracts an not only the last one.
    // this introduce an issue: if 2 compiled contracts have the same name, the second one override the first which is not wanted.
    // fix's delivered by https://github.com/ethereum/remix/pull/1497: instead of getting contract by name,
    // which result in name clashing we process the whole contract object (which contain bytecode, deployedbytecode, ...)
    init(browser, done)
  },

  '@sources': function () {
    return sources
  },

  'Use special functions receive/fallback - both are declared, sending data': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('#icon-panel', 10000)
      .testContracts('receiveAndFallback.sol', sources[0]['receiveAndFallback.sol'], ['CheckSpecials']) // compile
      .clickLaunchIcon('udapp')
      .clickIfPresent('*[data-id="deployAndRunClearInstances"]')
      .selectAccount('0xCA35b7d915458EF540aDe6068dFe2F44E8fa733c') // this account will be used for this test suite
      .selectContract('CheckSpecials')
      .createContract('') // deploy
      .clickInstance(1)
      .perform((done) => {
        browser.getAddressAtPosition(0, (address) => {
          sendAndAssertReceipt(browser, address, '0', '0xaa', 'CheckSpecials.(fallback)')
            .perform(() => done())
        })
      })
  },

  'Use special functions receive/fallback - both are declared, failing sending data < 1 byte': function (browser: NightwatchBrowser) {
    // don't need to redeploy it, same contract
    browser.perform((done) => {
      browser.getAddressAtPosition(0, (address) => {
        browser.sendLowLevelTx(address, '0', '0xa')
          .pause(1000)
          .waitForElementVisible(`#instance${address} label[id="deployAndRunLLTxError"]`)
          .assert.containsText(`#instance${address} label[id="deployAndRunLLTxError"]`, 'The calldata should be a valid hexadecimal value with size of at least one byte.')
          .perform(() => done())
      })
    })
  },
  'Use special functions receive/fallback - both are declared, failing sending data with odd number of digits': function (browser: NightwatchBrowser) {
    // don't need to redeploy it, same contract
    browser.perform((done) => {
      browser.getAddressAtPosition(0, (address) => {
        browser.sendLowLevelTx(address, '0', '0x1aa')
          .pause(1000)
          .waitForElementVisible(`#instance${address} label[id="deployAndRunLLTxError"]`)
          .assert.containsText(`#instance${address} label[id="deployAndRunLLTxError"]`, 'The calldata should be a valid hexadecimal value.')
          .perform(() => done())
      })
    })
  },
  'Use special functions receive/fallback - both are declared - receive called, sending wei': function (browser: NightwatchBrowser) {
    // don't need to redeploy it, same contract
    browser.perform((done) => {
      browser.getAddressAtPosition(0, (address) => {
        sendAndAssertReceipt(browser, address, '1', '', 'CheckSpecials.(receive)')
          .perform(() => done())
      })
    })
  },
  'Use special functions receive/fallback - both are declared - fallback should fail cause not payable, sending data and wei': function (browser: NightwatchBrowser) {
    // don't need to redeploy it, same contract
    browser.perform((done) => {
      browser.getAddressAtPosition(0, (address) => {
        browser.sendLowLevelTx(address, '10', '0xaa')
          .pause(1000)
          .waitForElementVisible(`#instance${address} label[id="deployAndRunLLTxError"]`)
          .assert.containsText(`#instance${address} label[id="deployAndRunLLTxError"]`, 'The called function should be payable if you send value')
          .perform(() => done())
      })
    })
  },
  'Use special functions receive/fallback - only receive is declared, sending wei': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('#icon-panel', 10000)
      .testContracts('receiveOnly.sol', sources[1]['receiveOnly.sol'], ['CheckSpecials'])
      .clickLaunchIcon('udapp')
      .clickIfPresent('*[data-id="deployAndRunClearInstances"]')
      .selectContract('CheckSpecials')
      .waitForElementVisible('#value')
      .clearValue('#value')
      .setValue('#value', '0')
      .createContract('')
      .clickInstance(1)
      .perform((done) => {
        browser.getAddressAtPosition(0, (address) => {
          sendAndAssertReceipt(browser, address, '1', '', 'CheckSpecials.(receive)')
            .perform(() => done())
        })
      })
  },
  'Use special functions receive/fallback - only receive is declared, failing, fallback is not declared, sending data': function (browser: NightwatchBrowser) {
    // don't need to redeploy it, same contract
    browser.perform((done) => {
      browser.getAddressAtPosition(0, (address) => {
        browser.sendLowLevelTx(address, '0', '0xaa')
          .pause(1000)
          .waitForElementVisible(`#instance${address} label[id="deployAndRunLLTxError"]`)
          .assert.containsText(`#instance${address} label[id="deployAndRunLLTxError"]`, '\'Fallback\' function is not defined')
          .perform(() => done())
      })
    })
  },
  'Use special functions receive/fallback - only fallback declared and is payable, sending wei': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('#icon-panel', 10000)
      .testContracts('fallbackOnlyPayable.sol', sources[2]['fallbackOnlyPayable.sol'], ['CheckSpecials'])
      .clickLaunchIcon('udapp')
      .clickIfPresent('*[data-id="deployAndRunClearInstances"]')
      .selectContract('CheckSpecials')
      .waitForElementVisible('#value')
      .clearValue('#value')
      .setValue('#value', '0')
      .createContract('')
      .clickInstance(1)
      .perform((done) => {
        browser.getAddressAtPosition(0, (address) => {
          sendAndAssertReceipt(browser, address, '1', '', 'CheckSpecials.(fallback)')
            .perform(() => done())
        })
      })
  },
  'Use special functions receive/fallback - only fallback is diclared and is payable, sending data and wei': function (browser: NightwatchBrowser) {
    // don't need to redeploy it, same contract
    browser.perform((done) => {
      browser.getAddressAtPosition(0, (address) => {
        sendAndAssertReceipt(browser, address, '1', '0xaa', 'CheckSpecials.(fallback)')
          .perform(() => done())
      })
    })
  },
  'Use special functions receive/fallback - only fallback is declared, fallback should fail cause not payable, sending wei': function (browser: NightwatchBrowser) {
    let receiptsBefore: string[] = []
    browser.waitForElementVisible('#icon-panel', 10000)
      .testContracts('fallbackOnlyNotPayable.sol', sources[3]['fallbackOnlyNotPayable.sol'], ['CheckSpecials'])
      .clickLaunchIcon('udapp')
      .clickIfPresent('*[data-id="deployAndRunClearInstances"]')
      .selectContract('CheckSpecials')
      .waitForElementVisible('#value')
      .clearValue('#value')
      .setValue('#value', '0')
      .createContract('')
      .clickInstance(1)
      .perform((done) => {
        browser.getAddressAtPosition(0, (address) => {
          browser.execute(function () { return Array.from(document.querySelectorAll('[data-id="terminalJournal"] > div[data-id^="block_tx0x"]')).map(el => el.getAttribute('data-id')) }, [], result => { receiptsBefore = result.value as string[] })
            .sendLowLevelTx(address, '1', '')
            .pause(1000)
            .waitForElementVisible(`#instance${address} label[id="deployAndRunLLTxError"]`)
            .assert.containsText(`#instance${address} label[id="deployAndRunLLTxError"]`, 'The called function should be payable if you send value')
            .execute(function () { return Array.from(document.querySelectorAll('[data-id="terminalJournal"] > div[data-id^="block_tx0x"]')).map(el => el.getAttribute('data-id')) }, [], result => {
              browser.assert.equal(JSON.stringify(result.value), JSON.stringify(receiptsBefore), 'nonpayable rejection produces no new transaction receipt')
            })
            .perform(() => done())
        })
      })
  },
  'Use special functions receive/fallback - receive and fallback are declared, sending data and wei': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('#icon-panel', 10000)
      .testContracts('receiveAndFallbackBothPayable.sol', sources[4]['receiveAndFallbackBothPayable.sol'], ['CheckSpecials'])
      .clickLaunchIcon('udapp')
      .clickIfPresent('*[data-id="deployAndRunClearInstances"]')
      .selectContract('CheckSpecials')
      .waitForElementVisible('#value')
      .clearValue('#value')
      .setValue('#value', '0')
      .createContract('')
      .clickInstance(1)
      .pause(1000)
      .perform((done) => {
        browser.getAddressAtPosition(0, (address) => {
          // Keep the value below the VM account balance while exercising a
          // large SUN amount; the old wei-sized fixture could never succeed
          // on TRON's 1e12-SUN default VM account.
          sendAndAssertReceipt(browser, address, '900000000000', '0xaa', 'CheckSpecials.(fallback)')
            .perform(() => done())
        })
      })
  },
  'Use special functions receive/fallback - receive and fallback are declared and payable, sending wei': function (browser: NightwatchBrowser) {
    browser.perform((done) => {
      browser.getAddressAtPosition(0, (address) => {
        sendAndAssertReceipt(browser, address, '1', '', 'CheckSpecials.(receive)')
          .perform(() => done())
      })
    })
  },
  'Use special functions receive/fallback - receive and fallback are not declared, sending nothing': function (browser: NightwatchBrowser) {
    browser.waitForElementVisible('#icon-panel', 10000)
      .testContracts('notSpecial.sol', sources[5]['notSpecial.sol'], ['CheckSpecials'])
      .clickLaunchIcon('udapp')
      .clickIfPresent('*[data-id="deployAndRunClearInstances"]')
      .selectContract('CheckSpecials')
      .waitForElementVisible('#value')
      .clearValue('#value')
      .setValue('#value', '0')
      .createContract('')
      .clickInstance(1)
      .pause(1000)
      .perform((done) => {
        browser.getAddressAtPosition(0, (address) => {
          browser.sendLowLevelTx(address, '0', '')
            .pause(1000)
            .waitForElementVisible(`#instance${address} label[id="deployAndRunLLTxError"]`)
            .assert.containsText(`#instance${address} label[id="deployAndRunLLTxError"]`, 'Both \'receive\' and \'fallback\' functions are not defined')
            .perform(() => done())
        })
      })
      .end()
  }
}

// Assert the expanded receipt, not the compact journal's retired to/value/data text.
function sendAndAssertReceipt (browser: NightwatchBrowser, address: string, value: string, input: string, to: string) {
  let previous: string[] = []
  let hash = ''
  return browser
    .assert.valueEquals('#selectExEnvOptions', 'vm-tron')
    .execute(function () { return Array.from(document.querySelectorAll('[data-id="terminalJournal"] > div[data-id^="block_tx0x"]')).map(el => el.getAttribute('data-id')) }, [], result => { previous = result.value as string[] })
    .sendLowLevelTx(address, value, input)
    .waitUntil(function () {
      return new Promise(resolve => {
        browser.execute(function () { return Array.from(document.querySelectorAll('[data-id="terminalJournal"] > div[data-id^="block_tx0x"]')).map(el => el.getAttribute('data-id')) }, [], result => {
          const current = result.value as string[]
          const fresh = current.filter(id => !previous.includes(id))
          if (fresh.length === 1 && current.length === previous.length + 1) hash = fresh[0].slice('block_tx'.length)
          resolve(Boolean(hash))
        })
      })
    }, 60000, 250, 'one distinct transaction receipt was produced')
    .perform((done) => {
      browser.assert.ok(!previous.includes('block_tx' + hash), 'the receipt is new, not the deployment receipt')
      browser.testFunction(hash, {
        status: 'true Transaction mined and execution succeeded',
        to: to + ' ' + TronWeb.address.fromHex(address),
        value: value + ' sun',
        input: input || '0x'
      }).perform(() => done())
    })
}

const sources = [
  {
    'receiveAndFallback.sol': {
      content: `
        contract CheckSpecials {
          receive() payable external{}
          fallback() external {}
        }
      `
    }
  },
  {
    'receiveOnly.sol': {
      content: `
        contract CheckSpecials {
          receive() payable external {}
        }
      `
    }
  },
  {
    'fallbackOnlyPayable.sol': {
      content: `
        contract CheckSpecials {
          fallback() payable external {}
        }
      `
    }
  },
  {
    'fallbackOnlyNotPayable.sol': {
      content: `
        contract CheckSpecials {
          fallback() external {}
        }
      `
    }
  },
  {
    'receiveAndFallbackBothPayable.sol': {
      content: `
        contract CheckSpecials {
          receive() payable external {}
          fallback() payable external {}
        }
      `
    }
  },
  {
    'notSpecial.sol': {
      content: `
        contract CheckSpecials {
          function otherFallback() payable external {}
        }
      `
    }
  }
]
