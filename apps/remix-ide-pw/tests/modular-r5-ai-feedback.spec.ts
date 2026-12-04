import { test, expect } from '@playwright/test'
import { gotoHome, readSavedFile, blockCompilerSources } from './helpers'
import { GW, cors, setKeyAndGateway, verifyMockToolCapability, ask } from './fixtures/modular-r5-ai'
import fs from 'node:fs'
test.beforeEach(async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
})
test('unchecked model capability has an actionable visible read-only explanation', async ({ page }, info) => {
  await setKeyAndGateway(page)
  await expect(page.locator('[data-id="aiWorkspaceActionsToggle"]')).toBeChecked()
  await expect(page.locator('[data-id="aiAdvancedSettings"]')).not.toHaveAttribute('open', '')
  await page.locator('.ai-topset-wrapper').screenshot({ path: info.outputPath('write-toggle.png') })
  await expect(page.locator('[data-id="aiWorkspaceCapabilityHint"]')).toBeVisible()
  await page.getByRole('button', { name: 'Review capability check', exact: true }).click()
  await expect(page.locator('[data-id="aiCheckCapabilities"]')).toBeVisible()
})
test('approved write remains clearly completed after the following provider request fails', async ({ page }, info) => {
  await setKeyAndGateway(page)
  await verifyMockToolCapability(page)
  let requests = 0
  await page.route(GW + '/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    requests++
    if (requests === 1)
      return route.fulfill({
        status: 200,
        headers: cors,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'r5',
          type: 'message',
          role: 'assistant',
          model: 'qa',
          content: [
            {
              type: 'tool_use',
              id: 'c1',
              name: 'create_file',
              input: { path: 'r5-approved.txt', content: 'R5 approved write' }
            }
          ],
          stop_reason: 'tool_use',
          usage: { input_tokens: 1, output_tokens: 1 }
        })
      })
    return route.fulfill({
      status: 400,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { type: 'invalid_request_error', message: 'R5 synthetic failure after completed write' }
      })
    })
  })
  await ask(page, 'Create r5-approved.txt with the supplied test content.')
  const approval = page.locator('.ant-modal-confirm').filter({ hasText: 'Create r5-approved.txt?' })
  await expect(approval).toBeVisible({ timeout: 20000 })
  await approval.locator('.ant-btn-primary').click()
  await expect.poll(() => readSavedFile(page, 'r5-approved.txt')).toBe('R5 approved write')
  await expect(page.locator('.chat-content-wrapper')).toContainText('R5 synthetic failure after completed write')
  fs.writeFileSync(info.outputPath('visible.txt'), await page.locator('.chat-content-wrapper').innerText())
  await page.locator('.chat-content-wrapper').screenshot({ path: info.outputPath('partial-success.png') })
  await expect(page.locator('[data-id="aiWriteOutcome"]').last()).toContainText('Approved changes are complete')
})

test('session-budget refusal explains its local recovery in Chinese without contacting the provider', async ({
  page
}, info) => {
  await setKeyAndGateway(page)
  let calls = 0
  await page.route(GW + '/**', async (route) => {
    calls++
    return route.abort()
  })
  await page.locator('#headerInterfaceLanguage').selectOption('zh-CN')
  await page.locator('[data-id="aiAdvancedSettings"] > summary').click()
  await page.locator('[data-id="aiTokenBudgetInput"]').fill('1')
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await ask(page, '测试本地预算限制，不发送请求。')
  await expect(page.locator('.chat-content-wrapper .error-item')).toContainText(/budget|预算/)
  expect(calls).toBe(0)
  fs.writeFileSync(info.outputPath('budget-visible.txt'), await page.locator('.chat-content-wrapper').innerText())
  await page.locator('.chat-content-wrapper').screenshot({ path: info.outputPath('budget-error.png') })
  await expect(page.locator('.chat-content-wrapper')).toContainText('高级设置')
})
