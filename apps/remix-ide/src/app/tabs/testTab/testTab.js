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

const helper = require('../../../lib/helper.js')
const modalDialogCustom = require('../../ui/modal-dialog-custom')
const remixPath = require('path')

class TestTabLogic {
  constructor (fileManager) {
    this.fileManager = fileManager
    this.currentPath = 'tests'
  }

  setCurrentPath (path) {
    this.currentPath = path === '/' ? '/' : helper.removeMultipleSlashes(helper.removeTrailingSlashes(path)).replace(/^\/+/, '')
  }

  async generateTestFolder (path) {
    // Todo move this check to File Manager after refactoring
    // Checking to ignore the value which contains only whitespaces
    if (!path || !(/\S/.test(path))) return
    path = helper.removeMultipleSlashes(path)
    const fileProvider = this.fileManager.fileProviderOf(path.split('/')[0])
    const exists = await fileProvider.exists(path)
    if (!exists) await fileProvider.createDir(path)
  }

  async pathExists (path) {
    // Checking to ignore the value which contains only whitespaces
    if (!path || !(/\S/.test(path))) return
    const fileProvider = this.fileManager.fileProviderOf(path.split('/')[0])
    return await fileProvider.exists(path) && await fileProvider.isDirectory(path)
  }

  generateTestFile () {
    let fileName = this.fileManager.currentFile()
    const hasCurrent = !!fileName && /\.sol$/i.test(fileName) && !/_test\.sol$/i.test(fileName)
    if (!hasCurrent) fileName = this.currentPath + '/newFile.sol'
    const fileProvider = this.fileManager.fileProviderOf(this.currentPath)
    if (!fileProvider) return
    const splittedFileName = fileName.split('/')
    const fileNameToImport = (!hasCurrent) ? fileName : this.currentPath + '/' + splittedFileName[splittedFileName.length - 1]
    helper.createNonClashingNameWithPrefix(fileNameToImport, fileProvider, '_test', async (error, newFile) => {
      if (error) return modalDialogCustom.alert('Failed to create file. ' + newFile + ' ' + error)
      try {
        const suiteName = 'Test_' + remixPath.basename(newFile, '.sol').replace(/[^A-Za-z0-9_$]/g, '_')
        const saved = await fileProvider.set(newFile, this.generateTestContractSample(hasCurrent, fileName, suiteName))
        if (!saved) return modalDialogCustom.alert('Failed to create test file ' + newFile)
      } catch (error) {
        return modalDialogCustom.alert('Failed to create test file ' + newFile + ' ' + (error.message || error))
      }
      this.fileManager.open(newFile)
      this.fileManager.syncEditor(newFile)
    })
  }

  async dirList (path) {
    // A fresh workspace need not contain the default tests directory yet.
    if (!(await this.pathExists(path))) return []
    return this.fileManager.dirList(path)
  }

  isRemixDActive () {
    return this.fileManager.isRemixDActive()
  }

  async getTests (cb) {
    if (!this.currentPath) return cb(null, [])
    const provider = this.fileManager.fileProviderOf(this.currentPath)
    if (!provider) return cb(null, [])
    const tests = []
    let files = []
    try {
      if (await this.fileManager.exists(this.currentPath)) files = await this.fileManager.readdir(this.currentPath)
    } catch (e) {
      return cb(e.message)
    }
    for (var file in files) {
      if (/_test\.sol$/.test(file) && !files[file]?.isDirectory) tests.push(provider.type ? provider.type + '/' + file : file)
    }
    cb(null, tests, this.currentPath)
  }

  // @todo(#2758): If currently selected file is compiled and compilation result is available,
  // 'contractName' should be <compiledContractName> + '_testSuite'
  generateTestContractSample (hasCurrent, fileToImport, contractName = 'testSuite') {
    let relative = remixPath.relative(this.currentPath, remixPath.dirname(fileToImport))
    if (relative === '') relative = '.'
    const comment = hasCurrent ? `import "${relative}/${remixPath.basename(fileToImport)}" as Subject;` : '// <import file to test>'
    return `// SPDX-License-Identifier: GPL-3.0
    
pragma solidity >=0.4.22 <0.9.0;

// This import is automatically injected by Remix
import "remix_tests.sol"; 

// This import is required to use custom transaction context
// Although it may fail compilation in 'Solidity Compiler' plugin
// But it will work fine in 'Solidity Unit Testing' plugin
import "remix_accounts.sol";
${comment}

// Sample assertions only: instantiate your contract and replace these with behavior tests.
// Passing this sample does not verify the imported contract.
// File name has to end with '_test.sol', this file can contain more than one testSuite contracts
contract ${contractName} {

    /// 'beforeAll' runs before all other tests
    /// More special functions are: 'beforeEach', 'beforeAll', 'afterEach' & 'afterAll'
    function beforeAll() public {
        // <instantiate contract>
        Assert.equal(uint(1), uint(1), "1 should be equal to 1");
    }

    function checkSuccess() public {
        // Use 'Assert' methods: https://remix-ide.readthedocs.io/en/latest/assert_library.html
        Assert.ok(2 == 2, 'should be true');
        Assert.greaterThan(uint(2), uint(1), "2 should be greater than to 1");
        Assert.lesserThan(uint(2), uint(3), "2 should be lesser than to 3");
    }

    function checkSuccess2() public pure returns (bool) {
        // Use the return value (true or false) to test the contract
        return true;
    }
    
    function checkNotEqual() public {
        Assert.notEqual(uint(1), uint(2), "1 should not be equal to 2");
    }

    /// Custom Transaction Context: https://remix-ide.readthedocs.io/en/latest/unittesting.html#customization
    /// #sender: account-1
    /// #value: 100
    function checkSenderAndValue() public payable {
        // account index varies 0-9, value is in wei
        Assert.equal(msg.sender, TestsAccounts.getAccount(1), "Invalid sender");
        Assert.equal(msg.value, 100, "Invalid value");
    }
}
`
  }
}

module.exports = TestTabLogic
