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

import { NightwatchBrowser, NightwatchContractContent } from 'nightwatch'
import EventEmitter from 'events'

class TestContracts extends EventEmitter {
  command (this: NightwatchBrowser, fileName: string, contractCode: NightwatchContractContent, compiledContractNames: string[], compilerVersion?: string): NightwatchBrowser {
    this.api.perform((done) => {
      testContracts(this.api, fileName, contractCode, compiledContractNames, compilerVersion, () => {
        done()
        this.emit('complete')
      })
    })
    return this
  }
}

function testContracts (browser: NightwatchBrowser, fileName: string, contractCode: NightwatchContractContent, compiledContractNames: string[], compilerVersion: string | undefined, callback: VoidFunction) {
  browser
    .clickLaunchIcon('solidity')
    .addFile(fileName, contractCode)
    .pause(1000)

  if (compilerVersion) {
    browser.setSolidityCompilerVersion(compilerVersion)
      .assert.valueEquals('#compileTabView #versionSelector', compilerVersion)
      .waitForElementPresent(`remix-tabs remix-tab.active[id$="/${fileName}"]`, 60000)
  }

  browser.verifyContracts(compiledContractNames)
    .perform(() => callback())
}

module.exports = TestContracts
