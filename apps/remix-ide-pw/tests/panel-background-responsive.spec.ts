import { test, expect, Page, Locator, TestInfo } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'

async function openTheme (page: Page, theme: string) {
  await page.addInitScript(themeName => {
    const key = 'config-v0.8:.remix.config'
    const config = JSON.parse(localStorage.getItem(key) || '{}')
    config['settings/theme'] = themeName
    localStorage.setItem(key, JSON.stringify(config))
    localStorage.setItem('usageIntroductionModalOpened', 'true')
  }, theme)
  await blockCompilerSources(page)
  await gotoHome(page)
  await expect(page.locator('#theme-link')).toHaveAttribute('href', new RegExp(`remix-${theme.toLowerCase()}_`))
  await expect(page.locator('.textarea-wrapper textarea')).toBeVisible()
}

async function panelPaint (panel: Locator) {
  return panel.evaluate(element => {
    const style = getComputedStyle(element)
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')!
    context.fillStyle = style.backgroundColor
    context.fillRect(0, 0, 1, 1)
    return { color: style.backgroundColor, alpha: context.getImageData(0, 0, 1, 1).data[3], opacity: style.opacity, position: style.position }
  })
}

async function recordLayout (page: Page, info: TestInfo, name: string) {
  const state = await page.evaluate(() => {
    const describe = (selector: string) => {
      const element = document.querySelector(selector)!
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, position: style.position, background: style.backgroundColor, display: style.display }
    }
    return { viewport: { width: innerWidth, height: innerHeight }, theme: document.querySelector('#theme-link')?.getAttribute('href'), side: describe('#side-panel'), main: describe('#main-panel'), ai: describe('#ai-panel'), composer: describe('.textarea-wrapper') }
  })
  await info.attach(name, { body: JSON.stringify(state, null, 2), contentType: 'application/json' })
  await info.attach(`${name}-screenshot`, { body: await page.screenshot(), contentType: 'image/png' })
  return state
}

for (const theme of ['Dark', 'Light']) {
  for (const width of [390, 768]) {
    test(`TC-PANEL-BG-01: narrow overlays are opaque (${theme}, ${width}px)`, { tag: '@gate' }, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 844 })
      await openTheme(page, theme)
      const ai = page.locator('#ai-panel')
      const side = page.locator('#side-panel')
      await expect(ai).toBeVisible()
      await expect(side).toBeHidden()
      // Inspect rendered opacity, not a specific CSS variable or source string:
      // a transparent absolute overlay lets the Home/Editor text bleed through.
      await expect.poll(async () => (await panelPaint(ai)).alpha).toBe(255)
      expect((await panelPaint(ai)).opacity).toBe('1')
      expect((await panelPaint(ai)).position).toBe('absolute')
      const layout = await recordLayout(page, info, `narrow-ai-${theme}-${width}`)
      expect(layout.composer.x).toBeGreaterThanOrEqual(50)
      expect(layout.composer.x + layout.composer.width).toBeLessThanOrEqual(width + 1)

      await page.locator('[data-id="headerToggleSidePanel"]').click()
      await expect(side).toBeVisible()
      await expect(ai).toBeHidden()
      await expect.poll(async () => (await panelPaint(side)).alpha).toBe(255)
      expect((await panelPaint(side)).opacity).toBe('1')
      await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
      await recordLayout(page, info, `narrow-explorer-${theme}-${width}`)

      await page.locator('[data-id="headerToggleAiPanel"]').click()
      await expect(ai).toBeVisible()
      await expect(side).toBeHidden()
      await expect.poll(async () => (await panelPaint(ai)).alpha).toBe(255)
      // Missing theme tokens must still fail opaque during stylesheet loading.
      await ai.evaluate(element => (element as HTMLElement).style.setProperty('--light', 'initial'))
      try {
        await expect.poll(async () => (await panelPaint(ai)).alpha).toBe(255)
      } finally {
        await ai.evaluate(element => (element as HTMLElement).style.removeProperty('--light'))
      }
    })
  }

  test(`TC-PANEL-BG-02: desktop split layout and controls stay intact (${theme})`, { tag: '@gate' }, async ({ page }, info) => {
    await openTheme(page, theme)
    const ai = page.locator('#ai-panel')
    const side = page.locator('#side-panel')
    const draft = page.locator('.textarea-wrapper textarea')
    await draft.fill('Desktop layout draft; do not send')
    for (const width of [1024, 1280, 1366, 1440, 1920]) {
      await page.setViewportSize({ width, height: 768 })
      await expect(ai).toBeVisible()
      await expect(side).toBeVisible()
      expect((await panelPaint(ai)).position).toBe('relative')
      const layout = await recordLayout(page, info, `desktop-${theme}-${width}`)
      expect(layout.side.x + layout.side.width).toBeLessThanOrEqual(layout.main.x + 1)
      expect(layout.main.x + layout.main.width).toBeLessThanOrEqual(layout.ai.x + 1)
      expect(layout.main.width).toBeGreaterThan(250)
      expect(layout.ai.x + layout.ai.width).toBeLessThanOrEqual(width + 1)
      await expect(draft).toHaveValue('Desktop layout draft; do not send')
    }
    await page.setViewportSize({ width: 1440, height: 768 })
    await page.locator('[data-id="headerToggleAiPanel"]').click()
    await expect(ai).toBeHidden()
    await expect(side).toBeVisible()
    await page.locator('[data-id="headerToggleAiPanel"]').click()
    await expect(ai).toBeVisible()
    await expect(side).toBeVisible()
    await page.locator('[data-id="headerToggleSidePanel"]').click()
    await expect(side).toBeHidden()
    await expect(ai).toBeVisible()
    await page.locator('[data-id="headerToggleSidePanel"]').click()
    await expect(side).toBeVisible()
    await expect(ai).toBeVisible()
    // Crossing the breakpoint and returning must restore desktop behavior,
    // rather than trapping the main content under an absolute side panel.
    await page.setViewportSize({ width: 768, height: 768 })
    await expect(side).toBeHidden()
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.locator('[data-id="headerToggleSidePanel"]').click()
    await expect(side).toBeVisible()
    await expect(ai).toBeVisible()
    expect((await panelPaint(ai)).position).toBe('relative')
  })
}

test('TC-PANEL-BG-03: narrow background follows live Dark/Light theme changes', { tag: '@gate' }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openTheme(page, 'Dark')
  const ai = page.locator('#ai-panel')
  const side = page.locator('#side-panel')
  const dark = await panelPaint(ai)
  expect(dark.alpha).toBe(255)
  for (const theme of ['Light', 'Dark']) {
    await page.locator('[data-id="verticalIconsKindsettings"]').click()
    await expect(page.locator('[data-id="settingsTabThemePanel"]')).toBeVisible()
    await page.locator(`label[for="${theme}"]`).click()
    await expect(page.locator('#theme-link')).toHaveAttribute('href', new RegExp(`remix-${theme.toLowerCase()}_`))
    await expect.poll(async () => (await panelPaint(side)).alpha).toBe(255)
    await page.locator('[data-id="headerToggleAiPanel"]').click()
    await expect(ai).toBeVisible()
    await expect.poll(async () => (await panelPaint(ai)).alpha).toBe(255)
    if (theme === 'Light') await expect.poll(async () => (await panelPaint(ai)).color).not.toBe(dark.color)
    else await expect.poll(async () => (await panelPaint(ai)).color).toBe(dark.color)
  }
})
