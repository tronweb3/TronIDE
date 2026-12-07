import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'

for (const width of [390, 1440]) {
  test(`QA100-I10 @gate: layout hints preserve real pointer and keyboard actions at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await blockCompilerSources(page)
    await gotoHome(page)
    const panel = page.locator('[data-id="remixIdeAiPanel"]')
    const toggle = page.locator('[data-id="headerToggleAiPanel"]')
    if (!await panel.isVisible()) await toggle.click()
    // Older deployed consent layering could intercept the helper's first
    // welcome click; complete that public choice without force-clicking.
    const welcome = page.locator('.usage-introduction-modal .btns-wrapper button')
    if (await welcome.isVisible()) await welcome.click()
    await expect(welcome).toBeHidden()
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-TW')
    const controls = [
      ['headerToggleSidePanel', '顯示或隱藏側邊面板'],
      ['headerToggleBottomPanel', '顯示或隱藏底部面板'],
      ['headerToggleAiPanel', '顯示或隱藏 AI 面板']
    ]
    for (const [id, label] of controls) {
      const control = page.locator(`[data-id="${id}"]`)
      await expect(control).toHaveAccessibleName(label)
      await control.hover()
      const hint = page.getByRole('tooltip', { name: label, exact: true })
      await expect(hint).toBeVisible()
      await expect(hint).toHaveCSS('pointer-events', 'none')
    }
    await toggle.click()
    await expect(panel).toBeHidden()
    await toggle.click()
    await expect(panel).toBeVisible()
    await expect(page.getByRole('tooltip', { name: '顯示或隱藏 AI 面板', exact: true })).toBeVisible()
    const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
    await expect(header).toHaveAttribute('aria-expanded', 'true')
    const rect = (await header.boundingBox())!
    // Use actual pointer motion/clicks, not forced clicks or locator hit-test
    // retries: the visible tooltip overlapped this point on narrow screens.
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await expect(header).toHaveAttribute('aria-expanded', 'false')
    await page.mouse.move(10, 400)
    await page.locator('[data-id="headerInterfaceLanguage"]').focus()
    for (const [id] of controls) {
      await page.keyboard.press('Tab')
      await expect(page.locator(`[data-id="${id}"]`)).toBeFocused()
    }
    await page.keyboard.press('Space')
    await expect(panel).toBeHidden()
    await page.keyboard.press('Space')
    await expect(panel).toBeVisible()
  })
}
