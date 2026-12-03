import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'

for (const viewport of [{ width: 1440, height: 685 }, { width: 390, height: 740 }]) {
  test(`B01: workspace menu keeps its final actions reachable at ${viewport.width}px`, { tag: '@gate' }, async ({ page }) => {
    await page.setViewportSize(viewport)
    await blockCompilerSources(page)
    await gotoHome(page)
    // Seed valid empty workspaces in this disposable BrowserFS instance.
    await page.evaluate(() => {
      const fs = (window as any).remixFileSystem
      for (let i = 0; i < 32; i++) fs.mkdirSync(`.workspaces/menu-qa-${i}`)
    })
    await gotoHome(page)
    await page.locator('[data-id="headerWorkspaceDropdown"]').click()
    const menu = page.locator('.header-workspace-dropdown')
    const bounds = await menu.boundingBox()
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height)
    await menu.hover()
    await page.mouse.wheel(0, 2400)
    await expect(page.locator('[data-id="headerBackupWorkspace"]')).toBeInViewport({ ratio: 1 })
    await expect(page.locator('[data-id="headerRestoreWorkspace"]')).toBeInViewport({ ratio: 1 })
    await expect(page.locator('[data-id="headerConnectLocalhost"]')).toBeInViewport({ ratio: 1 })
  })
}
