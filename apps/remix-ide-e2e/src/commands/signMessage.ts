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

import { NightwatchBrowser } from 'nightwatch'
import { TronWeb, Trx, utils } from 'tronweb'

const EventEmitter = require('events')

class SelectContract extends EventEmitter {
  command (this: NightwatchBrowser, msg: string, callback: (hash: { value: string }, signature: { value: string }) => void): NightwatchBrowser {
    this.api.perform((done) => {
      signMsg(this.api, msg, (hash, signature) => {
        callback(hash, signature)
        done()
        this.emit('complete')
      })
    })
    return this
  }
}

function signMsg (browser: NightwatchBrowser, msg: string, cb: (hash: { value: string }, signature: { value: string }) => void) {
  let hash, signature
  let network = ''
  const account = '0xCA35b7d915458EF540aDe6068dFe2F44E8fa733c'
  browser
    .assert.valueEquals('#selectExEnvOptions', 'vm-tron')
    .assert.valueEquals('#txorigin', account)
    .execute(function () { return document.querySelector('[data-id="settingsNetworkEnv"]').textContent.trim() }, [], result => { network = String(result.value) })
    .waitForElementPresent('[data-id="settingsRemixRunSignMsg"]')
    .click('[data-id="settingsRemixRunSignMsg"]')
    .waitForElementVisible('[data-id="modalDialogCustomPromptText"]')
    .setValue('[data-id="modalDialogCustomPromptText"]', msg)
    .modalFooterOKClick()
    .waitForElementContainsText('#modal-dialog', 'Confirm message signature', 10000)
    .getText('#modal-dialog', result => {
      const text = String(result.value)
      for (const value of [account, network || 'Unknown', msg]) browser.assert.ok(text.includes(value), `confirmation discloses ${value}`)
      browser.assert.ok(/Provider\s*:\s*vm(?:\s|$)/.test(text), 'confirmation uses the VM provider')
    })
    .assert.containsText('#modal-footer-ok', 'Sign')
    .modalFooterOKClick()
    .waitForElementVisible('[data-id="settingsRemixRunSignMsgHash"]')
    .getText('[data-id="settingsRemixRunSignMsgHash"]', result => { hash = result })
    .getText('[data-id="settingsRemixRunSignMsgSignature"]', result => {
      signature = result
      browser.assert.equal(hash.value, utils.message.hashMessage(msg), 'hash binds the exact message')
      browser.assert.equal(Trx.verifyMessageV2(msg, String(result.value)), TronWeb.address.fromHex(account), 'actual signature recovers the exact built-in account')
    })
    .modalFooterOKClick()
    .perform(() => cb(hash, signature))
}

module.exports = SelectContract
