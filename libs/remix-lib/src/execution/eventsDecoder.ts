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
import { ethers } from 'ethers'
import { visitContracts } from './txHelper'

/**
  * Register to txListener and extract events
  *
  */
export class EventsDecoder {
  resolveReceipt
  resolveContract

  constructor ({ resolveReceipt, resolveContract = null }) {
    this.resolveReceipt = resolveReceipt
    this.resolveContract = resolveContract
  }

  /**
  * use Transaction Receipt to decode logs. assume that the transaction as already been resolved by txListener.
  * logs are decoded only if the contract if known by remix.
  *
  * @param {Object} tx - transaction object
  * @param {Function} cb - callback
  */
  parseLogs (tx, contractName, compiledContracts, cb) {
    if (tx.isCall) return cb(null, { decoded: [], raw: [] })
    this.resolveReceipt(tx, (error, receipt) => {
      if (error) return cb(error)
      this._decodeLogs(tx, receipt, contractName, compiledContracts, cb)
    })
  }

  _decodeLogs (tx, receipt, contract, contracts, cb) {
    if (!contract || !receipt) {
      return cb('cannot decode logs - contract or receipt not resolved ')
    }
    if (!receipt.logs) {
      return cb(null, { decoded: [], raw: [] })
    }
    this._decodeEvents(tx, receipt.logs, contract, contracts, cb)
  }

  _eventABI (contract): Record<string, { event, inputs, object, abi }> {
    const eventABI: Record<string, { event, inputs, object, abi }> = {}
    const abi = new ethers.utils.Interface(contract.abi)
    for (const e in abi.events) {
      const event = abi.getEvent(e)
      eventABI[abi.getEventTopic(e).replace('0x', '')] = { event: event.name, inputs: event.inputs, object: event, abi: abi }
    }
    return eventABI
  }

  _eventsABI (compiledContracts): Record<string, any[]> {
    const eventsABI: Record<string, any[]> = Object.create(null)
    visitContracts(compiledContracts, (contract) => {
      // Topic signatures omit indexed positions. Keep every layout, including
      // same-named artifacts, instead of letting source iteration pick a winner.
      try {
        for (const [topic, event] of Object.entries(this._eventABI(contract.object))) {
          if (!eventsABI[topic]) eventsABI[topic] = []
          eventsABI[topic].push(event)
        }
      } catch (_) { /* An unrelated malformed ABI must not erase this receipt. */ }
    })
    return eventsABI
  }

  _event (hash, eventsABI, topicCount, knownContract) {
    const known = knownContract && this._eventABI(knownContract.object)[hash]
    const candidates = known ? [known] : (eventsABI[hash] || [])
    const layouts = new Set()
    const labels = new Set()
    const eligible = []
    let event
    for (const candidate of candidates) {
      if (candidate.object.anonymous || candidate.inputs.filter(input => input.indexed).length + 1 !== topicCount) continue
      // Minimal ABI formatting omits names, including tuple component names,
      // but retains canonical types, arrays and indexed positions.
      layouts.add((event = candidate).object.format('minimal'))
      labels.add(candidate.object.format('full'))
      eligible.push(candidate)
    }
    if (layouts.size !== 1) return null
    for (const input of event.inputs) {
      if (input.type === 'function') {
        input.type = 'bytes24'
        input.baseType = 'bytes24'
      }
    }
    // Unknown emitters may share wire layout but disagree on semantic names.
    // Never let compilation order turn owner into spender (including tuples).
    const names = event.inputs.map((input, index) => eligible.every(candidate => candidate.inputs[index].name === input.name) ? input.name : String(index))
    return { ...event, positional: labels.size > 1, names }
  }

  _stringifyBigNumber (value): string {
    return value._isBigNumber ? value.toString() : value
  }

  _stringifyEvent (value) {
    if (value === null || value === undefined) return ' - '
    if (value._ethersType) value.type = value._ethersType
    if (Array.isArray(value)) {
      // for struct && array
      return value.map((item) => { return this._stringifyEvent(item) })
    } else {
      return this._stringifyBigNumber(value)
    }
  }

  _decodeEvents (tx, logs, contractName, compiledContracts, cb) {
    const eventsABI = this._eventsABI(compiledContracts)
    const events = []
    for (const i in logs) {
      // [address, topics, mem]
      const log = logs[i]
      try {
        const topicId = log.topics[0]
        const known = this.resolveContract && this.resolveContract(log.address, tx)
        const eventAbi = this._event(topicId.replace(/^0x/i, '').toLowerCase(), eventsABI, log.topics.length, known)
        if (eventAbi) {
          const decodedlog = eventAbi.abi.parseLog(log)
          const dataInputs = eventAbi.inputs.filter(input => !input.indexed)
          const dataValues = eventAbi.inputs.flatMap((input, index) => input.indexed ? [] : [decodedlog.args[index]])
          // ethers accepts surplus data. A different indexed layout must not
          // appear valid simply because its decoder ignored the extra bytes.
          if (ethers.utils.defaultAbiCoder.encode(dataInputs, dataValues).toLowerCase() !== log.data.toLowerCase()) throw new Error('Non-canonical event data.')
          const decoded = {}
          for (const v in decodedlog.args) {
            if (eventAbi.positional && !/^\d+$/.test(v) && !eventAbi.names.includes(v)) continue
            decoded[v] = this._stringifyEvent(decodedlog.args[v])
          }
          events.push({
            from: log.address,
            topic: topicId,
            event: eventAbi.event,
            args: decoded,
            inputs: eventAbi.inputs.map(({ name, type }, index) => ({ name: eventAbi.positional ? eventAbi.names[index] : name, type })),
            ...(eventAbi.positional ? { uncertainNames: true } : {})
          })
          continue
        }
      } catch (_) { /* Keep raw evidence and the transaction's terminal/Debug UI. */ }
      events.push({ from: log?.address, data: log?.data, topics: log?.topics })
    }
    cb(null, { decoded: events, raw: logs })
  }
}
