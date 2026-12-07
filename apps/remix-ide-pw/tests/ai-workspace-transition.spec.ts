import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const gateway = 'https://workspace-transition.synthetic.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

for (const transition of ['manual workspace switch', 'Review mode']) {
  test(`AI stops on ${transition} and ignores a late workspace tool response @gate`, async ({ page }) => {
    await blockCompilerSources(page)
    await gotoHome(page)
    if (transition === 'manual workspace switch') {
      await page.locator('.homeIcon[role="button"]').click()
      await page.getByRole('button', { name: 'New workspace', exact: true }).click()
      await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill('manual-destination')
      await page.locator('[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
      await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
      await expect(page.locator('#workspacesSelect')).toHaveValue('manual-destination')
      await page.locator('#workspacesSelect').selectOption('default_workspace')
      await expect(page.locator('#workspacesSelect')).toHaveValue('default_workspace')
    }
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-transition-only')
    await page.locator('[data-id="aiStreamingToggle"]').uncheck()
    await verifySyntheticToolCapabilities(page, gateway)

    let requests = 0
    let release: () => void = () => {}
    let replied = false
    const gate = new Promise<void>(resolve => { release = resolve })
    await page.route(gateway + '/**', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      requests++
      await gate
      await route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'late',
          type: 'message',
          role: 'assistant',
          model: 'synthetic',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 'late-create', name: 'create_workspace', input: { name: 'must-not-create', empty: true } }],
          usage: { input_tokens: 1, output_tokens: 1 }
        })
      })
      replied = true
    })
    try {
      const input = page.locator('.textarea-wrapper textarea')
      await input.fill('Create the synthetic workspace must-not-create.')
      await input.press('Enter')
      await expect.poll(() => requests).toBe(1)
      await expect(page.locator('[data-id="aiStopButton"]')).toBeVisible()
      if (transition === 'manual workspace switch') await page.locator('#workspacesSelect').selectOption('manual-destination')
      else {
        await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
        await page.locator('[data-id="aiReviewModeToggle"]').check()
        await expect(page.locator('[data-id="aiReviewModeToggle"]')).toBeChecked()
      }
      await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
      await expect(page.locator('.chat-content-wrapper')).toContainText('Stopped')
      release()
      await expect.poll(() => replied).toBe(true)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(page.locator('.ant-modal-confirm')).toHaveCount(0)
      await expect(page.locator('#workspacesSelect')).toHaveValue(transition === 'manual workspace switch' ? 'manual-destination' : 'default_workspace')
      expect(await page.locator('#workspacesSelect option').allTextContents()).not.toContain('must-not-create')
      expect(requests).toBe(1)
    } finally { release() }
  })
}
