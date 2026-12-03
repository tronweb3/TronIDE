import { test, expect } from '@playwright/test'

test.describe('AI introduction accessibility', () => {
  test('TC-AI-A11Y-001: the welcome dialog is named and traps keyboard focus', { tag: '@gate' }, async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })

    const dialog = page.locator('.usage-introduction-modal')
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    await expect(dialog).toHaveAccessibleName('Welcome to TRON IDE AI Assistant')
    await expect.poll(() => page.evaluate(() => {
      const modal = document.querySelector('.usage-introduction-modal')
      return !!modal && modal.contains(document.activeElement)
    })).toBe(true)

    for (let index = 0; index < 6; index++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => {
        const modal = document.querySelector('.usage-introduction-modal')
        return !!modal && modal.contains(document.activeElement)
      })).toBe(true)
    }
  })
})
