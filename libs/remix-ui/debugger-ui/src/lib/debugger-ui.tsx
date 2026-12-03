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

import { I18nText, I18nElement } from '../../../i18n/react'
import React, { useState, useEffect, useLayoutEffect, useRef } from 'react' // eslint-disable-line
import TxBrowser from './tx-browser/tx-browser' // eslint-disable-line
import StepManager from './step-manager/step-manager' // eslint-disable-line
import VmDebugger from './vm-debugger/vm-debugger' // eslint-disable-line
import VmDebuggerHead from './vm-debugger/vm-debugger-head' // eslint-disable-line
import { TransactionDebugger as Debugger } from '@remix-project/remix-debug' // eslint-disable-line
import { DebuggerUIProps } from './idebugger-api' // eslint-disable-line
import { Toaster } from '@remix-ui/toaster' // eslint-disable-line
import { highlightMatchingSource } from './source-highlight'
import { isMissingTxReceiptError } from './api/receipt-normalization'
/* eslint-disable-next-line */
import './debugger-ui.css'
const _paq = ((window as any)._paq = (window as any)._paq || [])
const is0XPrefixed = (value) => {
  return value.substr(0, 2) === '0x'
}
const isValidHash = (hash) => {
  // 0x prefixed, hexadecimal, 64digit
  const hexValue = hash.slice(2, hash.length)
  return is0XPrefixed(hash) && /^[0-9a-fA-F]{64}$/.test(hexValue)
}
export const DebuggerUI = (props: DebuggerUIProps) => {
  const debuggerModule = props.debuggerAPI
  const debuggerRef = useRef(null)
  const requestId = useRef(0)
  const loadingTrace = useRef(false)
  const highlightCleanup = useRef(Promise.resolve())
  const [state, setState] = useState({
    isActive: false,
    statusMessage: '',
    debugger: null,
    currentReceipt: {
      contractAddress: null,
      to: null
    },
    blockNumber: null,
    txNumber: '',
    debugging: false,
    opt: {
      debugWithGeneratedSources: false
    },
    toastMessage: '',
    validationError: '',
    validationDetails: '',
    sourceWarning: '',
    txNumberIsEmpty: true
  })

  useEffect(() => {
    return () => unLoad()
  }, [])

  debuggerModule.onDebugRequested((hash) => {
    if (hash) debug(hash)
  })

  debuggerModule.onRemoveHighlights(async () => {
    await debuggerModule.discardHighlight()
  })

  // Engine subscriptions synchronously replay the last editor event during
  // ViewPlugin.activate(). Register before ReactDOM.render returns, not in a
  // deferred passive effect, or activating after an edit leaves a mounted but
  // inactive debugger when that replay calls an undefined listener.
  useLayoutEffect(() => {
    const setEditor = () => {
      debuggerModule.onBreakpointCleared((fileName, row) => {
        if (state.debugger) {
          state.debugger.breakPointManager.remove({
            fileName: fileName,
            row: row
          })
        }
      })

      debuggerModule.onBreakpointAdded((fileName, row) => {
        if (state.debugger) {
          state.debugger.breakPointManager.add({
            fileName: fileName,
            row: row
          })
        }
      })

      debuggerModule.onEditorContentChanged(() => {
        const canceled = loadingTrace.current || Boolean(debuggerRef.current)
        unLoad()
        if (canceled) setState(prev => ({ ...prev, validationError: 'Source changed. Debugging was canceled. Click Debug again.' }))
      })
    }

    setEditor()
  }, [state.debugger])

  const listenToEvents = (debuggerInstance, currentReceipt) => {
    if (!debuggerInstance) return

    debuggerInstance.event.register('debuggerStatus', async (isActive) => {
      if (debuggerRef.current !== debuggerInstance) return
      await debuggerModule.discardHighlight()
      if (debuggerRef.current !== debuggerInstance) return
      setState((prevState) => {
        return { ...prevState, isActive }
      })
    })

    debuggerInstance.event.register(
      'newSourceLocation',
      async (lineColumnPos, rawLocation, generatedSources, address) => {
        if (!lineColumnPos) return
        if (!rawLocation || !currentReceipt) return
        const isCurrent = () => debuggerRef.current === debuggerInstance
        if (!isCurrent()) return
        try {
          const contracts = await debuggerModule.fetchContractAndCompile(
            address || currentReceipt.contractAddress || currentReceipt.to,
            currentReceipt
          )
          if (!isCurrent()) return
          if (contracts) {
            let path = contracts.getSourceName(rawLocation.file)
            let compiledSource = contracts.source?.sources?.[path]?.content
            if (!path) {
              // check in generated sources
              for (const source of generatedSources || []) {
                if (source.id === rawLocation.file) {
                  path = `browser/.debugger/generated-sources/${source.name}`
                  compiledSource = source.contents
                  let content
                  try {
                    content = await debuggerModule.getFile(path)
                  } catch (e) {
                    const message =
                      "Unable to fetch generated sources, the file probably doesn't exist yet."
                    console.log(message, ' ', e)
                  }
                  if (content !== source.contents) {
                    await debuggerModule.setFile(path, source.contents)
                  }
                  break
                }
              }
            }
            if (path) {
              await debuggerModule.discardHighlight()
              const matched = await highlightMatchingSource(debuggerModule, path, compiledSource, lineColumnPos, isCurrent)
              if (isCurrent()) setState(prev => ({ ...prev, sourceWarning: matched ? '' : 'Source changed since compilation. Restore the original source to follow this transaction.' }))
            }
          }
        } catch (error) {
          console.error('Unable to highlight debugger source location', error)
          if (isCurrent()) setState(prev => ({ ...prev, sourceWarning: 'Source unavailable. You can still inspect the execution steps.' }))
        }
      }
    )

    debuggerInstance.event.register('debuggerUnloaded', () => {
      if (debuggerRef.current === debuggerInstance) unLoad()
    })
  }

  const requestDebug = (blockNumber, txNumber, tx) => {
    startDebugging(blockNumber, txNumber, tx)
  }

  const updateTxNumberFlag = (empty: boolean) => {
    unLoad()
    setState((prevState) => {
      return {
        ...prevState,
        txNumberIsEmpty: empty,
        validationError: '',
        validationDetails: ''
      }
    })
  }

  const unloadRequested = (blockNumber, txIndex, tx) => {
    unLoad()
  }

  const unLoad = () => {
    // Invalidate pending receipts/traces as well as an already visible trace.
    requestId.current++
    loadingTrace.current = false
    if (debuggerRef.current) {
      const activeDebugger = debuggerRef.current
      debuggerRef.current = null
      activeDebugger.unload()
    }
    // The retired instance's status event is intentionally ignored. Cleanup
    // belongs to this lifecycle instead; serialize it before any new trace.
    highlightCleanup.current = highlightCleanup.current.then(() => debuggerModule.discardHighlight()).catch(error => console.error('Unable to clear debugger highlight', error))
    setState((prevState) => {
      return {
        ...prevState,
        isActive: false,
        statusMessage: '',
        sourceWarning: '',
        debugger: null,
        currentReceipt: {
          contractAddress: null,
          to: null
        },
        blockNumber: null,
        ready: {
          vmDebugger: false,
          vmDebuggerHead: false
        },
        debugging: false
      }
    })
  }
  const startDebugging = async (blockNumber, txNumber, tx) => {
    unLoad()
    const id = requestId.current
    const isCurrent = () => id === requestId.current
    await highlightCleanup.current
    if (!isCurrent()) return
    if (!txNumber) return
    // TRON explorers display hashes without the EVM-style prefix.
    txNumber = String(txNumber).trim().replace(/^(?:0x)?([a-f0-9]{64})$/i, '0x$1')
    setState(prev => ({ ...prev, txNumber, validationError: '', validationDetails: '' }))
    if (!isValidHash(txNumber)) {
      setState(prev => ({ ...prev, validationError: 'Invalid transaction hash.' }))
      return
    }

    // Hex digit casing does not change transaction identity. Keep the user's
    // display text, but use a canonical key for VM/provider receipt and trace lookup.
    const lookupHash = txNumber.toLowerCase()
    loadingTrace.current = true
    try {
      if (debuggerModule.getDebugTraceCapability) {
        const capability = await debuggerModule.getDebugTraceCapability()
        if (!isCurrent()) return
        if (!capability.supported) {
          setState(prev => ({ ...prev, validationError: capability.message || 'Step debugging is unavailable for the current provider.' }))
          return
        }
      }
      const web3 = await debuggerModule.getDebugWeb3()
      if (!isCurrent()) return
      try {
        const networkId = await web3.eth.net.getId()
        if (!isCurrent()) return
        _paq.push(['trackEvent', 'debugger', 'startDebugging', networkId])
        if (networkId === 42) {
          setState(prev => ({ ...prev, validationError: 'Unfortunately, the Kovan network is not supported.' }))
          return
        }
      } catch (error) {
        if (!isCurrent()) return
        console.error(error)
      }
      let currentReceipt
      try {
        currentReceipt = await web3.eth.getTransactionReceipt(lookupHash)
      } catch (error) {
        if (!isCurrent()) return
        if (!isMissingTxReceiptError({ method: 'eth_getTransactionReceipt' }, error)) throw error
      }
      if (!isCurrent()) return
      if (!currentReceipt) {
        setState(prev => ({ ...prev, validationError: 'Transaction not found in this environment. Check the network; local VM traces are lost when the page reloads.' }))
        return
      }
      const debuggerInstance = new Debugger({
        web3,
        offsetToLineColumnConverter: debuggerModule.offsetToLineColumnConverter,
        compilationResult: async (address) => {
          if (!isCurrent()) return null
          try {
            const result = await debuggerModule.fetchContractAndCompile(address, currentReceipt)
            return isCurrent() ? result : null
          } catch (error) { console.error(error) }
          return null
        },
        debugWithGeneratedSources: state.opt.debugWithGeneratedSources
      })
      // Track the loading instance too, so stop/unmount can clean it up.
      debuggerRef.current = debuggerInstance
      if (debuggerModule.getEditorBreakpoints) {
        const breakpoints = await debuggerModule.getEditorBreakpoints()
        if (!isCurrent()) return
        for (const breakpoint of breakpoints) debuggerInstance.breakPointManager.add(breakpoint)
      }
      await debuggerInstance.debug(blockNumber, lookupHash, tx, () => {
        if (!isCurrent()) { debuggerInstance.unload(); return }
        listenToEvents(debuggerInstance, currentReceipt)
        setState(prev => ({
          ...prev,
          blockNumber,
          txNumber,
          debugging: true,
          currentReceipt,
          debugger: debuggerInstance,
          toastMessage: `debugging ${txNumber}`,
          validationError: '',
          validationDetails: ''
        }))
      })
    } catch (error) {
      if (!isCurrent()) return
      unLoad()
      setState(prev => ({
        ...prev,
        validationError: 'Could not load the transaction. Check the connection and try again.',
        validationDetails: error?.message || String(error)
      }))
    } finally {
      if (isCurrent()) loadingTrace.current = false
    }
  }

  const debug = (txHash) => {
    setState((prevState) => {
      return {
        ...prevState,
        validationError: '',
        validationDetails: '',
        txNumber: txHash
      }
    })
    startDebugging(null, txHash, null)
  }

  const stepManager = {
    jumpTo:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.jumpTo.bind(state.debugger.step_manager)
        : null,
    stepOverBack:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.stepOverBack.bind(
          state.debugger.step_manager
        )
        : null,
    stepIntoBack:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.stepIntoBack.bind(
          state.debugger.step_manager
        )
        : null,
    stepIntoForward:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.stepIntoForward.bind(
          state.debugger.step_manager
        )
        : null,
    stepOverForward:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.stepOverForward.bind(
          state.debugger.step_manager
        )
        : null,
    jumpOut:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.jumpOut.bind(state.debugger.step_manager)
        : null,
    jumpPreviousBreakpoint:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.jumpPreviousBreakpoint.bind(
          state.debugger.step_manager
        )
        : null,
    jumpNextBreakpoint:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.jumpNextBreakpoint.bind(
          state.debugger.step_manager
        )
        : null,
    jumpToException:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.jumpToException.bind(
          state.debugger.step_manager
        )
        : null,
    traceLength:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.traceLength
        : null,
    registerEvent:
      state.debugger && state.debugger.step_manager
        ? state.debugger.step_manager.event.register.bind(
          state.debugger.step_manager.event
        )
        : null
  }
  const vmDebugger = {
    compilationUnavailable: Boolean(state.isActive && state.debugger?.vmDebuggerLogic && !Object.keys(state.debugger?.debugger?.solidityProxy?.contracts || {}).length),
    registerEvent:
      state.debugger && state.debugger.vmDebuggerLogic
        ? state.debugger.vmDebuggerLogic.event.register.bind(
          state.debugger.vmDebuggerLogic.event
        )
        : null,
    triggerEvent:
      state.debugger && state.debugger.vmDebuggerLogic
        ? state.debugger.vmDebuggerLogic.event.trigger.bind(
          state.debugger.vmDebuggerLogic.event
        )
        : null
  }
  return (
    <div>
      <Toaster message={state.toastMessage} onClose={() => setState(previous => ({ ...previous, toastMessage: '' }))} />
      <div className="px-2">
        <div>
          <p className="my-2 debuggerLabel"><I18nText message={'Debugger Configuration'} /></p>
          {!state.debugging && <p className="small text-muted"><I18nText message="Run a transaction in the local VM, then select Debug from its receipt." /></p>}
          <div className="mt-2 mb-2 debuggerConfig custom-control custom-checkbox">
            <I18nElement as={'input'} i18nAttrs={['title']}
              className="custom-control-input"
              id="debugGeneratedSourcesInput"
              onChange={({ target: { checked } }) => {
                setState((prevState) => {
                  return {
                    ...prevState,
                    opt: { debugWithGeneratedSources: checked }
                  }
                })
              }}
              type="checkbox"
              title="Debug with generated sources"
            />
            <label
              data-id="debugGeneratedSourcesLabel"
              className="form-check-label custom-control-label"
              htmlFor="debugGeneratedSourcesInput"
            ><I18nText message={'Use generated sources (from Solidity v0.7.2)'} /></label>
          </div>
          {state.validationError && (
            <div role="alert" className="w-100 py-1 text-danger validationError">
              <I18nText message={state.validationError} />
              {state.validationDetails && <details className="small"><summary><I18nText message="Technical details" /></summary>{state.validationDetails}</details>}
            </div>
          )}
        </div>
        <TxBrowser
          requestDebug={requestDebug}
          unloadRequested={unloadRequested}
          updateTxNumberFlag={updateTxNumberFlag}
          transactionNumber={state.txNumber}
          debugging={state.debugging}
        />
        {state.debugging && <StepManager stepManager={stepManager} />}
        {state.debugging && state.sourceWarning && <p role="status" className="small text-warning" data-id="debuggerSourceWarning"><I18nText message={state.sourceWarning} /></p>}
        {state.debugging && <VmDebuggerHead vmDebugger={vmDebugger} />}
      </div>
      {state.debugging && (
        <div className="statusMessage">{state.statusMessage}</div>
      )}
      {state.debugging && <VmDebugger vmDebugger={vmDebugger} />}
    </div>
  )
}

export default DebuggerUI
