import { test, expect } from '@playwright/test'
import { blockCompilerSources } from './helpers'

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

// Analytics intentionally does not run on localhost or unapproved hosts.
// This manual deployed regression keeps real public consent and modal controls;
// only the external analytics consumer is blocked, with no real credentials.
for (const width of [1440, 390]) {
  test(`QA100 optional analytics never cover active dialogs at ${width}px`, async ({ page, baseURL }, info) => {
    test.skip(new URL(baseURL!).hostname !== 'test.tronide.allsandlab.com', 'Run against the approved test host; analytics fails closed on localhost.')
    await page.setViewportSize({ width, height: 900 })
    if (process.env.QA100_LOCAL_ASSETS) {
      await page.route(`${new URL(baseURL!).origin}/**`, async route => {
        const target = new URL(route.request().url())
        const response = await route.fetch({ url: process.env.QA100_LOCAL_ASSETS + target.pathname + target.search })
        await route.fulfill({ response })
      })
    }
    await blockCompilerSources(page)
    let analyticsRequests = 0
    await page.route(/googletagmanager\.com|google-analytics\.com/, route => { analyticsRequests++; return route.abort() })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const welcome = page.locator('.usage-introduction-modal .btns-wrapper button')
    await expect(welcome).toBeVisible({ timeout: 30_000 })
    const consent = page.locator('[data-id="usageAnalyticsConsent"]')
    await expect(consent).toBeAttached()
    await expect(consent).toBeHidden()
    await welcome.click()
    await expect(welcome).toHaveCount(0)
    await expect(consent).toBeVisible()
    await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeAttached()
    await page.locator('[data-id="headerWorkspaceDropdown"]').click()
    await page.locator('[data-id="headerConnectLocalhost"]').click()
    const dialog = page.locator('[data-id="modalDialogContainer"]')
    await expect(dialog).toBeVisible()
    await expect(consent).toBeHidden()
    await dialog.locator('#modal-footer-cancel').press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(consent).toBeVisible()
    await info.attach('ready-for-optional-choice', { body: await page.screenshot(), contentType: 'image/png' })
    await consent.getByRole('button', { name: 'No thanks', exact: true }).click()
    await expect(consent).toHaveCount(0)
    expect(analyticsRequests).toBe(0)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ state: 'attached', timeout: 30_000 })
    await expect(consent).toHaveCount(0)
    expect(analyticsRequests).toBe(0)
  })
}
