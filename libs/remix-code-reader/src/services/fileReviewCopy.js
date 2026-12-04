/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import runtime from '../../../remix-ui/i18n/runtime.js'

export const FILE_REVIEW_TITLE = 'Review file before sending to AI'
export const FILE_REVIEW_BODY = 'File: {path}\n\nThis file contains an ambiguous credential-like expression. It may be source code or a secret. Allow this exact file content to be sent to the current AI provider for this request only? No other files are approved.'
export const AI_SOURCE_WITHHELD = 'AI diagnostics could not be verified against their source inputs. No diagnostic content was shared.'
export const FILE_REVIEW_REJECTED = 'File review was declined or changed. No file content was shared.'
export const FILE_REVIEW_WARNING = 'Ambiguous credential-like expression: review this file before sharing.'
runtime.registerMessages({
  'zh-CN': {
    [AI_SOURCE_WITHHELD]: '无法根据源码输入核实 AI 诊断内容，未分享任何诊断内容。',
    [FILE_REVIEW_TITLE]: '发送给 AI 前复核文件',
    [FILE_REVIEW_BODY]: '文件：{path}\n\n此文件包含含义不明确的疑似凭据表达式，可能是源码，也可能是秘密。是否仅允许本次请求将此文件的确切内容发送给当前 AI 服务商？不授权其他文件。',
    [FILE_REVIEW_REJECTED]: '文件复核被拒绝或上下文已改变，未分享任何文件内容。',
    [FILE_REVIEW_WARNING]: '含义不明确的疑似凭据表达式：分享前请复核此文件。',
    'Send this file': '发送此文件',
    'File: {path}': '文件：{path}'
  },
  'zh-TW': {
    [AI_SOURCE_WITHHELD]: '無法根據原始碼輸入確認 AI 診斷內容，未分享任何診斷內容。',
    [FILE_REVIEW_TITLE]: '傳送給 AI 前複核檔案',
    [FILE_REVIEW_BODY]: '檔案：{path}\n\n此檔案包含含義不明確的疑似憑證運算式，可能是原始碼，也可能是秘密。是否僅允許本次請求將此檔案的確切內容傳送給目前 AI 服務商？不授權其他檔案。',
    [FILE_REVIEW_REJECTED]: '檔案複核遭拒絕或上下文已改變，未分享任何檔案內容。',
    [FILE_REVIEW_WARNING]: '含義不明確的疑似憑證運算式：分享前請複核此檔案。',
    'Send this file': '傳送此檔案',
    'File: {path}': '檔案：{path}'
  }
})

export const fileReviewWarning = path => ({ path, reason: FILE_REVIEW_WARNING })
