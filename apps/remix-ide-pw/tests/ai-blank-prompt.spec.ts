import { test, expect } from '@playwright/test'
import { blockCompilerSources, dismissAnalyticsConsent } from './helpers'

// No attachments exist in this composer. Exercise both supported context modes
// without changing their source bytes or the non-empty guided-task prompts.
for (const context of ['None', 'Current file']) test(`whitespace-only AI drafts stay local with ${context}`, { tag: '@gate' }, async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  const gateway = 'https://qa-blank-draft.invalid'
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
  const requests: any[] = []
  const origin = new URL(baseURL!).origin
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({
      id: 'qa-blank', type: 'message', role: 'assistant', model: 'qa-model',
      content: [{ type: 'text', text: 'VALID-DRAFT-REPLY' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }
    }) })
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30_000 })
  await dismissAnalyticsConsent(page)
  if (context === 'Current file') {
    const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
    if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
    await file.click()
  }
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-blank-draft-only')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  if (context === 'Current file') {
    await page.locator('[data-id="aiContextSelect"] .ant-select').click()
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'Uses the current file in the editor as context' }).click()
    await expect(page.locator('[data-id="aiContextSelect"] .ant-select-selection-item')).toHaveText('Current file')
  }
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
  const input = page.locator('.textarea-wrapper textarea')
  for (const blank of ['', '   ', '\n\t \n', '\u3000']) {
    await input.fill(blank)
    await expect(page.locator('[data-id="aiSendButton"]')).toBeDisabled()
    await input.press('Enter')
    await expect(input).toHaveValue(blank)
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  }
  // Negative window after genuine key events; no response delay is simulated.
  await page.waitForTimeout(300)
  expect(requests).toHaveLength(0)
  const prompt = '  Preserve this valid question and its trailing spaces.  '
  await input.fill(prompt)
  await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
  if (context === 'None') await input.press('Enter')
  else await page.locator('[data-id="aiSendButton"]').click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('VALID-DRAFT-REPLY')
  expect(requests).toHaveLength(1)
  const content = requests[0].messages.at(-1).content
  expect(content.endsWith(prompt)).toBe(true)
  if (context === 'None') expect(content).toBe(prompt)
  else expect(content).toContain('contract Storage')
})
