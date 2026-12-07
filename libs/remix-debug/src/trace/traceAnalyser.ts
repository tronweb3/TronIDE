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

'use strict'
import * as traceHelper from './traceHelper'

export class TraceAnalyser {
  traceCache
  trace

  constructor (_cache) {
    this.traceCache = _cache
    this.trace = null
  }

  analyse (trace, tx) {
    this.trace = trace
    this.traceCache.pushStoreChanges(0, tx.to)
    let context = {
      storageFrames: [{ address: tx.to, start: 0, depth: trace[0].depth, touched: new Map() }],
      currentCallIndex: 0,
      lastCallIndex: 0
    }
    const callStack = [tx.to]
    this.traceCache.pushCall(trace[0], 0, callStack[0], callStack.slice(0))
    if (traceHelper.isContractCreation(tx.to)) {
      this.traceCache.pushContractCreation(tx.to, tx.input)
    }
    this.buildCalldata(0, this.trace[0], tx, true)
    for (let k = 0; k < this.trace.length; k++) {
      const step = this.trace[k]
      this.buildMemory(k, step)
      context = this.buildDepth(k, step, tx, callStack, context)
      context = this.buildStorage(k, step, context)
      this.buildReturnValues(k, step)
    }
    return true
  }

  buildReturnValues (index, step) {
    if (traceHelper.isReturnInstruction(step)) {
      let offset = 2 * parseInt(step.stack[step.stack.length - 1], 16)
      const size = 2 * parseInt(step.stack[step.stack.length - 2], 16)
      const memory = this.trace[this.traceCache.memoryChanges[this.traceCache.memoryChanges.length - 1]].memory
      const noOfReturnParams = size / 64
      // Memory is represented as 32-byte words. Joining the complete memory
      // for every RETURN copied the whole trace snapshot even when only a few
      // return words were needed. Slice the requested range word-by-word.
      const memoryInString = this.sliceMemory(memory, offset, size)
      const returnParamsObj = []
      for (let i = 0; i < noOfReturnParams; i++) {
        returnParamsObj.push('0x' + memoryInString.substring(i * 64, (i + 1) * 64))
      }

      this.traceCache.pushReturnValue(index, returnParamsObj)
    }
    if (traceHelper.isReturnInstruction(step) || traceHelper.isStopInstruction(step) || traceHelper.isRevertInstruction(step)) {
      this.traceCache.pushStopIndex(index, this.traceCache.currentCall.call.address)
    }

    try {
      if (parseInt(step.gas) - parseInt(step.gasCost) <= 0 || step.error === 'OutOfGas') {
        this.traceCache.pushOutOfGasIndex(index, this.traceCache.currentCall.call.address)
      }
    } catch (e) {
      console.error(e)
    }
  }

  buildCalldata (index, step, tx, newContext) {
    let calldata = ''
    if (index === 0) {
      calldata = tx.input
      this.traceCache.pushCallDataChanges(index, calldata)
    } else if (!newContext) {
      const lastCall = this.traceCache.callsData[this.traceCache.callDataChanges[this.traceCache.callDataChanges.length - 2]]
      this.traceCache.pushCallDataChanges(index + 1, lastCall)
    } else {
      const memory = this.trace[this.traceCache.memoryChanges[this.traceCache.memoryChanges.length - 1]].memory
      const callStep = this.trace[index]
      const stack = callStep.stack
      let offset = 0
      let size = 0
      if (callStep.op === 'DELEGATECALL') {
        offset = 2 * parseInt(stack[stack.length - 3], 16)
        size = 2 * parseInt(stack[stack.length - 4], 16)
      } else {
        offset = 2 * parseInt(stack[stack.length - 4], 16)
        size = 2 * parseInt(stack[stack.length - 5], 16)
      }
      calldata = '0x' + this.sliceMemory(memory, offset, size)
      this.traceCache.pushCallDataChanges(index + 1, calldata)
    }
  }

  sliceMemory (memory, offset, size) {
    if (!Array.isArray(memory) || !Number.isFinite(offset) || !Number.isFinite(size) || size <= 0) return ''
    const firstWord = Math.max(0, Math.floor(offset / 64))
    const lastWord = Math.ceil((offset + size) / 64)
    const words = []
    for (let i = firstWord; i < lastWord && i < memory.length; i++) words.push(memory[i] || '')
    const start = offset - (firstWord * 64)
    return words.join('').substring(Math.max(0, start), Math.max(0, start) + size)
  }

  buildMemory (index, step) {
    if (step.memory) {
      this.traceCache.pushMemoryChanges(index)
    }
  }

  buildStorage (index, step, context) {
    const frames = context.storageFrames
    const frame = frames[frames.length - 1]
    const next = this.trace[index + 1]
    const hasDepth = next && Number.isFinite(step.depth) && Number.isFinite(next.depth)
    if (traceHelper.isSSTOREInstruction(step)) {
      if (!frame || !frame.address) throw new Error('Unable to resolve the storage context for SSTORE.')
      this.traceCache.pushStoreChanges(index + 1, frame.address, step.stack[step.stack.length - 1], step.stack[step.stack.length - 2])
      const change = this.traceCache.sstore[index + 1]
      if (!frame.touched.has(frame.address)) frame.touched.set(frame.address, new Map())
      frame.touched.get(frame.address).set(change.hashedKey, change.key)
    }
    if (traceHelper.isCallInstruction(step) && next && (hasDepth ? next.depth > step.depth : !traceHelper.isCallToPrecompiledContract(index, this.trace))) {
      const address = step.op === 'DELEGATECALL' || step.op === 'CALLCODE' ? frame.address : traceHelper.resolveCalledAddress(index, this.trace)
      if (!address) throw new Error('Unable to resolve the storage context for a call.')
      frames.push({ address, start: index + 1, depth: next.depth, touched: new Map() })
      this.traceCache.pushStoreChanges(index + 1, address)
    } else {
      const returned = traceHelper.isReturnInstruction(step) || traceHelper.isStopInstruction(step) || step.op === 'SELFDESTRUCT' || step.op === 'DESTRUCT'
      const failed = traceHelper.isRevertInstruction(step) || Boolean(step.error)
      if (!next || (hasDepth ? next.depth < step.depth : returned || failed || step.invalidDepthChange)) {
        while (frames.length) {
          const ended = frames.pop()
          const parent = frames[frames.length - 1]
          // A depth drop can be successful code-end, not an exception. The
          // resumed caller receives 1/address on CALL/CREATE success, or 0 on
          // failure. That result belongs only to its direct child; an inner
          // REVERT must not mark an implicitly returned ancestor as failed.
          const result = next && parent && parent.depth === next.depth ? next.stack[next.stack.length - 1] : undefined
          const reverted = (ended === frame && failed) || (result !== undefined && parseInt(result, 16) === 0)
          for (const [address, slots] of ended.touched) {
            if (reverted) {
              for (const [hashedKey, key] of slots) {
                const value = this.traceCache.storageValueAt(ended.start, address, hashedKey)
                this.traceCache.pushStorageDelta(index + 1, address, key, value, hashedKey)
              }
            } else if (parent) {
              if (!parent.touched.has(address)) parent.touched.set(address, new Map())
              for (const [hashedKey, key] of slots) parent.touched.get(address).set(hashedKey, key)
            }
          }
          if (next && (!hasDepth || !frames.length || frames[frames.length - 1].depth <= next.depth)) break
        }
        // Context markers must not replace a real (possibly failed) SSTORE.
        if (!traceHelper.isSSTOREInstruction(step)) this.traceCache.pushStoreChanges(index + 1, frames[frames.length - 1]?.address)
      }
    }
    return context
  }

  buildDepth (index, step, tx, callStack, context) {
    if (traceHelper.isCallInstruction(step) && !traceHelper.isCallToPrecompiledContract(index, this.trace)) {
      let newAddress
      if (traceHelper.isCreateInstruction(step)) {
        newAddress = traceHelper.contractCreationToken(index)
        callStack.push(newAddress)
        const lastMemoryChange = this.traceCache.memoryChanges[this.traceCache.memoryChanges.length - 1]
        this.traceCache.pushContractCreationFromMemory(index, newAddress, this.trace, lastMemoryChange)
      } else {
        newAddress = traceHelper.resolveCalledAddress(index, this.trace)
        if (newAddress) {
          callStack.push(newAddress)
        } else {
          console.log('unable to build depth changes. ' + index + ' does not match with a CALL. depth changes will be corrupted')
        }
      }
      this.traceCache.pushCall(step, index + 1, newAddress, callStack.slice(0))
      this.buildCalldata(index, step, tx, true)
      this.traceCache.pushSteps(index, context.currentCallIndex)
      context.lastCallIndex = context.currentCallIndex
      context.currentCallIndex = 0
    } else if (traceHelper.isReturnInstruction(step) || traceHelper.isStopInstruction(step) || step.error || step.invalidDepthChange) {
      if (index < this.trace.length) {
        callStack.pop()
        this.traceCache.pushCall(step, index + 1, null, callStack.slice(0), step.error || step.invalidDepthChange)
        this.buildCalldata(index, step, tx, false)
        this.traceCache.pushSteps(index, context.currentCallIndex)
        context.currentCallIndex = context.lastCallIndex + 1
      }
    } else {
      this.traceCache.pushSteps(index, context.currentCallIndex)
      context.currentCallIndex++
    }
    return context
  }
}
