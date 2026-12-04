import { test, expect } from '@playwright/test'
import { blockCompilerSources, dismissAnalyticsConsent } from './helpers'

for (const action of ['Enter', 'Space', 'mouse']) test(`missing-key retry works with ${action}`, { tag: '@gate' }, async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)
  const gateway = 'https://qa-key-retry.invalid'
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
  const origin = new URL(baseURL!).origin
  let requests = 0
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests++
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({
      id: 'qa-retry', type: 'message', role: 'assistant', model: 'qa-model',
      content: [{ type: 'text', text: 'RECOVERED-WITH-CONFIGURED-KEY' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }
    }) })
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30_000 })
  await dismissAnalyticsConsent(page)
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('Retry this question after configuring the key.')
  await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
  await input.press('Enter')
  const retry = page.locator('.chat-set-reminder-item .re-submit')
  await expect(retry).toHaveText('try again.')
  expect(requests).toBe(0)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-retry-key-only')
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()

  if (action === 'mouse') await retry.click()
  else {
    // Start at a real clicked control and use actual keyboard navigation, not
    // HTMLElement.focus(), so a non-focusable click-only span cannot pass.
    await input.click()
    const navigation: unknown[] = []
    let reachedRetry = false
    for (let index = 0; index < 100; index++) {
      await page.keyboard.press(action === 'Enter' ? 'Shift+Tab' : 'Tab')
      const state = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement
        return {
          tag: active.tagName, label: active.getAttribute('aria-label'),
          retry: active.matches('.chat-set-reminder-item .re-submit'),
          input: active.matches('.textarea-wrapper textarea')
        }
      })
      navigation.push(state)
      if (state.retry) { reachedRetry = true; break }
      if (state.input) break
    }
    await info.attach('real-keyboard-navigation', { body: JSON.stringify(navigation), contentType: 'application/json' })
    expect(reachedRetry, 'Retry must be reachable by ordinary keyboard navigation').toBe(true)
    await expect(retry).toBeFocused()
    await page.keyboard.press(action)
  }
  await expect(page.locator('.chat-content-wrapper')).toContainText('RECOVERED-WITH-CONFIGURED-KEY')
  expect(requests).toBe(1)
})
