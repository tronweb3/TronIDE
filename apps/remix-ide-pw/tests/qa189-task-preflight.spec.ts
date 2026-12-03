import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

test('QA189 default write task explains missing capability before any request; verified retry executes', { tag: '@gate' }, async ({ page }) => {
  const gateway = 'https://qa189.invalid'
  let requests = 0
  await blockCompilerSources(page)
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } })
    requests++
    const content = requests === 1 ? [{ type: 'tool_use', id: 'list', name: 'list_files', input: {} }] : [{ type: 'text', text: 'QA189-VERIFIED-TASK' }]
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, contentType: 'application/json', body: JSON.stringify({ id: 'task', type: 'message', role: 'assistant', model: 'qa', content, stop_reason: requests === 1 ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  await gotoHome(page)
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-no-paid-model')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
  await page.locator('[data-id="landingAiTaskCodeTest"]').click()
  await expect(page.locator('[data-id="aiRequestNotice"]')).toContainText('No request was sent')
  expect(requests).toBe(0)
  await verifySyntheticToolCapabilities(page, gateway)
  await page.locator('[data-id="landingAiTaskCodeTest"]').click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA189-VERIFIED-TASK')
  expect(requests).toBe(2)
})
