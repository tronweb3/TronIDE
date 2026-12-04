/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// UI-only copy loads with this tool's existing lazy chunk, before it renders.
require('../../../../../libs/remix-ui/i18n/runtime').registerMessages({
  'zh-CN': {
    'Run read-only check': '运行只读检查',
    'Network identity unknown': '网络身份未知',
    'Node identity unavailable': '节点身份不可用',
    'Health check pending': '健康检查待执行',
    'Read-only health passed': '只读健康检查通过',
    'Read-only health failed': '只读检查失败',
    'Network: {network}': '网络：{network}',
    'Read-only health passed · {count} chain parameter(s)': '只读检查通过 · {count} 项链参数',
    'Switch to Injected TronWeb with a connected wallet to check its active FullNode.': '请连接钱包并切换到 Injected TronWeb，以检查当前 FullNode。'
  },
  'zh-TW': {
    'Run read-only check': '執行唯讀檢查',
    'Network identity unknown': '網路身分未知',
    'Node identity unavailable': '節點身分不可用',
    'Health check pending': '健康檢查待執行',
    'Read-only health passed': '唯讀健康檢查通過',
    'Read-only health failed': '唯讀檢查失敗',
    'Network: {network}': '網路：{network}',
    'Read-only health passed · {count} chain parameter(s)': '唯讀檢查通過 · {count} 項鏈參數',
    'Switch to Injected TronWeb with a connected wallet to check its active FullNode.': '請連線錢包並切換至 Injected TronWeb，以檢查目前的 FullNode。'
  }
})
