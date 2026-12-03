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
import EventEmitter from 'events'

class debugTransaction extends EventEmitter {
  command (this: NightwatchBrowser, index = 0): NightwatchBrowser {
    this.api.perform((done) => {
      checkStyle(this.api, index, () => {
        done()
        this.emit('complete')
      })
    })
    return this
  }
}

function checkStyle (browser: NightwatchBrowser, index: number, callback: VoidFunction) {
  browser.ensureTerminal().waitUntil(function () {
    return new Promise((resolve) => {
      browser.execute(function (index: number) {
        return document.querySelectorAll('*[data-shared="txLoggerDebugButton"]').length > index
      }, [index], (result) => resolve(Boolean(result.value)))
    })
  }, 60000, 250).execute(function (index: number) {
    const debugBtn = document.querySelectorAll('*[data-shared="txLoggerDebugButton"]')[index] as HTMLInputElement

    debugBtn && debugBtn.click()
  }, [index], function () {
    browser.waitForElementVisible('*[data-id="buttonNavigatorJumpPreviousBreakpoint"]', 60000).perform(() => callback())
  })
}

module.exports = debugTransaction
