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
import { utils } from 'ethers'

module.exports = {
  before: function (browser: NightwatchBrowser, done: VoidFunction) {
    init(browser, done)
  },
  '@sources': function () {
    return sources
  },

  'Execute Simple Contract and Test Terminal': function (browser: NightwatchBrowser) {
    browser.testContracts('Untitled.sol', sources[0]['Untitled.sol'], ['TestContract'], 'builtin')
      .clickLaunchIcon('udapp')
      .selectAccount('0xCA35b7d915458EF540aDe6068dFe2F44E8fa733c') // this account will be used for this test suite
      .click('#runTabView button[class^="instanceButton"]')
      .waitForElementPresent('*[data-shared="universalDappUiInstance"]')
      .click('*[data-shared="universalDappUiInstance"] [data-id="universalDappUiTitleExpander"]')
      .click('#runTabView .instance div[class^="title"]')
      .click('#runTabView .instance div[class^="title"]')
      .clickFunction('f - transact (not payable)')
      .testFunction('last',
        {
          status: 'true Transaction mined and execution succeeded',
          'decoded output': { 0: 'uint256: 8' }
        })
      .pause(500)
      .checkTerminalFilter('0x12332162e2e31397dc1e07ed0a1cf08f728e9b4487c6f9ed79d2f39410c92782', '')
      .clickFunction('g - transact (not payable)')
      .testFunction('last',
        {
          status: 'true Transaction mined and execution succeeded',
          'decoded output': {
            0: 'uint256: 345',
            1: 'string: comment_comment_',
            2: 'bool: true',
            3: 'uint256: 4'
          }
        })
      .click('*[data-id="deployAndRunClearInstances"]')
  },

  'Test Complex Return Values': function (browser: NightwatchBrowser) {
    browser.testContracts('returnValues.sol', sources[1]['returnValues.sol'], ['testReturnValues'], 'builtin')
      .clickLaunchIcon('udapp')
      .click('#runTabView button[class^="instanceButton"]')
      .waitForElementPresent('*[data-shared="universalDappUiInstance"]')
      .click('*[data-shared="universalDappUiInstance"] [data-id="universalDappUiTitleExpander"]')
      .clickFunction('retunValues1 - transact (not payable)')
      .testFunction('last',
        {
          status: 'true Transaction mined and execution succeeded',
          'decoded output': {
            0: 'bool: _b true',
            1: 'uint256: _u 345',
            2: 'int256: _i -345',
            3: 'address: _a TUQPrDEJkV4ttkrL7cVv1p3mikWYfM7LWt'
          }
        })
      .clickFunction('retunValues2 - transact (not payable)')
      .testFunction('last',
        {
          status: 'true Transaction mined and execution succeeded',
          'decoded output': {
            0: 'bytes1: _b 0x12',
            1: 'bytes2: _b2 0x1223',
            2: 'bytes3: _b3 0x000000',
            3: 'bytes: _blit 0x123498',
            4: 'bytes5: _b5 0x0432450000',
            5: 'bytes6: _b6 0x234553253200',
            6: 'string: _str this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string',
            7: 'bytes7: _b7 0x03252353253253',
            8: 'bytes22: _b22 0x32523523532532532523532500000000000000000000',
            9: 'bytes32: _b32 0x0325235325325235325235325235320000000000000000000000000000000000'
          }
        }).pause(500)
      .clickFunction('retunValues3 - transact (not payable)')
      .testFunction('last',
        {
          status: 'true Transaction mined and execution succeeded',
          'decoded output': {
            0: 'uint8: _en 2',
            1: 'int256[5][]: _a1 1,-45,-78,56,60,-1,42,334,-45455,-446,1,10,-5435,45,-7'
          }
        }).click('*[data-id="deployAndRunClearInstances"]')
  },

  'Test Complex Input Values': function (browser: NightwatchBrowser) {
    browser.testContracts('inputValues.sol', sources[2]['inputValues.sol'], ['test'], 'builtin')
      .clickLaunchIcon('udapp')
      .click('#runTabView button[class^="instanceButton"]')
      .waitForElementPresent('*[data-shared="universalDappUiInstance"]')
      .click('*[data-shared="universalDappUiInstance"] [data-id="universalDappUiTitleExpander"]')
      .clickFunction('inputValue1 - transact (not payable)', { types: 'uint256 _u, int256 _i, string _str', values: '"2343242", "-4324324", "string _ string _  string _  string _  string _  string _  string _  string _  string _  string _"' })
      .testFunction('last',
        {
          status: 'true Transaction mined and execution succeeded',
          'decoded output': {
            0: 'uint256: _uret 2343242',
            1: 'int256: _iret -4324324',
            2: 'string: _strret string _ string _ string _ string _ string _ string _ string _ string _ string _ string _'
          }
        })
      .pause(500)
      .clickFunction('inputValue2 - transact (not payable)', { types: 'uint256[3] _n, bytes8[4] _b8', values: '[1,2,3], ["0x1234000000000000", "0x1234000000000000","0x1234000000000000","0x1234000000000000"]' })
      .testFunction('last', {
        status: 'true Transaction mined and execution succeeded',
        'decoded output': {
          0: 'uint256[3]: _nret 1,2,3',
          1: 'bytes8[4]: _b8ret 0x1234000000000000,0x1234000000000000,0x1234000000000000,0x1234000000000000'
        },
        logs: [
          {
            from: 'TNk6Ywj4HySvwCrWAjNiyK5wxwFtJE9uBC',
            event: 'event1',
            args: {
              '_i (int256)': '-123',
              '_u (uint256)': '123',
              '_str (string)': {
                _isIndexed: true,
                hash: '0x9c22ff5f21f0b81b113e63f7db6da94fedef11b2119b4088b89664fb9a3cb658'
              },
              '_b (bytes4)': '0x12340000',
              '_notIndexed (string)': 'test _ test _ test _ test test _ test test _ test test _ test test _ test test _ test test _ test '
            }
          }
        ]
      })
      .perform((done) => {
        browser.getLastTransactionHash((hash) => {
          const logCell = `[data-id="txLoggerTableLogs${hash}"]`
          browser.click(`${logCell} details summary`)
            .waitForElementVisible(`${logCell} details pre`)
            .getText(`${logCell} details pre`, (result) => {
              const raw = JSON.parse(result.value as string)
              browser.assert.equal(raw.length, 1, 'exactly one raw event is retained')
              browser.assert.equal(raw[0].address.toLowerCase(), '0x8c1ed7e19abaa9f23c476da86dc1577f1ef401f5', 'raw event address is unchanged')
              browser.assert.deepEqual(raw[0].topics, [
                '0xd30981760edbf605bda8689e945f622877f230c9a77cbfbd448aa4b7d8ac6e7f',
                utils.hexZeroPad('0x7b', 32),
                '0x9c22ff5f21f0b81b113e63f7db6da94fedef11b2119b4088b89664fb9a3cb658'
              ], 'raw signature and indexed event topics are unchanged')
              browser.assert.equal(raw[0].data, utils.defaultAbiCoder.encode(
                ['int256', 'bytes4', 'string'],
                [-123, '0x12340000', 'test _ test _ test _ test test _ test test _ test test _ test test _ test test _ test test _ test ']
              ), 'raw non-indexed event bytes are unchanged')
            }).perform(() => done())
        })
      })
      .click('*[data-id="deployAndRunClearInstances"]')
  },

  'Should Compile and Deploy a contract which has an event declaring a function as parameter': function (browser: NightwatchBrowser) {
    browser.testContracts('eventFunctionInput.sol', sources[3]['eventFunctionInput.sol'], ['C'], 'builtin')
      .clickLaunchIcon('udapp')
      .selectAccount('0xCA35b7d915458EF540aDe6068dFe2F44E8fa733c') // this account will be used for this test suite
      .click('#runTabView button[class^="instanceButton"]')
      .waitForElementPresent('*[data-shared="universalDappUiInstance"]')
      .click('*[data-id="deployAndRunClearInstances"]')
  },

  'Should Compile and Deploy a contract which define a custom error, the error should be logged in the terminal': function (browser: NightwatchBrowser) {
    browser.testContracts('customError.sol', sources[4]['customError.sol'], ['C'], 'builtin')
      .clickLaunchIcon('udapp')
      .selectAccount('0xCA35b7d915458EF540aDe6068dFe2F44E8fa733c') // this account will be used for this test suite
      .click('*[data-id="deployAndRunClearInstances"]')
      .click('#runTabView button[class^="instanceButton"]')
      .waitForElementPresent('*[data-shared="universalDappUiInstance"]')
      .click('*[data-shared="universalDappUiInstance"] [data-id="universalDappUiTitleExpander"]')
      .clickFunction('g - transact (not payable)')
      .journalLastChildIncludes('[VM (Tron)]')
      .journalLastChildIncludes('to: C.g()')
      .journalLastChildIncludes('Debug')
      .end()
  }
}

// @TODO test: bytes8[3][] type as input

const sources = [
  {
    'Untitled.sol': {
      content: `
      contract TestContract { function f() public returns (uint) { return 8; }
      function g() public returns (uint, string memory, bool, uint) {
        uint payment = 345;
        bool payed = true;
        string memory comment = "comment_comment_";
        uint month = 4;
        return (payment, comment, payed, month); } }`
    }
  },
  {
    'returnValues.sol': {
      content: `
  contract testReturnValues {
    enum ActionChoices { GoLeft, GoRight, GoStraight, SitStill }
    function retunValues1 () public returns (bool _b, uint _u, int _i, address _a)  {
        _b = true;
        _u = 345;
        _i = -345;
        _a = msg.sender;
    }

    function retunValues2 () public returns (bytes1 _b, bytes2 _b2, bytes3 _b3, bytes memory _blit, bytes5 _b5, bytes6 _b6, string memory _str, bytes7 _b7, bytes22 _b22, bytes32 _b32)  {
        _b = 0x12;
        _b2 = 0x1223;
        _b5 = hex"043245";
        _b6 = hex"2345532532";
        _b7 = hex"03252353253253";
        _b22 = hex"325235235325325325235325";
        _b32 = hex"032523532532523532523532523532";
        _blit = hex"123498";
        _str = "this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string _ this is a long string";
    }

    function retunValues3 () public returns (ActionChoices _en, int[5][] memory _a1)  {
       _en = ActionChoices.GoStraight;
       int[5][] memory a = new int[5][](3);
       a[0] = [int(1),-45,-78,56,60];
       a[1] = [int(-1),42,334,-45455,-446];
       a[2] = [int(1),10,-5435,45,-7];
      _a1 = a;
    }
  }`
    }
  },
  {
    'inputValues.sol': {
      content: `
  contract test {
    event event1(int _i, uint indexed _u, string indexed _str, bytes4 _b, string _notIndexed);
    function inputValue1 (uint _u, int _i, string memory _str) public returns (uint _uret, int _iret, string memory _strret) {
      _uret = _u;
      _iret = _i;
      _strret = _str;
    }
    function inputValue2 (uint[3] memory _n, bytes8[4] memory _b8) public returns (uint[3] memory _nret, bytes8[4] memory _b8ret){
        _nret = _n;
        _b8ret = _b8;
        emit event1(-123, 123, "test", hex"1234", "test _ test _ test _ test test _ test test _ test test _ test test _ test test _ test test _ test ");
    }
}`
    }
  },
  // https://github.com/ethereum/remix-project/issues/404
  {
    'eventFunctionInput.sol': {
      content: `
pragma solidity >= 0.7.0;
contract C {
    event Test(function() external);
}`
    }
  },
  // https://github.com/ethereum/remix-project/issues/1152
  {
    'customError.sol': {
      content: `// SPDX-License-Identifier: GPL-3.0

      pragma solidity ^0.8.4;
      
      /// error description
      /// @param a param1
      /// @param b param2
      /// @param c param3
      error CustomError(uint a, uint b, string c);
      contract C {
          function f() public pure {
              revert CustomError(2, 3, "error_string");
          }
          function g() public {
              revert CustomError(2, 3, "error_string_2");
          }          
      }`
    }
  }
]
