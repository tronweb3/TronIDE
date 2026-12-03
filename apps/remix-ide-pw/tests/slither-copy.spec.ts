import { test, expect } from '@playwright/test'
import { gotoHome } from './helpers'
const copy = { en: 'Using Remixd daemon, run slither static analysis', 'zh-CN': '通过 Remixd 后台程序运行 Slither 静态分析', 'zh-TW': '透過 Remixd 背景程式執行 Slither 靜態分析' }
for (const start of ['en', 'zh-CN', 'zh-TW']) {
  test('QA250 bundled Slither card copy follows language without activation ' + start, { tag: '@gate' }, async ({ page }) => {
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), start)
    const websocketUrls: string[] = []
    page.on('websocket', socket => websocketUrls.push(socket.url()))
    await gotoHome(page)
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    const card = page.locator('#remixPluginManagerListItem_slither')
    await expect(card).toBeVisible()
    for (const locale of [start, 'en', 'zh-CN', 'zh-TW', start]) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      await expect(card.locator('.plugin-text span')).toHaveText(copy[locale])
      await expect(card.locator('h6')).toContainText('Slither')
      await expect(card).toHaveAttribute('title', 'Slither')
      await expect(card.locator('[data-id="pluginManagerComponentActivateButtonslither"]')).toBeEnabled()
      await expect(card.locator('[data-id="pluginManagerComponentDeactivateButtonslither"]')).toHaveCount(0)
    }
    expect(websocketUrls.filter(url => url.includes(':65523'))).toEqual([])
  })
}
