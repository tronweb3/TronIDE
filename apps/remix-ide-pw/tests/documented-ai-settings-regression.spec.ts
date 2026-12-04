import { test, expect, Page } from '@playwright/test'
import { gotoHome, blockCompilerSources, openAIAdvancedSettings } from './helpers'

// Synthetic loopback responses, real browser transport and settings. No keys,
// external models, workspace contents or wallet calls leave the test context.
test.use({ video: 'off' })
const endpoint = 'http://127.0.0.1:19139'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
async function vendor (page: Page, name: string) {
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').filter({ hasText: new RegExp(`^${name}$`) }).click()
}
async function prepare (page: Page) {
  await gotoHome(page)
  await vendor(page, 'Ollama')
  await page.locator('[data-id="aiBaseUrlInput"]').fill(endpoint)
  await openAIAdvancedSettings(page)
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('')
}
test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
})

test('Ollama without a key completes model discovery and recovers after an HTTP error', async ({ page }) => {
  let fail = false
  const requests: string[] = []
  await page.route(endpoint + '/**', route => {
    requests.push(route.request().method())
    expect(route.request().headers().authorization).toBeUndefined()
    return route.fulfill({ status: fail ? 503 : 200, headers, json: { models: [{ name: 'qa-local:latest' }] } })
  })
  await prepare(page)
  const refresh = page.locator('[data-id="aiRefreshModels"]')
  await refresh.click()
  await expect(page.locator('[data-id="aiModelListStatus"]')).toContainText('Loaded 1 models')
  await expect(page.locator('[data-id="aiCancelModelRefresh"]')).toHaveCount(0)
  await expect(refresh).toBeEnabled()
  fail = true
  await refresh.click()
  await expect(page.locator('[data-id="aiModelListError"]')).toBeVisible()
  await expect(refresh).toBeEnabled()
  fail = false
  await refresh.click()
  await expect(page.locator('[data-id="aiModelListError"]')).toHaveCount(0)
  await expect(page.locator('[data-id="aiCancelModelRefresh"]')).toHaveCount(0)
  expect(requests).toEqual(['GET', 'GET', 'GET'])
})

test('Ollama empty-key capability check runs, while hosted providers still require a key', async ({ page }) => {
  let posts = 0
  await page.route(endpoint + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    posts++
    return route.fulfill({ status: 503, headers, json: { error: 'synthetic unavailable' } })
  })
  await prepare(page)
  const check = page.locator('[data-id="aiCheckCapabilities"]')
  await expect(check).toBeEnabled()
  await check.click()
  await expect(page.locator('[data-id="aiCapability-chat"]')).toHaveAttribute('data-status', 'inconclusive')
  await expect(check).toBeEnabled()
  expect(posts).toBe(1)
  await vendor(page, 'Anthropic')
  await expect(check).toBeDisabled()
  await expect(page.locator('[data-id="aiRefreshModels"]')).toBeDisabled()
})

for (const change of ['cancel', 'endpoint', 'provider']) {
  test(`Ollama discovery ignores stale replies after ${change}`, async ({ page }) => {
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let requested = false
    await page.route(endpoint + '/**', async route => {
      requested = true
      await held
      await route.fulfill({ status: 200, headers, json: { models: [{ name: 'stale-model:latest' }] } }).catch(() => {})
    })
    await prepare(page)
    await page.locator('[data-id="aiRefreshModels"]').click()
    await expect.poll(() => requested).toBe(true)
    if (change === 'cancel') await page.locator('[data-id="aiCancelModelRefresh"]').click()
    else if (change === 'endpoint') await page.locator('[data-id="aiBaseUrlInput"]').fill(endpoint + '/other')
    else await vendor(page, 'Anthropic')
    release()
    await expect(page.locator('[data-id="aiCancelModelRefresh"]')).toHaveCount(0)
    await expect(page.locator('[data-id="aiModelListStatus"]')).not.toContainText('Loaded')
  })
}
