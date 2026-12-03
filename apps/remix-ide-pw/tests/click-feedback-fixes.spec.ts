import { test, expect } from '@playwright/test'
import { gotoHome } from './helpers'

test('CF-001: clicking or keyboard-activating the current Home tab has visible feedback', async ({ page }) => {
  await gotoHome(page)
  const home = page.locator('remix-tab .title').filter({ hasText: /^Home$/ })
  await home.click()
  const toast = page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'Already viewing Home.' })
  await expect(toast).toBeVisible()
  await toast.locator('[data-id="tooltipCloseButton"]').click()
  await expect(toast).toHaveCount(0)
  await home.focus()
  await page.keyboard.press('Enter')
  await expect(toast).toBeVisible()
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible()
})

test('CF-002: empty search refresh is disabled with a reason, normal refresh still works', async ({ page }) => {
  await gotoHome(page)
  await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  const refresh = page.locator('[data-id="globalSearchRefresh"]')
  const input = page.locator('[data-id="globalSearchInput"]')
  await expect(refresh).toBeDisabled()
  await expect(refresh).toHaveAttribute('title', 'Type a keyword to search across workspace files')
  await expect(page.locator('[data-id="globalSearchMeta"]')).toHaveText('Type a keyword to search across workspace files')
  await input.fill('contract')
  await expect(page.locator('[data-id="globalSearchResultItem"]').first()).toBeVisible()
  await expect(refresh).toBeEnabled()
  await refresh.click()
  await expect(page.locator('[data-id="globalSearchResultItem"]').first()).toBeVisible()
  await input.fill('')
  await expect(refresh).toBeDisabled()
})
