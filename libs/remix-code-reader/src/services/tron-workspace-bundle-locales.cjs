/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Import refusals are needed by lazy bundle/Gist imports and cold recovery review,
// not workbench startup. All consumers register before rendering a descriptor.
require('../../../remix-ui/i18n/runtime').registerMessages({
  'zh-CN': {
    'Import target changed after preview: {path}. No files were imported.': '导入目标在预览后发生变化：{path}。未导入任何文件。',
    'Import target is not a file: {path}': '导入目标不是文件：{path}'
  },
  'zh-TW': {
    'Import target changed after preview: {path}. No files were imported.': '匯入目標在預覽後發生變更：{path}。未匯入任何檔案。',
    'Import target is not a file: {path}': '匯入目標不是檔案：{path}'
  }
})
