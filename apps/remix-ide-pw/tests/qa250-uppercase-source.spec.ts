import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources, ensureFilePanel, lintAnnotations } from './helpers'

test('QA250 uppercase SOL keeps lint and editor AI completion', { tag: '@gate' }, async ({ page }) => {
  let requests = 0
  const gateway = 'https://qa250-completion.invalid'
  await blockCompilerSources(page)
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } })
    requests++
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, contentType: 'application/json', body: JSON.stringify({ id: 'complete', type: 'message', role: 'assistant', model: 'qa', content: [{ type: 'text', text: 'uint256 upperCaseCompletion = 7;' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Upper.SOL', mimeType: 'text/plain', buffer: Buffer.from('pragma solidity ^0.8.0;\ncontract Upper {\n uint256 value;\n}') })
  await page.locator('[data-id="treeViewLitreeViewItemUpper.SOL"]').click()
  await expect.poll(() => lintAnnotations(page)).not.toHaveLength(0)
  expect((await lintAnnotations(page)).some(x => /state-visibility/.test(x.text))).toBe(true)
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-completion-only')
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await page.locator('#input .ace_text-input').focus()
  await page.keyboard.press('Control+Space')
  await expect.poll(() => requests).toBe(1)
  await expect(page.locator('.ace_autocomplete')).toContainText('upperCaseCompletion')
})
