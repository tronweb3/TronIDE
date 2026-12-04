/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const message = 'Wallet or workspace context changed. Start a new transaction after reviewing the current network and account.'
require('../../../../../libs/remix-ui/i18n/runtime').registerMessages({
  'zh-CN': { [message]: '钱包或工作区上下文已变化。请核对当前网络和账户后发起一笔新交易。' },
  'zh-TW': { [message]: '錢包或工作區環境已變更。請確認目前網路和帳戶後發起一筆新交易。' }
})

// Retrying is a new write, not a status query. Bind it to the original wallet
// object, account, endpoint and execution generation, including away-and-back.
function captureRetryContext (host) {
  const snapshot = () => {
    try {
      const context = host._deploymentExecutionContext()
      const account = host.settingsUI?.getSelectedAccount?.()
      const wallet = context.provider === 'vm' ? null : host.blockchain.web3()
      const network = context.provider === 'vm' ? 'vm' : context.network?.id
      const endpoint = wallet?.fullNode?.host || wallet?.fullNode?.url
      if (!context.provider || !account || !context.workspace || !Number.isSafeInteger(context.contextEpoch) || context.contextEpoch < 0 || !network || network === 'unknown' || (context.provider !== 'vm' && (!wallet || !endpoint))) return null
      return [context.provider, context.contextEpoch, network, context.vmProfile, context.workspace, account, wallet, wallet?.defaultAddress?.base58, endpoint]
    } catch (_) { return null }
  }
  const original = snapshot()
  return () => {
    const current = snapshot()
    return Boolean(original && current && original.every((value, index) => value === current[index]))
  }
}

module.exports = { captureRetryContext }
