import { expect, test } from '@playwright/test'

test.describe('Portable CSP and frame fallback', () => {
  test('TC-CSP-001 @gate: top-level workbench and Release Notes remain usable', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })

    await expect.poll(async () => page.evaluate(() => document.getElementById('tronide-frame-guard') === null)).toBe(true)
    await expect(page.locator('#workspacesSelect')).toBeVisible({ timeout: 30_000 })
    const workbenchPolicy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
    expect(workbenchPolicy).toContain("worker-src 'self' blob:")
    expect(workbenchPolicy).toContain('https://tronprotocol.github.io')
    expect(workbenchPolicy).not.toContain('frame-ancestors')

    await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
    await expect.poll(async () => page.evaluate(() => document.getElementById('tronide-frame-guard') === null)).toBe(true)
    await expect(page.getByRole('heading', { name: 'Release Notes', level: 1 })).toBeVisible({ timeout: 30_000 })
    const releasePolicy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
    expect(releasePolicy).toContain("frame-src 'none'")
    expect(releasePolicy).toContain("worker-src 'none'")
    expect(releasePolicy).not.toContain("'unsafe-eval'")
    expect(releasePolicy).not.toContain('https:')
  })

  test('TC-CSP-002 @gate: a sandboxed same-origin frame stays blank and does not load the app', async ({ page }) => {
    let framedMainRequests = 0
    page.on('request', (request) => {
      if (request.frame() !== page.mainFrame() && new URL(request.url()).pathname === '/main.js') framedMainRequests++
    })
    await page.route('**/tronide-frame-host.html', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><iframe title="embedded TronIDE" sandbox="allow-scripts allow-same-origin" src="/?frame-guard-test=1"></iframe>'
      })
    })

    const attached = page.waitForEvent('frameattached')
    await page.goto('/tronide-frame-host.html', { waitUntil: 'domcontentloaded' })
    const frame = await attached

    await expect.poll(async () => frame.evaluate(() => ({
      display: getComputedStyle(document.documentElement).display,
      guarded: Boolean(document.getElementById('tronide-frame-guard'))
    }))).toEqual({ display: 'none', guarded: true })
    await page.waitForTimeout(250)
    expect(framedMainRequests).toBe(0)
  })
})
