import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel } from './helpers'
import { selectedTextMetrics } from './ui-layout-metrics'

test('UI-03: VM account labels and actions fit without clipping the balance', { tag: '@gate' }, async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 1000 })
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  const account = page.locator('[data-id="runTabSelectAccount"]')
  await expect(account.locator('option')).not.toHaveCount(0)
  const metrics = []
  for (const language of ['en', 'zh-CN', 'zh-TW']) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(language)
    for (let index = 0; index < await account.locator('option').count(); index++) {
      await account.selectOption({ index })
      await expect(account).toContainText('1000000 trx')
      const metric = await selectedTextMetrics(account)
      metrics.push({ language, ...metric })
      expect.soft(metric.available, `${language}: ${metric.text}`).toBeGreaterThanOrEqual(metric.textWidth)
    }
  }
  await info.attach('account-label-widths', { body: JSON.stringify(metrics), contentType: 'application/json' })
  const copy = page.locator('#runTabView [data-id="copyToClipboardCopyIcon"]').first()
  const sign = page.locator('[data-id="settingsRemixRunSignMsg"]')
  for (const action of [copy, sign]) {
    await action.focus()
    await expect(action).toBeFocused()
    const fieldBox = (await account.boundingBox())!
    const actionBox = (await action.boundingBox())!
    expect(actionBox.x).toBeGreaterThanOrEqual(fieldBox.x + fieldBox.width - 1)
  }
  await account.locator('..').screenshot({ path: info.outputPath('account.png') })
  // Keep the adjacent action usable; cancel before producing any signature.
  await sign.press('Enter')
  await expect(page.locator('#prompt_text')).toBeVisible()
  await page.locator('#modal-footer-cancel').click()
  await expect(page.locator('#prompt_text')).toBeHidden()
  await expect(account).toBeVisible()
})
