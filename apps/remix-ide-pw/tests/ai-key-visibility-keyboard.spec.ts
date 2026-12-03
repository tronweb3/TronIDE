import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.routeWebSocket('**/*', (socket) => socket.close())
  await blockCompilerSources(page)
})

for (const key of ['Enter', 'Space']) {
  test(`API key visibility supports Tab and ${key} without changing mouse or blur behavior`, { tag: '@gate' }, async ({ page }) => {
    await gotoHome(page)
    const input = page.locator('[data-id="aiApiKeyInput"]')
    const eye = page.locator('.ai-topset-wrapper .eye')
    const endpoint = page.locator('[data-id="aiBaseUrlInput"]')
    await input.fill('qa-synthetic-keyboard-only')
    await expect(input).toHaveAttribute('type', 'password')

    await input.press('Tab')
    await expect(eye).toBeFocused()
    await expect(eye).toHaveAccessibleName('Show API key')
    await expect(eye).toHaveAttribute('aria-pressed', 'false')
    await page.keyboard.press(key)
    await expect(input).toHaveAttribute('type', 'text')
    await expect(eye).toHaveAccessibleName('Hide API key')
    await expect(eye).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press(key)
    await expect(input).toHaveAttribute('type', 'password')
    await page.keyboard.press(key)
    await expect(input).toHaveAttribute('type', 'text')
    await page.keyboard.press('Tab')
    await expect(endpoint).toBeFocused()
    await expect(input).toHaveAttribute('type', 'password')

    // Mouse activation keeps input focus, so the existing blur remask still applies.
    await input.click()
    await eye.click()
    await expect(input).toBeFocused()
    await expect(input).toHaveAttribute('type', 'text')
    await endpoint.click()
    await expect(input).toHaveAttribute('type', 'password')

    await page.getByRole('combobox', { name: 'Interface language' }).selectOption('zh-CN')
    await expect(eye).toHaveAccessibleName('显示 API 密钥')
    await input.click()
    await input.press('Tab')
    await page.keyboard.press(key)
    await expect(eye).toHaveAccessibleName('隐藏 API 密钥')
    await expect(eye).toHaveAttribute('aria-pressed', 'true')
  })
}
