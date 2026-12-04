/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the Apache License, Version 2.0.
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

import async from 'async'
import { execution } from '@remix-project/remix-lib'
import Web3 from 'web3'
import { compilationInterface } from './types'

// Solidity names are only unique inside their source unit. Keep that identity
// through deployment and test selection, including aliased imports.
export function contractIdentity (filename: string, name: string): string {
  return `${filename}:${name}`
}

/**
 * @dev Deploy all contracts from compilation result
 * @param compileResult compilation result
 * @param web3 web3 object
 * @param withDoubleGas If true, try deployment with gas double of estimation (used for Out-of-gas error only)
 * @param callback Callback
 */

export function deployAll (compileResult: compilationInterface, web3: Web3, withDoubleGas: boolean, callback) {
  const compiledObject = {}
  const contracts = {}
  const nameCounts = new Map<string, number>()
  let accounts: string[] = []

  async.waterfall([
    function getAccountList (next) {
      web3.eth.getAccounts((_err, _accounts) => {
        accounts = _accounts
        next()
      })
    },
    function getContractData (next) {
      for (const contractFile in compileResult) {
        for (const contractName in compileResult[contractFile]) {
          const contract = compileResult[contractFile][contractName]

          const className = contractName
          const filename = contractFile
          const identity = contractIdentity(filename, className)
          nameCounts.set(className, (nameCounts.get(className) || 0) + 1)

          const abi = contract.abi
          const code = contract.evm.bytecode.object

          compiledObject[identity] = { abi, code, filename, className, raw: contract }

          if (contractFile.endsWith('_test.sol')) {
            compiledObject[identity].isTest = true
          }
        }
      }
      next()
    },
    function determineContractsToDeploy (next) {
      const assertionLibrary = ['remix_tests.sol', 'tests.sol']
        .map(filename => contractIdentity(filename, 'Assert'))
        .find(identity => compiledObject[identity])
      const contractsToDeploy: string[] = assertionLibrary ? [assertionLibrary] : []
      const allContracts = Object.keys(compiledObject)

      for (const contractName of allContracts) {
        if (contractName === assertionLibrary) {
          continue
        }
        if (compiledObject[contractName].isTest) {
          contractsToDeploy.push(contractName)
        }
      }
      next(null, contractsToDeploy)
    },
    function deployContracts (contractsToDeploy: string[], next) {
      const deployRunner = (deployObject, contractObject, contractName, filename, callback) => {
        deployObject.estimateGas().then((gasValue) => {
          const gasBase = Math.ceil(gasValue * 1.2)
          const gas = withDoubleGas ? gasBase * 2 : gasBase
          deployObject.send({
            from: accounts[0],
            gas: gas
          }).on('receipt', function (receipt) {
            contractObject.options.address = receipt.contractAddress
            contractObject.options.from = accounts[0]
            contractObject.options.gas = 5000 * 1000
            // Linked libraries already carry their qualified ABI/bytecode from
            // txFormat. They must not overwrite a test with the same short name.
            if (contractName) {
              const artifact = compiledObject[contractName]
              artifact.deployedAddress = receipt.contractAddress
              contractObject.filename = filename
              contracts[contractName] = contractObject
              // Preserve the public deployAll shorthand only when unambiguous.
              if (nameCounts.get(artifact.className) === 1) contracts[artifact.className] = contractObject
            }

            callback(null, { receipt: { contractAddress: receipt.contractAddress } }) // TODO this will only work with JavaScriptV VM
          }).on('error', function (err) {
            console.error(err)
            callback(err)
          })
        })
      }

      async.eachOfLimit(contractsToDeploy, 1, function (contractName, index, nextEach) {
        const contract = compiledObject[contractName]
        const encodeDataFinalCallback = (error, contractDeployData) => {
          if (error) return nextEach(error)
          const contractObject = new web3.eth.Contract(contract.abi)
          const deployObject = contractObject.deploy({ arguments: [], data: '0x' + contractDeployData.dataHex })
          deployRunner(deployObject, contractObject, contractName, contract.filename, (error) => { nextEach(error) })
        }

        const encodeDataStepCallback = (msg) => { console.dir(msg) }

        const encodeDataDeployLibraryCallback = (libData, callback) => {
          const abi = libData.data.contractABI
          const code = libData.data.dataHex
          const libraryObject = new web3.eth.Contract(abi)
          const deployObject = libraryObject.deploy({ arguments: [], data: '0x' + code })
          deployRunner(deployObject, libraryObject, null, null, callback)
        }

        const funAbi = null // no need to set the abi for encoding the constructor
        const params = '' // we suppose that the test contract does not have any param in the constructor
        execution.txFormat.encodeConstructorCallAndDeployLibraries(contract.className, contract.raw, compileResult, params, funAbi, encodeDataFinalCallback, encodeDataStepCallback, encodeDataDeployLibraryCallback)
      }, function (err) {
        if (err) return next(err)
        next(null, contracts)
      })
    }
  ], callback)
}
