import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'

// Real public registration, iframe transport and postMessage handshake; only
// the local-plugin server is synthetic. No engine/profile state is injected.
test('QA100-I07 @gate: failed local plugin can correct its URL without replacing a healthy registration', async ({ page }) => {
  test.setTimeout(120_000)
  await blockCompilerSources(page)
  const endpoint = 'https://localhost:39117'
  const requests: string[] = []
  await page.route(`${endpoint}/**`, route => {
    const url = route.request().url()
    requests.push(url)
    const healthy = url.includes('/healthy')
    const body = `<!doctype html><h1>${healthy ? 'QA100-PLUGIN-HEALTHY' : 'QA100-PLUGIN-SILENT'}</h1>${healthy ? `<script>
      addEventListener('message', event => {
        const message = event.data;
        if (message && message.key === 'handshake' && ['request', 'call'].includes(message.action)) {
          parent.postMessage({ action: 'response', name: message.name, key: message.key, id: message.id, payload: [] }, event.origin);
        }
      });
    </script>` : ''}`
    return route.fulfill({ status: 200, contentType: 'text/html', body })
  })
  await gotoHome(page)
  const name = 'qa100LocalWidget'
  async function showManager () {
    if (!await page.locator('[data-id="pluginManagerComponentPluginSearchButton"]').isVisible()) {
      await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    }
  }
  async function connect (url: string) {
    await showManager()
    await page.locator('[data-id="pluginManagerComponentPluginSearchButton"]').click()
    await page.locator('[data-id="localPluginName"]').fill(name)
    await page.locator('[data-id="localPluginUrl"]').fill(url)
    await page.locator('#modal-footer-ok').click()
  }
  await connect(`${endpoint}/silent`)
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'plugin did not finish loading' })).toBeVisible({ timeout: 35_000 })
  await expect(page.locator(`[id="remixPluginManagerListItem_${name}"]`)).toHaveCount(0)
  await connect(`${endpoint}/healthy`)
  const deactivate = page.locator(`[data-id="pluginManagerComponentDeactivateButton${name}"]`)
  await expect(deactivate).toBeAttached()
  await expect(page.frameLocator(`#plugin-${name}`).getByRole('heading')).toHaveText('QA100-PLUGIN-HEALTHY')
  expect(requests.filter(url => url.endsWith('/healthy'))).toHaveLength(1)

  // A later duplicate form submission must not remove the healthy instance.
  await connect(`${endpoint}/must-not-replace`)
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'This name has already been used' })).toBeVisible()
  expect(requests.some(url => url.includes('/must-not-replace'))).toBe(false)
  await expect(deactivate).toBeAttached()
  await expect(page.frameLocator(`#plugin-${name}`).getByRole('heading')).toHaveText('QA100-PLUGIN-HEALTHY')

  await showManager()
  await deactivate.click()
  const activate = page.locator(`[data-id="pluginManagerComponentActivateButton${name}"]`)
  await expect(activate).toBeVisible()
  await expect(page.locator(`#plugin-${name}`)).toHaveCount(0)
  await activate.click()
  await expect(deactivate).toBeAttached()
  await expect(page.frameLocator(`#plugin-${name}`).getByRole('heading')).toHaveText('QA100-PLUGIN-HEALTHY')
  expect(requests.filter(url => url.endsWith('/healthy'))).toHaveLength(2)
})
