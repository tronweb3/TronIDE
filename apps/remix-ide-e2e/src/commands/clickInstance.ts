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

class ClickInstance extends EventEmitter {
  command (this: NightwatchBrowser, index: number): NightwatchBrowser {
    this.api.waitForElementPresent('*[data-shared="universalDappUiInstance"]', 60000)
      .execute(function (instanceFromEnd) {
        if (!Number.isInteger(instanceFromEnd) || instanceFromEnd < 1) return false

        const instances = document.querySelectorAll('*[data-shared="universalDappUiInstance"]')
        const instance = instances[instances.length - instanceFromEnd] as HTMLElement | undefined
        const expander = instance && instance.querySelector('[data-id="universalDappUiTitleExpander"]') as HTMLElement
        if (!expander) return false

        if (expander.getAttribute('aria-expanded') !== 'true') {
          expander.scrollIntoView({ block: 'center' })
          expander.click()
        }
        return true
      }, [index], (result) => {
        this.api.assert.ok(Boolean(result && result.value), `deployed contract instance ${index} from the end was not found`)
      })
      .perform(() => { this.emit('complete') })
    return this
  }
}

module.exports = ClickInstance
