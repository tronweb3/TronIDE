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
import examples from '../examples/example-contracts'

const decodedDelegateAddress = TronWeb.address.fromHex('0x4B0897b0513fdC7C541B6d9D7E929C4e5364D2dB')

const sources = [
  { 'Untitled.sol': { content: examples.ballot.content } },
  { 'Untitled1.sol': { content: 'contract test {}' } }
]

module.exports = {
  before: function (browser: NightwatchBrowser, done: VoidFunction) {
    init(browser, done)
  },
  '@sources': function () {
    return sources
  },
  'The sequence: Compiling / Deploying / Compiling another contract / calling the first contract - should display in the log the transaction with all the decoded information': function (browser: NightwatchBrowser) {
    // https://github.com/ethereum/remix-ide/issues/2864
    let firstTransactionHash = ''
    browser
      .waitForElementVisible('*[data-id="remixIdeIconPanel"]', 10000)
      .clickLaunchIcon('solidity')
      .testContracts('Untitled.sol', sources[0]['Untitled.sol'], ['Ballot'])
      .clickLaunchIcon('udapp')
      .selectAccount('0xCA35b7d915458EF540aDe6068dFe2F44E8fa733c')
      .setValue('input[placeholder="bytes32[] proposalNames"]', '["0x48656c6c6f20576f726c64210000000000000000000000000000000000000000"]')
      .click('*[data-id="Deploy - transact (not payable)"]')
      .waitForElementPresent('*[data-id="universalDappUiContractActionWrapper"]', 60000)
      .click('*[data-id="universalDappUiTitleExpander"]')
      .clickFunction('delegate - transact (not payable)', { types: 'address to', values: '"0x4b0897b0513fdc7c541b6d9d7e929c4e5364d2db"' })
      .testFunction('last',
        {
          status: 'true Transaction mined and execution succeeded',
          'decoded input': { 'address to': decodedDelegateAddress }
        })
      .getLastTransactionHash(hash => { firstTransactionHash = hash })
      .clickLaunchIcon('solidity')
      .testContracts('Untitled1.sol', sources[1]['Untitled1.sol'], ['test'])
      .clickLaunchIcon('udapp')
      // Nightwatch setValue clears the previous value; explicitly repeat the
      // address so this sends a second transaction rather than an empty input.
      .clickFunction('delegate - transact (not payable)', { types: 'address to', values: '"0x4b0897b0513fdc7c541b6d9d7e929c4e5364d2db"' })
      .perform((done) => {
        browser.waitUntil(function () {
          return new Promise(resolve => {
            browser.execute(function (previousHash) {
              const rows = Array.from(document.querySelectorAll('[data-id="terminalJournal"] > div[data-id^="block_tx0x"]'))
              const last = rows[rows.length - 1]?.getAttribute('data-id')?.slice('block_tx'.length)
              return Boolean(last && last !== previousHash)
            }, [firstTransactionHash], result => resolve(Boolean(result.value)))
          })
        }, 60000, 250, 'a new second transaction receipt is rendered').perform(() => done())
      })
      .perform((done) => {
        browser.getLastTransactionHash(hash => {
          browser.assert.ok(Boolean(firstTransactionHash) && hash !== firstTransactionHash, 'the reverted second call has its own transaction hash')
          browser.testFunction(hash, {
            status: 'false Transaction mined but execution failed',
            'decoded input': { 'address to': decodedDelegateAddress }
          }).perform(() => done())
        })
      })
      .end()
  }
}
