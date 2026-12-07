import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureSidePanel, expandRunModule, readSavedFile } from './helpers'

for (const [chunk, card, ready] of [
  ['tron-dapp-workbench-ui', 'dappWorkbenchCard', 'dappGenerate'],
  ['tronbox-fullnode-ui', 'tronBoxFullNodeIntegrationCard', 'fullNodeWizardRefresh'],
  ['execution-tools-ui', 'vmSnapshotsCard', 'vmSnapshotCreate']
]) {
  test(`@gate ${chunk} recovers from a panel-local Retry without a page reload`, async ({ page }, info) => {
    await blockCompilerSources(page)
    let blocked = true
    const requests: string[] = []
    await page.route(url => new RegExp('/' + chunk + '(?:[.][a-f0-9]+)?[.]js$').test(url.pathname), route => {
      requests.push(route.request().url())
      return blocked ? route.abort('failed') : route.continue()
    })
    await gotoHome(page)
    const original = await readSavedFile(page, 'contracts/1_Storage.sol')
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await expandRunModule(page, card)
    const retry = page.locator(`[data-id="${card}"] [data-id="executionToolRetry"]`)
    await expect(retry).toBeVisible()
    expect(requests).toHaveLength(1)
    // A second transport failure remains recoverable, rather than poisoning
    // the new placeholder or enabling an invisible automatic retry loop.
    await retry.click()
    await expect.poll(() => requests.length).toBe(2)
    await expect(retry).toBeVisible()
    await expect(page.locator(`[data-id="${card}Toggle"]`)).toHaveAttribute('aria-expanded', 'true')
    blocked = false
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-TW')
    await expect(retry).toHaveText('重試')
    const navigations: string[] = []
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations.push(frame.url()) })
    await retry.click()
    await expect(page.locator(`[data-id="${ready}"]`)).toBeVisible()
    await expect(page.locator(`[data-id="${card}Toggle"]`)).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator(`[data-id="${card}Toggle"]`)).toBeFocused()
    expect(requests).toHaveLength(3)
    expect(navigations).toEqual([])
    expect(await readSavedFile(page, 'contracts/1_Storage.sol')).toBe(original)
    await info.attach('panel-retry', { body: JSON.stringify({ chunk, card, requests, navigations, fileBytesUnchanged: true, locale: 'zh-TW' }), contentType: 'application/json' })
  })
}
