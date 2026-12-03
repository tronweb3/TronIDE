/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiError, isUiError, uiErrorMessage } = require('../../../../../../../libs/remix-ui/i18n/messages')
const { uiMessage, registerMessages } = require('../../../../../../../libs/remix-ui/i18n/runtime')
const SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const EMPTY = 'The proxy address has no contract code'
const INVALID = 'The address is not an ERC1967 proxy with a deployed implementation'
const UNAVAILABLE = 'Unable to verify the proxy contract; check the provider connection and try again'
const UNSUPPORTED = 'The selected node does not support JSON-RPC proxy verification, and its network could not be verified for a safe fallback. Use a JSON-RPC-enabled node on the intended network'
const OFFICIAL_RPC = Object.freeze({
  '00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc': 'https://api.trongrid.io/jsonrpc',
  '0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc': 'https://nile.trongrid.io/jsonrpc',
  '0000000000000000de1aa88295e1fcf982742f773e0419c5a9c134c994a9059e': 'https://api.shasta.trongrid.io/jsonrpc'
})
const BROWSER_UNAVAILABLE = 'Browser JSON-RPC proxy verification is unavailable for the selected node, and its network could not be verified for a safe fallback. Use a JSON-RPC-enabled node on the intended network'
const TIMEOUT = 'Proxy verification timed out'
const REPLACED = 'The proxy implementation changed; review the target before starting again'
const CHANGED = 'Wallet or workspace context changed; start a new proxy operation'
registerMessages({
  'zh-CN': {
    [REPLACED]: '代理实现合约已更改，请复核目标后重新发起操作',
    [EMPTY]: '代理地址没有合约代码',
    [INVALID]: '该地址不是具有已部署实现合约的 ERC1967 代理',
    [UNAVAILABLE]: '无法验证代理合约，请检查节点连接后重试',
    [BROWSER_UNAVAILABLE]: '浏览器无法通过当前节点的 JSON-RPC 验证代理，且无法核实网络以安全回退。请使用目标网络上支持 JSON-RPC 的节点',
    [UNSUPPORTED]: '当前节点不支持 JSON-RPC 代理验证，且无法核实其网络以安全回退。请使用目标网络上支持 JSON-RPC 的节点',
    [TIMEOUT]: '代理验证超时',
    [CHANGED]: '钱包或工作区上下文已更改，请重新发起代理操作',
    '{reason}. No transaction was sent.': '{reason}，未发送任何交易。',
    '{reason}. The implementation may already be deployed. No upgrade transaction was sent.': '{reason}。实现合约可能已经部署，未发送升级交易。'
  },
  'zh-TW': {
    [REPLACED]: '代理實作合約已變更，請複核目標後重新發起操作',
    [EMPTY]: '代理位址沒有合約程式碼',
    [INVALID]: '該位址不是具有已部署實作合約的 ERC1967 代理',
    [UNAVAILABLE]: '無法驗證代理合約，請檢查節點連線後重試',
    [BROWSER_UNAVAILABLE]: '瀏覽器無法透過目前節點的 JSON-RPC 驗證代理，且無法確認網路以安全切換備援。請使用目標網路上支援 JSON-RPC 的節點',
    [UNSUPPORTED]: '目前節點不支援 JSON-RPC 代理驗證，且無法確認其網路以安全切換備援。請使用目標網路上支援 JSON-RPC 的節點',
    [TIMEOUT]: '代理驗證逾時',
    [CHANGED]: '錢包或工作區上下文已變更，請重新發起代理操作',
    '{reason}. No transaction was sent.': '{reason}，未傳送任何交易。',
    '{reason}. The implementation may already be deployed. No upgrade transaction was sent.': '{reason}。實作合約可能已經部署，未傳送升級交易。'
  }
})
function proxyTargetMessage (error, afterImplementation = false) {
  const reason = isUiError(error) ? uiErrorMessage(error) : uiMessage(UNAVAILABLE)
  return uiMessage(afterImplementation
    ? '{reason}. The implementation may already be deployed. No upgrade transaction was sent.'
    : '{reason}. No transaction was sent.', { reason })
}
async function inspectProxyTarget (chain, address, assertCurrent, expectedImplementation) {
  let active = true; let timer; let id = 0; let official; let controller
  const unsupported = Symbol('proxyJSONRPCUnsupported')
  const browserUnsupported = Symbol('proxyBrowserJSONRPCUnavailable')
  const current = () => {
    if (!active) throw uiError(TIMEOUT)
    try { assertCurrent() } catch (_) { throw uiError(CHANGED) }
  }
  const client = chain.web3(); const vm = chain.getProvider() === 'vm'
  const read = async (method, params) => {
    current()
    let value
    if (vm) value = await client.eth[method === 'eth_getCode' ? 'getCode' : 'getStorageAt'](...params)
    else {
      const requestId = ++id
      const body = { jsonrpc: '2.0', id: requestId, method, params }
      let response
      if (official) {
        const result = await official.fetch(official.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal: controller.signal
        })
        current()
        if (!result.ok) throw uiError(UNAVAILABLE)
        response = await result.json()
      } else {
        try { response = await client.fullNode.request('jsonrpc', body, 'post') } catch (error) {
          current()
          // Capability evidence, not an English message or a network/auth error.
          if ([404, 405, 501].includes(error?.response?.status)) throw unsupported
          // Axios XHR hides CORS response status. This is transport evidence,
          // not proof of node incapability: still require a fresh genesis below.
          if (error?.isAxiosError === true && error.code === 'ERR_NETWORK' && !error.response && error.request?.status === 0) throw browserUnsupported
          throw error
        }
      }
      current()
      if (!response || response.jsonrpc !== '2.0' || response.id !== requestId) throw uiError(UNAVAILABLE)
      if (response.error) {
        if (Object.hasOwn(response, 'result')) throw uiError(UNAVAILABLE)
        if (!official && response.error.code === -32601) throw unsupported
        throw uiError(UNAVAILABLE)
      }
      value = response.result
    }
    current()
    return value
  }
  const hasCode = async target => {
    const code = await read('eth_getCode', [target, 'latest'])
    if (typeof code !== 'string' || !/^0x(?:[\da-f]{2})*$/i.test(code)) throw uiError(UNAVAILABLE)
    return code.length > 2
  }
  const inspect = async () => {
    current()
    if (!await hasCode(address)) throw uiError(EMPTY)
    const word = await read('eth_getStorageAt', [address, SLOT, 'latest'])
    if (typeof word !== 'string' || !/^0x0{24}[\da-f]{40}$/i.test(word)) throw uiError(INVALID)
    const implementation = '0x' + word.slice(-40).toLowerCase()
    if (/^0x0{40}$/.test(implementation) || implementation === address.toLowerCase() || !await hasCode(implementation)) throw uiError(INVALID)
    if (expectedImplementation && implementation !== expectedImplementation.toLowerCase()) throw uiError(REPLACED)
    return implementation
  }
  const work = async () => {
    let browserUnavailable = false
    try { return await inspect() } catch (error) {
      if (error !== unsupported && error !== browserUnsupported) throw error
      browserUnavailable = error === browserUnsupported
    }
    const unavailable = browserUnavailable ? BROWSER_UNAVAILABLE : UNSUPPORTED
    current()
    // Do not use cached network labels or guess from a custom node's hostname.
    // This fresh probe is bound to the same captured client and total deadline.
    let block
    // A rejected probe is a connection failure, not evidence that the node
    // lacks JSON-RPC. Only a completed but unknown genesis uses that guidance.
    // Read the response before TronWeb's getBlock normalizer: it throws for
    // HTTP-successful empty bodies, conflating absence with transport failure.
    try { block = await client.fullNode.request('wallet/getblockbynum', { num: 0 }, 'post') } catch (_) { current(); throw uiError(UNAVAILABLE) }
    current()
    const url = typeof block?.blockID === 'string' && Object.hasOwn(OFFICIAL_RPC, block.blockID) ? OFFICIAL_RPC[block.blockID] : null
    if (!url) throw uiError(unavailable)
    if (typeof globalThis.fetch !== 'function') throw uiError(UNAVAILABLE)
    controller = new AbortController()
    official = { url, fetch: globalThis.fetch.bind(globalThis) }
    // A later capability failure may follow successful provider reads. Restart
    // the entire sequence rather than mixing those with official-node results.
    return inspect()
  }
  try {
    return await Promise.race([work(), new Promise((resolve, reject) => { timer = setTimeout(() => { active = false; reject(uiError(TIMEOUT)) }, 10000) })])
  } catch (error) { throw isUiError(error) ? error : uiError(UNAVAILABLE) } finally { active = false; clearTimeout(timer); controller?.abort() }
}
module.exports = { inspectProxyTarget, proxyTargetMessage }
