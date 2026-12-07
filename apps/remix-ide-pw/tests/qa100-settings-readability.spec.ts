import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'

for (const theme of ['Dark', 'Light']) {
  test(`QA100 settings checkbox labels remain readable when unchecked in ${theme}`, { tag: '@gate' }, async ({ page }, info) => {
    await blockCompilerSources(page)
    await page.addInitScript(theme => {
      localStorage.setItem('config-v0.8:.remix.config', JSON.stringify({ 'settings/theme': theme }))
    }, theme)
    await gotoHome(page)
    await page.locator('[data-id="verticalIconsKindsettings"]').click()
    const label = page.locator('label[for="editorWrap"]')
    const checkbox = page.locator('#editorWrap')
    await expect(checkbox).toBeEnabled()
    for (const checked of [false, true, false]) {
      if (await checkbox.isChecked() !== checked) await label.click()
      await expect(checkbox).toBeChecked({ checked })
      const metric = await label.evaluate(element => {
        const luminance = (rgb: string) => (rgb.match(/[\d.]+/g) || []).slice(0, 3).map(Number)
          .map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 })
          .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
        let background = 'rgb(255, 255, 255)'
        for (let parent: Element | null = element; parent; parent = parent.parentElement) {
          const color = getComputedStyle(parent).backgroundColor
          if (color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)') { background = color; break }
        }
        const foreground = getComputedStyle(element).color
        const a = luminance(foreground); const b = luminance(background)
        return { foreground, background, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) }
      })
      await info.attach(`contrast-${checked}`, { body: JSON.stringify(metric), contentType: 'application/json' })
      expect(metric.ratio).toBeGreaterThanOrEqual(4.5)
    }
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[data-id="verticalIconsKindsettings"]').click()
    await expect(page.locator('#editorWrap')).not.toBeChecked()
  })
}
