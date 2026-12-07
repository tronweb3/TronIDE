import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources, ensureSidePanel, expandRunModule } from './helpers'

for (const locale of ['en', 'zh-CN', 'zh-TW']) test(`QA202 public TronBox scope has no helper connection or task controls: ${locale}`, { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'tronBoxFullNodeIntegrationCard')
  const card = page.locator('[data-id="tronBoxFullNodeIntegrationCard"]')
  await expect(card.locator('[data-id="tronBoxConnectionHelp"]')).toContainText('TronBox')
  await expect(card.locator('[data-id="tronBoxConnectionHelp"]')).toContainText('FullNode')
  await expect(card.locator('[data-id="tronBoxHelperStatus"], [data-id="tronBoxTaskStatus"], [data-id="tronBoxTaskCancel"]')).toHaveCount(0)
  await expect(card).not.toContainText('No helper is connected')
  await expect(card).not.toContainText('Not connected')
  await expect(card.locator('[data-id="fullNodeWizardRefresh"]')).toBeVisible()
  if (locale === 'en') await expect(card).toContainText('Local compile, test and deploy through a helper are not available here.')
})
