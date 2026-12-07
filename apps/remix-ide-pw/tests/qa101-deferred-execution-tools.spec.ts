import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureSidePanel } from './helpers'

test('@gate execution modules preserve expansion and focus when their real lazy UI arrives', async ({ page }, info) => {
  await blockCompilerSources(page)
  let release: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let requested = false
  await page.route(/execution-tools-ui[^/]*\.js(?:\?|$)/, async route => {
    requested = true
    await held
    await route.continue()
  })
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expect.poll(() => requested).toBe(true)
  const modules = [
    ['vmSnapshotsCard', 'vmSnapshotCreate'],
    ['transactionHistoryCard', 'transactionHistoryClear'],
    ['zkTeachingCard', 'zkTeachingDownload'],
    ['encryptedSyncCard', 'encryptedSyncUnlock']
  ]
  // A user can open the lightweight placeholders while the shared module is
  // downloading. This must not be lost when contextual help buttons arrive.
  for (const [id] of modules) {
    await page.locator(`[data-id="${id}Toggle"]`).click()
    await expect(page.locator(`[data-id="${id}Toggle"]`)).toHaveAttribute('aria-expanded', 'true')
  }
  release!()
  await page.locator('[data-id="encryptedSyncUnlock"]').waitFor({ state: 'attached' })
  const observed = await page.evaluate(ids => ids.map(id => ({
    id,
    expanded: document.querySelector(`[data-id="${id}Toggle"]`)?.getAttribute('aria-expanded'),
    hidden: (document.querySelector(`[data-id="${id}Body"]`) as HTMLElement)?.hidden,
    focused: document.activeElement?.getAttribute('data-id')
  })), modules.map(([id]) => id))
  await info.attach('loaded-module-state', { body: JSON.stringify(observed), contentType: 'application/json' })
  await page.screenshot({ path: info.outputPath('loaded-modules.png') })
  for (const [id, action] of modules) {
    await expect(page.locator(`[data-id="${id}Toggle"]`)).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator(`[data-id="${action}"]`)).toBeVisible()
  }
  await expect(page.locator('[data-id="encryptedSyncCardToggle"]')).toBeFocused()
  // Normal control: the hydrated toggle still closes and reopens its own body.
  await page.locator('[data-id="encryptedSyncCardToggle"]').click()
  await expect(page.locator('[data-id="encryptedSyncUnlock"]')).toBeHidden()
  await page.locator('[data-id="encryptedSyncCardToggle"]').click()
  await expect(page.locator('[data-id="encryptedSyncUnlock"]')).toBeVisible()
})
