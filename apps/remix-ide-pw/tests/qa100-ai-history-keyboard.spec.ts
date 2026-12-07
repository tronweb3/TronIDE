import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'

// External model only is synthetic. Fresh storage, default public controls,
// real keyboard events and completed/stopped response UI are the boundary.
test('QA100-I08 @gate: Escape closes chat history without cancelling a running reply', async ({ page }) => {
  const gateway = 'https://qa100-history-keyboard.invalid'
  const endpoint = `${gateway}/v1/messages`
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  let calls = 0
  const releases: (() => void)[] = []
  await page.route(endpoint, async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const requestNumber = ++calls
    if (requestNumber > 1) await new Promise<void>(resolve => { releases[requestNumber] = resolve })
    await route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({
      id: `qa-history-${requestNumber}`, type: 'message', role: 'assistant',
      content: [{ type: 'text', text: `QA100-keyboard-finished-${requestNumber}` }],
      stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }
    }) }).catch(() => {})
  })
  try {
    await blockCompilerSources(page)
    await gotoHome(page)
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-history-key')
    await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
    await page.locator('[data-id="aiStreamingToggle"]').uncheck()
    await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
    const input = page.locator('.textarea-wrapper textarea')
    const trigger = page.getByRole('button', { name: 'Chat history actions', exact: true })
    const chat = page.locator('.chat-content-wrapper')
    await input.fill('QA100-completed-control')
    await input.press('Enter')
    await expect(chat).toContainText('QA100-keyboard-finished-1')
    // Idle control: ordinary click keeps focus on the trigger.
    await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await trigger.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toBeFocused()
    for (const [index, focusMenuItem] of [false, true].entries()) {
      const requestNumber = index + 2
      await input.fill(`QA100-keep-request-${requestNumber}`)
      await input.press('Enter')
      await expect.poll(() => calls).toBe(requestNumber)
      await trigger.click()
      await expect(trigger).toHaveAttribute('aria-expanded', 'true')
      if (focusMenuItem) await page.getByRole('menuitem', { name: 'Download chat history', exact: true }).press('Escape')
      else await trigger.press('Escape')
      await expect(trigger).toHaveAttribute('aria-expanded', 'false')
      await expect(trigger).toBeFocused()
      // Closing the foreground menu must not trigger the global Stop shortcut.
      releases[requestNumber]()
      await expect(chat).toContainText(`QA100-keyboard-finished-${requestNumber}`)
    }
    // The existing composer shortcut remains intentional and functional.
    await input.fill('QA100-stop-request-4')
    await input.press('Enter')
    await expect.poll(() => calls).toBe(4)
    await input.press('Escape')
    await expect(chat).toContainText('Stopped.')
    releases[4]()
    await expect(chat).not.toContainText('QA100-keyboard-finished-4')
  } finally { releases.forEach(release => release?.()) }
})
