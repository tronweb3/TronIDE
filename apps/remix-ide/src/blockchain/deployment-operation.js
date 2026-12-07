/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { inheritExternalPluginTransaction } = require('./transaction-network-security')
const { registerDeploymentConsent } = require('./deployment-operation-context')
const { isUiError, uiError, uiErrorMessage } = require('../../../../libs/remix-ui/i18n/messages')
const { uiMessage, registerMessages } = require('../../../../libs/remix-ui/i18n/runtime')
registerMessages({
  'zh-CN': {
    'Deployment payment is unavailable. Nothing was sent.': '无法读取部署金额，未发送任何交易。',
    'Automatic library deployment confirmation is unavailable. Nothing was sent.': '无法确认自动部署库的费用，未发送任何交易。',
    'Earlier library transactions may already have been sent. The current transaction was not submitted: {reason}': '此前的库交易可能已经发送。当前交易未提交：{reason}',
    'Earlier library transactions may already have been sent. {reason}': '此前的库交易可能已经发送。{reason}',
    'Library transaction execution failed.': '库交易执行失败。',
    'The library deployment receipt is incomplete. Inspect the existing transaction before retrying.': '库部署回执不完整，请先检查已有交易再重试。',
    'Deployment cancelled.': '部署已取消。',
    'Deployment context changed or the request was cancelled.': '部署上下文已更改或请求已取消。',
    'Transaction approval or resource estimate expired. Run preflight again.': '交易授权或资源估算已过期，请重新预检。',
    'Compatibility changed during deployment. Start a fresh attempt.': '部署期间兼容性状态已更改，请重新开始。',
    'Deployment input changed. Nothing was sent for the current transaction.': '部署输入已更改，当前交易未发送。'
  },
  'zh-TW': {
    'Deployment payment is unavailable. Nothing was sent.': '無法讀取部署金額，未傳送任何交易。',
    'Automatic library deployment confirmation is unavailable. Nothing was sent.': '無法確認自動部署程式庫的費用，未傳送任何交易。',
    'Library transaction execution failed.': '函式庫交易執行失敗。',
    'The library deployment receipt is incomplete. Inspect the existing transaction before retrying.': '函式庫部署回執不完整，請先檢查既有交易再重試。',
    'Earlier library transactions may already have been sent. The current transaction was not submitted: {reason}': '先前的函式庫交易可能已經發送。目前交易未提交：{reason}',
    'Earlier library transactions may already have been sent. {reason}': '先前的函式庫交易可能已經發送。{reason}',
    'Deployment cancelled.': '部署已取消。',
    'Deployment context changed or the request was cancelled.': '部署上下文已變更或請求已取消。',
    'Transaction approval or resource estimate expired. Run preflight again.': '交易授權或資源估算已過期，請重新預檢。',
    'Compatibility changed during deployment. Start a fresh attempt.': '部署期間相容性狀態已變更，請重新開始。',
    'Deployment input changed. Nothing was sent for the current transaction.': '部署輸入已變更，目前交易未發送。'
  }
})
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const hex = value => String(value || '').replace(/^0x/i, '').toLowerCase()
function addressHex (value) {
  if (value == null) return null
  const address = hex(value.toString('hex'))
  if (!/^[0-9a-f]{40}$/.test(address)) throw new Error('Invalid linked library address.')
  return address
}
const changed = () => uiError('Deployment input changed. Nothing was sent for the current transaction.')
const sourceState = object => JSON.stringify([object.abi, object.evm?.bytecode?.sourceMap, object.evm?.bytecode?.linkReferences, object.evm?.deployedBytecode, object.metadata])

// Capture the main payment before any library receipt can reset panel fields.
// Explicit zero is a payment, not a request to consult the manual panel.
async function captureDeploymentPayment (chain, input, assertCurrent = () => {}) {
  const meta = { ...input }
  inheritExternalPluginTransaction(input, meta)
  const missing = key => meta[key] === undefined || meta[key] === null
  const read = (name, fallback) => new Promise((resolve, reject) => {
    const getter = chain.transactionContextAPI?.[name]
    if (!getter) return resolve(fallback)
    getter.call(chain.transactionContextAPI, (error, value) => error ? reject(error) : resolve(value))
  })
  assertCurrent()
  if (missing('value')) {
    meta.value = await read('getValue', '0')
    assertCurrent()
    if (meta.value === undefined || meta.value === null) throw uiError('Deployment payment is unavailable. Nothing was sent.')
  }
  if (missing('tokenId') || missing('tokenValue')) {
    const tokens = await read('getExtendValue', {})
    assertCurrent()
    if (!tokens || typeof tokens !== 'object') throw uiError('Deployment payment is unavailable. Nothing was sent.')
    if (missing('tokenId')) meta.tokenId = tokens?.tokenId ?? '0x0'
    if (missing('tokenValue')) meta.tokenValue = tokens?.tokenValue ?? '0x0'
  }
  return meta
}

async function prepareDeploymentOperation (chain, txFormat, selected, contracts, request) {
  request.assertCurrent()
  const snapshot = JSON.parse(request.snapshot)
  if (!Object.hasOwn(snapshot, 'constructor') || !snapshot.constructor || typeof snapshot.constructor !== 'object') throw new Error('Constructor interface is unavailable.')
  const plans = []; const byObject = new Map(); const addresses = new Map(); const visiting = new Set()
  function visit (object, frozen, name, identity) {
    if (visiting.has(object)) throw new Error('Circular automatic library dependencies require explicit linked addresses.')
    if (byObject.has(object)) {
      const previous = byObject.get(object)
      if (previous.identity !== identity) throw new Error('Ambiguous automatic library identity.')
      return previous
    }
    if (!object || !frozen || typeof frozen.evm?.bytecode?.object !== 'string' || !Array.isArray(frozen.abi)) throw new Error('Required library compilation data is unavailable.')
    const plan = { object, frozen, name, identity, code: frozen.evm.bytecode.object, dependencies: [], state: sourceState(frozen), abi: object.abi }
    byObject.set(object, plan); plans.push(plan); visiting.add(object)
    if (plan.code.includes('_')) {
      const references = frozen.evm.bytecode.linkReferences
      if (references && Object.keys(references).length) {
        for (const file of Object.keys(references)) {
          for (const library of Object.keys(references[file])) {
            const key = file + ':' + library
            const child = visit(contracts[file]?.[library], snapshot.contracts[file]?.[library], library, key)
            plan.dependencies.push({ file, library, key, child })
          }
        }
      } else {
        let code = plan.code
        while (code.includes('_')) {
          const match = /__([^_]{1,36})__/.exec(code)
          const full = match && /(.*):(.*)/.exec(match[1])
          if (!full) throw new Error('Cannot resolve automatic library reference.')
          const [, file, library] = full; const key = file + ':' + library
          const child = visit(contracts[file]?.[library], snapshot.contracts[file]?.[library], library, key)
          plan.dependencies.push({ file, library, key, child, legacy: match[1] })
          const next = txFormat.linkLibrary(match[1], '11'.repeat(20), code)
          if (next === code) throw new Error('Cannot resolve automatic library reference.')
          code = next
        }
      }
    }
    visiting.delete(object)
    return plan
  }
  const root = visit(selected.object, snapshot.object, snapshot.name, null)
  root.abi = selected.abi
  if (!Array.isArray(root.abi)) throw changed()
  if (root.name !== selected.name || JSON.stringify(selected.getConstructorInterface()) !== JSON.stringify(snapshot.constructor)) throw changed()
  const encodedConstructor = await new Promise((resolve, reject) => {
    const empty = { evm: { bytecode: { object: '' } } }
    txFormat.buildData(snapshot.name, empty, {}, true, snapshot.constructor, snapshot.args, (error, data) => error ? reject(error) : resolve(data))
  })
  const constructorArgs = encodedConstructor.dataHex
  function linkedCode (plan) {
    let code = plan.code
    for (const dependency of plan.dependencies) {
      const address = addresses.get(dependency.key)
      if (!address) throw changed()
      code = dependency.legacy
        ? txFormat.linkLibrary(dependency.legacy, address, code)
        : txFormat.linkLibraryStandard(dependency.library, address, code, plan.frozen, dependency.file)
    }
    return code
  }
  // Linking is operation-local and never changes compiler artifacts.
  function sourceCodeMatches (plan, current) {
    return hex(current) === hex(plan.code)
  }
  function scanCode (plan, artifact) {
    let code = artifact?.object || ''
    if (!code.includes('_')) return code
    if (artifact.linkReferences && Object.keys(artifact.linkReferences).length) {
      const ranges = []
      for (const file of Object.keys(artifact.linkReferences)) {
        for (const library of Object.keys(artifact.linkReferences[file])) {
          for (const reference of artifact.linkReferences[file][library]) {
            const slot = code.slice(reference.start * 2, (reference.start + reference.length) * 2)
            const captured = addresses.get(file + ':' + library)
            const placeholder = /^__\$[a-f0-9]{34}\$__$/i.test(slot) || (/^__[^_]{1,36}_*__$/.test(slot) && slot.includes(':'))
            if (!Number.isSafeInteger(reference.start) || reference.start < 0 || reference.length !== 20 || slot.length !== 40 || (!placeholder && hex(slot) !== captured)) throw changed()
            ranges.push([reference.start, reference.start + reference.length])
          }
        }
      }
      ranges.sort((left, right) => left[0] - right[0])
      for (let index = 1; index < ranges.length; index++) if (ranges[index][0] < ranges[index - 1][1]) throw changed()
      for (const file of Object.keys(artifact.linkReferences)) {
        for (const library of Object.keys(artifact.linkReferences[file])) {
          code = txFormat.linkLibraryStandardFromlinkReferences(library, addresses.get(file + ':' + library) || '00'.repeat(20), code, artifact.linkReferences, file)
        }
      }
    } else {
      for (const dependency of plan.dependencies) if (dependency.legacy) code = txFormat.linkLibrary(dependency.legacy, addresses.get(dependency.key) || '00'.repeat(20), code)
    }
    if (code.includes('_') || code.length !== (artifact?.object || '').length) throw changed()
    return code
  }
  function assertSources () {
    request.assertCurrent()
    if (selected.object !== root.object || selected.name !== snapshot.name || JSON.stringify(selected.abi || selected.object.abi) !== JSON.stringify(snapshot.abi) || JSON.stringify(selected.metadata) !== JSON.stringify(snapshot.metadata)) throw changed()
    if (selected.deployedBytecode !== undefined && JSON.stringify(selected.deployedBytecode) !== JSON.stringify(root.frozen.evm.deployedBytecode)) throw changed()
    if (selected.bytecodeLinkReferences !== undefined && JSON.stringify(selected.bytecodeLinkReferences) !== JSON.stringify(root.frozen.evm.bytecode.linkReferences)) throw changed()
    for (const plan of plans) {
      if (plan.identity) {
        const separator = plan.identity.lastIndexOf(':')
        if (contracts[plan.identity.slice(0, separator)]?.[plan.identity.slice(separator + 1)] !== plan.object) throw changed()
      }
      if (sourceState(plan.object) !== plan.state) throw changed()
      if (!sourceCodeMatches(plan, plan.object.evm.bytecode.object)) throw changed()
    }
  }
  const approvals = new Map()
  assertSources()
  for (const plan of plans) {
    const runtime = clone(plan.frozen.evm.deployedBytecode)
    if (runtime) runtime.object = scanCode(plan, runtime)
    const data = { contractName: plan.name, dataHex: scanCode(plan, plan.frozen.evm.bytecode) + (plan === root ? constructorArgs : ''), contractBytecode: plan.code, creationSourceMap: plan.frozen.evm.bytecode.sourceMap, deployedBytecode: runtime, runtimeSourceMap: plan.frozen.evm.deployedBytecode?.sourceMap }
    const approval = await new Promise((resolve, reject) => {
      chain.transactionContextAPI.validateDeploymentCompatibility(data, (error, consent) => error ? reject(error) : resolve(consent), request.meta.cancelState, request.meta.compatibilityApprovalExpiresAt)
    })
    if (typeof approval?.assertCurrent !== 'function') throw new Error('Deployment compatibility approval is unavailable.')
    approvals.set(plan, approval)
    assertSources()
  }
  const libraryPlans = plans.filter(plan => plan !== root)
  if (libraryPlans.length) {
    if (typeof chain.transactionContextAPI.confirmAutomaticLibraryDeployment !== 'function') throw uiError('Automatic library deployment confirmation is unavailable. Nothing was sent.')
    const disclosure = Object.freeze({ count: libraryPlans.length, libraries: Object.freeze(libraryPlans.map(plan => plan.identity)) })
    await chain.transactionContextAPI.confirmAutomaticLibraryDeployment(disclosure, assertSources)
    assertSources()
    for (const approval of approvals.values()) approval.assertCurrent()
  }
  let possibleEffects = false; let lastFailure; let settled = false
  const transactions = []
  const boundPlans = new WeakMap()
  const shortReasons = new Map([
    ['Deployment cancelled. Nothing was sent.', 'Deployment cancelled.'],
    ['Deployment context changed or the request was cancelled. Nothing was sent.', 'Deployment context changed or the request was cancelled.'],
    ['Transaction approval or resource estimate expired. Run preflight again. Nothing was sent.', 'Transaction approval or resource estimate expired. Run preflight again.']
  ])
  function formatFailure (error, display) {
    if (!possibleEffects) return error
    const reason = isUiError(error) && shortReasons.has(error.message) ? uiMessage(shortReasons.get(error.message)) : display || uiErrorMessage(error)
    lastFailure = uiError('Earlier library transactions may already have been sent. The current transaction was not submitted: {reason}', { reason })
    return lastFailure
  }
  function bind (data, main) {
    if (settled) throw changed()
    const plan = main ? root : plans.find(item => item.abi === data.contractABI && item !== root)
    if (!plan || !approvals.has(plan)) throw changed()
    boundPlans.set(data, plan)
    registerDeploymentConsent(data, {
      acknowledged: approvals.get(plan).acknowledged === true,
      assertCurrent: () => {
        if (settled) throw uiError('Deployment context changed or the request was cancelled. Nothing was sent.')
        assertSources()
        for (const approval of approvals.values()) approval.assertCurrent()
        const expected = linkedCode(plan)
        if (main && (JSON.stringify(data.funAbi) !== JSON.stringify(snapshot.constructor) || JSON.stringify(data.funArgs) !== JSON.stringify(encodedConstructor.funArgs) || data.rawConstructorArgs !== encodedConstructor.rawConstructorArgs)) throw changed()
        if (data.runtimeSourceMap !== undefined && data.runtimeSourceMap !== plan.frozen.evm.deployedBytecode?.sourceMap) throw changed()
        if (hex(data.dataHex) !== hex(expected + (main ? constructorArgs : '')) || ![hex(plan.code), hex(expected)].includes(hex(data.contractBytecode)) || data.contractName !== plan.name || data.contractABI !== plan.abi || JSON.stringify(data.deployedBytecode) !== JSON.stringify(plan.frozen.evm.deployedBytecode) || data.creationSourceMap !== plan.frozen.evm.bytecode.sourceMap) throw changed()
      },
      formatFailure
    })
  }
  return {
    args: snapshot.args,
    constructor: snapshot.constructor,
    meta: request.meta,
    beforeBuild: assertSources,
    bind,
    libraryResult: (data, error, result, submissionPossible) => {
      possibleEffects ||= submissionPossible
      const rawHash = result?.transactionHash || result?.txid || result?.txID
      const transactionHash = typeof rawHash === 'string' ? rawHash : rawHash?.toString('hex')
      const plan = boundPlans.get(data)
      if (/^(?:0x)?[0-9a-f]{64}$/i.test(transactionHash || '')) transactions.push({ library: plan?.identity, contractName: data.contractName, transactionHash, contractAddress: result?.receipt?.contractAddress?.toString('hex') })
      if (!error && (result?.receipt?.status === false || result?.receipt?.status === '0x0')) throw uiError('Library transaction execution failed.')
      if (!error && !result?.receipt?.contractAddress) throw uiError('The library deployment receipt is incomplete. Inspect the existing transaction before retrying.')
      if (!error && result?.receipt?.contractAddress) {
        if (!plan?.identity) throw changed()
        addresses.set(plan.identity, addressHex(result.receipt.contractAddress))
      }
    },
    finish: (error, result) => {
      settled = true
      if (error && possibleEffects) {
        if (!lastFailure || !String(error.message || error).includes(lastFailure.message)) error = uiError('Earlier library transactions may already have been sent. {reason}', { reason: uiErrorMessage(error) })
        result = { ...result, priorTransactions: true, libraryTransactions: transactions }
      }
      return { error, result }
    }
  }
}
module.exports = { captureDeploymentPayment, prepareDeploymentOperation }
