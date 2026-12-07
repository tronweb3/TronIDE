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

import async, { ErrorCallback } from 'async'

import { compileContractSources } from './compiler'
import { contractIdentity, deployAll } from './deployer'
import { runTest } from './testRunner'

import Web3 from 'web3'
import { Provider } from '@remix-project/remix-simulator'
import {
  FinalResult, SrcIfc, compilationInterface, ASTInterface, Options,
  TestResultInterface, AstNode, CompilerConfiguration
} from './types'
require('colors')

const createWeb3Provider = async function () {
  const web3 = new Web3()
  const provider: any = new Provider()
  await provider.init()
  web3.setProvider(provider)
  return { web3, provider }
}

function createCancellationError (): Error {
  const error: any = new Error('Solidity test run was cancelled.')
  error.code = 'AI_TEST_ABORTED'
  return error
}

/**
 * @dev Run tests from source of a test contract file (used for IDE)
 * @param contractSources Sources of contract
 * @param compilerConfig current compiler configuration
 * @param testCallback Test callback
 * @param resultCallback Result Callback
 * @param finalCallback Final Callback
 * @param importFileCb Import file callback
 * @param opts Options
 */
export async function runTestSources (contractSources: SrcIfc, compilerConfig: CompilerConfiguration, testCallback, resultCallback, finalCallback: any, importFileCb, opts: Options) {
  opts = opts || {}
  const sourceASTs: any = {}
  const signal = opts.signal
  let web3: Web3
  let ownedProvider: any = null
  if (opts.web3) {
    web3 = opts.web3
  } else {
    const created = await createWeb3Provider()
    web3 = created.web3
    ownedProvider = created.provider
  }

  let finished = false
  let cancelled = Boolean(signal && signal.aborted)
  let abortHandler: (() => void) | null = null
  const cleanup = () => {
    if (signal && abortHandler) signal.removeEventListener('abort', abortHandler)
    abortHandler = null
    if (ownedProvider && typeof ownedProvider.disconnect === 'function') ownedProvider.disconnect()
  }
  const finish = (error?: Error, result?: FinalResult) => {
    if (finished) return
    finished = true
    cleanup()
    if (typeof finalCallback === 'function') finalCallback(error, result)
  }
  const isCancelled = () => cancelled || Boolean(signal && signal.aborted)
  const cancellationError = () => createCancellationError()

  if (signal) {
    abortHandler = () => {
      cancelled = true
      if (ownedProvider && typeof ownedProvider.disconnect === 'function') ownedProvider.disconnect()
      finish(cancellationError())
    }
    signal.addEventListener('abort', abortHandler, { once: true })
  }
  if (isCancelled()) return finish(cancellationError())

  let accounts: string[] | null = opts.accounts || null
  async.waterfall([
    function getAccountList (next) {
      if (isCancelled()) return next(cancellationError())
      if (accounts) return next()
      web3.eth.getAccounts((err, _accounts) => {
        if (isCancelled()) return next(cancellationError())
        if (err) return next(err)
        accounts = _accounts
        next()
      })
    },
    function compile (next) {
      if (isCancelled()) return next(cancellationError())
      compileContractSources(contractSources, compilerConfig, importFileCb, { accounts, signal }, next)
    },
    function deployAllContracts (compilationResult: compilationInterface, asts: ASTInterface, next) {
      if (isCancelled()) return next(cancellationError())
      for (const filename in asts) {
        if (filename.endsWith('_test.sol')) { sourceASTs[filename] = asts[filename].ast }
      }
      deployAll(compilationResult, web3, false, (err, contracts) => {
        if (isCancelled()) return next(cancellationError())
        if (err) {
          // If contract deployment fails because of 'Out of Gas' error, try again with double gas
          // This is temporary, should be removed when remix-tests will have a dedicated UI to
          // accept deployment params from UI
          if (err.message.includes('The contract code couldn\'t be stored, please check your gas limit')) {
            deployAll(compilationResult, web3, true, (error, contracts) => {
              if (isCancelled()) return next(cancellationError())
              if (error) next([{ message: 'contract deployment failed after trying twice: ' + error.message, severity: 'error' }]) // IDE expects errors in array
              else next(null, compilationResult, contracts)
            })
          } else { next([{ message: 'contract deployment failed: ' + err.message, severity: 'error' }]) } // IDE expects errors in array
        } else { next(null, compilationResult, contracts) }
      })
    },
    function determineTestContractsToRun (compilationResult: compilationInterface, contracts: any, next) {
      if (isCancelled()) return next(cancellationError())
      const contractsToTest: { filename: string, name: string }[] = []
      const contractsToTestDetails: any[] = []

      for (const filename in compilationResult) {
        if (!filename.endsWith('_test.sol')) {
          continue
        }
        Object.keys(compilationResult[filename]).forEach(contractName => {
          contractsToTestDetails.push(compilationResult[filename][contractName])
          contractsToTest.push({ filename, name: contractName })
        })
      }
      next(null, contractsToTest, contractsToTestDetails, contracts)
    },
    function runTests (contractsToTest: { filename: string, name: string }[], contractsToTestDetails: any[], contracts: any, next) {
      if (isCancelled()) return next(cancellationError())
      let totalPassing = 0
      let totalFailing = 0
      let totalTime = 0
      const errors: any[] = []
      // eslint-disable-next-line handle-callback-err
      const _testCallback = function (err: Error | null | undefined, result: TestResultInterface) {
        if (result.type === 'testFailure') {
          errors.push(result)
        }
        testCallback(result)
      }

      const _resultsCallback = function (_err, result, cb) {
        resultCallback(_err, result, () => {}) // eslint-disable-line @typescript-eslint/no-empty-function
        totalPassing += result.passingNum
        totalFailing += result.failureNum
        totalTime += result.timePassed
        cb()
      }

      async.eachOfLimit(contractsToTest, 1, ({ filename, name }, index: string | number, cb: ErrorCallback) => {
        if (isCancelled()) return cb(cancellationError())
        const fileAST: AstNode = sourceASTs[filename]
        runTest(name, contracts[contractIdentity(filename, name)], contractsToTestDetails[index], fileAST, { accounts }, _testCallback, (err, result) => {
          if (isCancelled()) return cb(cancellationError())
          if (err) {
            return cb(err)
          }
          _resultsCallback(null, result, cb)
        })
      }, function (err) {
        if (err) {
          return next(err)
        }

        const finalResults: FinalResult = {
          totalPassing: 0,
          totalFailing: 0,
          totalTime: 0,
          errors: []
        }

        finalResults.totalPassing = totalPassing || 0
        finalResults.totalFailing = totalFailing || 0
        finalResults.totalTime = totalTime || 0
        finalResults.errors = []

        errors.forEach((error, _index) => {
          finalResults.errors.push({ context: error.context, filename: error.filename, value: error.value, message: error.errMsg })
        })

        next(null, finalResults)
      })
    }
  ], function (err, result) {
    if (err) return finish(err)
    finish(null, result as FinalResult)
  })
}
