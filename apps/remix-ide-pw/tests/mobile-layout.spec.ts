import { test, expect } from '@playwright/test'
import { dismissWelcomeModal } from './helpers'

test.describe('Mobile IDE layout', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('TC-LAYOUT-001 @gate: editor and primary header actions remain reachable at 390px', async ({ page }) => {
    await page.goto('/')
    await dismissWelcomeModal(page)
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })

    await expect(page.locator('[data-id="remixIdeMainPanel"]')).toBeVisible()
    await expect(page.getByRole('button', { name: 'File explorers' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Toggle AI Assistant' })).toBeVisible()
    for (const dataId of ['headerGithubConnect', 'headerWalletConnect', 'headerNotificationsButton']) {
      const control = page.locator(`[data-id="${dataId}"]`)
      await expect(control).toBeVisible()
      const rect = await control.boundingBox()
      expect(rect).not.toBeNull()
      expect(rect!.x).toBeGreaterThanOrEqual(0)
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(390)
    }

    const initialGeometry = await page.evaluate(() => {
      const main = document.querySelector('[data-id="remixIdeMainPanel"]')!.getBoundingClientRect()
      return { scrollWidth: document.documentElement.scrollWidth, viewport: window.innerWidth, mainLeft: main.left, mainRight: main.right }
    })
    expect(initialGeometry.scrollWidth).toBeLessThanOrEqual(initialGeometry.viewport)
    expect(initialGeometry.mainLeft).toBeLessThan(390)
    expect(initialGeometry.mainRight).toBeGreaterThan(0)

    await page.locator('#icon-panel [plugin="filePanel"]').click()
    await expect(page.locator('[data-id="remixIdeSidePanel"]')).toBeVisible()
    const panel = await page.locator('[data-id="remixIdeSidePanel"]').boundingBox()
    expect(panel).not.toBeNull()
    expect(panel!.x).toBeGreaterThanOrEqual(0)
    expect(panel!.x + panel!.width).toBeLessThanOrEqual(390)
  })
})
