/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Project-only copy travels with the lazy hand-off service, not startup.
const warning = 'This project bundle is incomplete; inspect missing and reproduction fields before attempting a local build.'
require('../../../remix-ui/i18n/runtime').registerMessages({
  'zh-CN': { [warning]: '此项目包不完整；尝试本地构建前，请检查缺少项和复现说明。' },
  'zh-TW': { [warning]: '此專案套件不完整；嘗試本機建置前，請檢查缺少項目和重現說明。' }
})
