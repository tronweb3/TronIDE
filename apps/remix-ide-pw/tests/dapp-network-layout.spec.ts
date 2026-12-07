import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, expandRunModule } from './helpers'
import { selectedTextMetrics } from './ui-layout-metrics'

for (const width of [1280, 2560]) {
  test(`UI-02: the full DApp network label fits the default sidebar at ${width}px`, { tag: '@gate' }, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 })
    await gotoHome(page)
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await expandRunModule(page, 'dappWorkbenchCard')
    const network = page.locator('[data-id="dappNetwork"]')
    const metrics = []
    for (const language of ['en', 'zh-CN', 'zh-TW']) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(language)
      for (const value of ['mainnet', 'nile', 'shasta']) {
        await network.selectOption(value)
        await expect(network).toHaveValue(value)
        const metric = await selectedTextMetrics(network)
        metrics.push({ language, ...metric })
        expect.soft(metric.available, `${language}: ${metric.text}`).toBeGreaterThanOrEqual(metric.textWidth)
      }
    }
    await info.attach('network-label-widths', { body: JSON.stringify(metrics), contentType: 'application/json' })
    const card = page.locator('[data-id="dappWorkbenchCard"]')
    expect(await card.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
    await card.screenshot({ path: info.outputPath('dapp-network.png') })
  })
}
