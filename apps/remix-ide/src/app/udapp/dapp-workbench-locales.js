/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Validation copy belongs to the existing lazy DApp UI, not the startup bundle.
require('../../../../../libs/remix-ui/i18n/runtime').registerMessages({
  'zh-CN': {
    '{path} appears to contain a credential or secret-shaped value.': '{path} 中疑似包含凭据，请移除后再导出。',
    '{path} contains an unprefixed 32-byte value. Check that it is not a private key before sharing.': '{path} 中包含不带前缀的 32 字节值，分享前请确认它不是私钥。',
    'Invalid ABI parameter. Use the original compiler ABI.': 'ABI 参数无效，请使用编译器生成的原始 ABI。',
    'Invalid ABI parameter type. Use the original compiler ABI.': 'ABI 参数类型无效，请使用编译器生成的原始 ABI。',
    'The DApp generator does not support function-type ABI parameters. Use an interface without function parameters.': 'DApp 生成器暂不支持 ABI 中的 function 类型参数，请使用不含此类型参数的合约接口。',
    'Invalid ABI indexed flag. Use the original compiler ABI.': 'ABI indexed 标记无效，请使用布尔值。',
    'Invalid ABI state mutability. Use the original compiler ABI.': 'ABI 读写类型无效，请使用编译器生成的原始 ABI。',
    'ABI flags must be true or false, not text. Use the original compiler ABI.': 'ABI 标记必须是 true 或 false，不能是文本。请使用原始 ABI。',
    'Conflicting ABI flags. Use the original compiler ABI.': 'ABI 读写标记不一致，请使用编译器生成的原始 ABI。',
    'ABI inputs and outputs must be arrays. Use the original compiler ABI.': 'ABI 输入和输出必须是数组，请使用原始 ABI。',
    'The ABI contains duplicate function signatures. Use the original compiler ABI.': 'ABI 包含重复函数，请使用编译器生成的原始 ABI。',
    'Generated DApp files exceed the size limit. Use a smaller ABI before generating.': '生成的 DApp 文件过大，请减少 ABI 内容后重新生成。',
    'The generated preview could not be read. Regenerate the project.': '无法读取生成的预览，请重新生成工程。',
    'app.js settings do not match dapp-manifest.json. Regenerate the project before previewing or downloading.': 'app.js 与 dapp-manifest.json 的设置不一致，请重新生成工程后再预览或下载。',
    'preview.html settings do not match dapp-manifest.json. Regenerate the project before previewing or downloading.': 'preview.html 与 dapp-manifest.json 的设置不一致，请重新生成工程后再预览或下载。'
  },
  'zh-TW': {
    '{path} appears to contain a credential or secret-shaped value.': '{path} 中疑似包含憑證，請移除後再匯出。',
    '{path} contains an unprefixed 32-byte value. Check that it is not a private key before sharing.': '{path} 中包含不帶前綴的 32 位元組值，分享前請確認它不是私鑰。',
    'Invalid ABI parameter. Use the original compiler ABI.': 'ABI 參數無效，請使用編譯器產生的原始 ABI。',
    'Invalid ABI parameter type. Use the original compiler ABI.': 'ABI 參數類型無效，請使用編譯器產生的原始 ABI。',
    'The DApp generator does not support function-type ABI parameters. Use an interface without function parameters.': 'DApp 產生器暫不支援 ABI 中的 function 類型參數，請使用不含此類型參數的合約介面。',
    'Invalid ABI indexed flag. Use the original compiler ABI.': 'ABI indexed 標記無效，請使用布林值。',
    'Invalid ABI state mutability. Use the original compiler ABI.': 'ABI 讀寫類型無效，請使用編譯器產生的原始 ABI。',
    'ABI flags must be true or false, not text. Use the original compiler ABI.': 'ABI 標記必須是 true 或 false，不能是文字。請使用原始 ABI。',
    'Conflicting ABI flags. Use the original compiler ABI.': 'ABI 讀寫標記不一致，請使用編譯器產生的原始 ABI。',
    'ABI inputs and outputs must be arrays. Use the original compiler ABI.': 'ABI 輸入和輸出必須是陣列，請使用原始 ABI。',
    'The ABI contains duplicate function signatures. Use the original compiler ABI.': 'ABI 包含重複函式，請使用編譯器產生的原始 ABI。',
    'Generated DApp files exceed the size limit. Use a smaller ABI before generating.': '產生的 DApp 檔案過大，請減少 ABI 內容後重新產生。',
    'The generated preview could not be read. Regenerate the project.': '無法讀取產生的預覽，請重新產生專案。',
    'app.js settings do not match dapp-manifest.json. Regenerate the project before previewing or downloading.': 'app.js 與 dapp-manifest.json 的設定不一致，請重新產生專案後再預覽或下載。',
    'preview.html settings do not match dapp-manifest.json. Regenerate the project before previewing or downloading.': 'preview.html 與 dapp-manifest.json 的設定不一致，請重新產生專案後再預覽或下載。'
  }
})
