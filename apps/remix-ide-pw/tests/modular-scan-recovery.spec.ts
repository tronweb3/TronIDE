import { test, expect } from '@playwright/test'
import { blockCompilerSources, dismissAnalyticsConsent } from './helpers'

test('MBS-01: filtered search recovers without changing the query or workspace', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  await page.locator('[data-id="globalSearchInput"]').fill('contract')
  await expect(page.locator('[data-id="globalSearchResultItem"]').first()).toBeVisible()
  await expect(page.locator('[data-id="globalSearchInclude"]')).toHaveValue('*')
  await page.locator('[data-id="globalSearchInclude"]').fill('**/*.absent')
  const reset = page.locator('[data-id="globalSearchResetFilters"]')
  await expect(reset).toBeVisible()
  await reset.click()
  await expect(page.locator('[data-id="globalSearchResultItem"]').first()).toBeVisible()
  await expect(page.locator('[data-id="globalSearchInput"]')).toHaveValue('contract')
  await expect(page.locator('[data-id="globalSearchInclude"]')).toHaveValue('*')
  await expect(page.locator('#workspacesSelect')).toHaveValue('default_workspace')
})

for (const firstVisit of [false, true]) {
  test(`MBS-02: the top error dialog owns keyboard focus (${firstVisit ? 'first visit' : 'returning user'})`, { tag: '@gate' }, async ({ page }) => {
    await blockCompilerSources(page)
    if (!firstVisit) await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
    const source = Buffer.from('a'.repeat(32769)).toString('base64')
    await page.goto(`/#code=${encodeURIComponent(source)}`, { waitUntil: 'domcontentloaded' })
    const modal = page.locator('#modal-dialog')
    await expect(modal).toBeVisible({ timeout: 30_000 })
    if (firstVisit) await expect(page.locator('.usage-introduction-modal')).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => modal.evaluate(el => el.contains(document.activeElement))).toBe(true)
    // A lower dialog mounting, pointer focus, or Tab must not move keyboard
    // interaction into content behind the currently visible global error.
    await page.locator('[data-id="headerInterfaceLanguage"]').focus()
    for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab']) {
      await page.keyboard.press(key)
      expect(await modal.evaluate(el => el.contains(document.activeElement))).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    if (firstVisit) {
      const welcome = page.getByRole('button', { name: 'I Understand', exact: true })
      await welcome.click()
      await expect(page.locator('.usage-introduction-modal')).toHaveCount(0)
    }
    await page.locator('[data-id="headerInterfaceLanguage"]').focus()
    await expect(page.locator('[data-id="headerInterfaceLanguage"]')).toBeFocused()
  })
}

for (const theme of ['Dark', 'Light']) for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`MBS-06: welcome title remains readable in ${theme}/${locale}`, { tag: '@gate' }, async ({ page }) => {
    await blockCompilerSources(page)
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const welcome = page.locator('.usage-introduction-modal')
    await expect(welcome).toBeVisible({ timeout: 30_000 })
    if (theme === 'Light') {
      // Closing via X does not mark first-use education acknowledged.
      await welcome.locator('.ant-modal-close').click()
      await dismissAnalyticsConsent(page)
      await page.locator('#icon-panel div[plugin="settings"]').click()
      await page.locator('label[for="Light"]').click()
      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(welcome).toBeVisible({ timeout: 30_000 })
    }
    const colors = await welcome.evaluate(el => ({
      foreground: getComputedStyle(el.querySelector('h3')!).color,
      background: getComputedStyle(el.querySelector('.ant-modal-header')!).backgroundColor
    }))
    const luminance = (color: string) => {
      const linear = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(value => {
        const s = value / 255
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
      })
      return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
    }
    const values = [luminance(colors.foreground), luminance(colors.background)].sort((a, b) => a - b)
    expect((values[1] + 0.05) / (values[0] + 0.05), JSON.stringify(colors)).toBeGreaterThanOrEqual(4.5)
    await welcome.screenshot({ path: test.info().outputPath('welcome.png') })
  })
}

for (const [locale, okText, createText, cancelText] of [
  ['en', 'OK', 'Create', 'Cancel'],
  ['zh-CN', '确定', '创建', '取消'],
  ['zh-TW', '確定', '建立', '取消']
]) {
  test(`MBS-05: dialog labels replace defaults and honor hidden actions in ${locale}`, { tag: '@gate' }, async ({ page }) => {
    await blockCompilerSources(page)
    await page.addInitScript(locale => {
      localStorage.setItem('tronide.locale', locale)
      localStorage.setItem('usageIntroductionModalOpened', 'true')
    }, locale)
    await page.goto(`/#code=${encodeURIComponent(Buffer.from('a'.repeat(32769)).toString('base64'))}`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('#modal-footer-ok')).toHaveText(okText)
    await expect(page.locator('#modal-footer-cancel')).toBeHidden()
    await page.locator('#modal-footer-ok').click()
    const trigger = page.locator('[data-id="landingDappStarterCard"]')
    await trigger.click()
    await expect(page.locator('#modal-footer-ok')).toHaveText(createText)
    await expect(page.locator('#modal-footer-cancel')).toHaveText(cancelText)
    await page.locator('#modal-footer-cancel').focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('#modal-dialog')).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await expect(page.locator('#workspacesSelect')).toHaveValue('default_workspace')
  })
}

test('MBS-01: an empty workspace search opens the real file/import surface', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill('empty-search-recovery')
  await page.locator('[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('empty-search-recovery')
  await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  await page.locator('[data-id="globalSearchInput"]').fill('contract')
  await page.locator('[data-id="globalSearchOpenFiles"]').click()
  await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await expect(page.locator('[data-id="globalSearchInput"]')).toBeHidden()
  await expect(page.locator('#workspacesSelect')).toHaveValue('empty-search-recovery')
})

test('MBS-02: queued dialogs skip disabled controls and restore the original trigger', { tag: '@gate' }, async ({ page }) => {
  const path = require('path')
  const browserify = require('browserify')
  const bundler = browserify(path.join(__dirname, 'fixtures/legacy-modal.cjs'), { standalone: 'modalFixture' })
  const bundle = await new Promise<string>((resolve, reject) => bundler.bundle((error, buffer) => error ? reject(error) : resolve(buffer.toString())))
  await page.goto('about:blank')
  await page.addScriptTag({ content: bundle })
  await page.evaluate(() => {
    const { modal, html } = (window as any).modalFixture
    const trigger = document.createElement('button')
    trigger.id = 'original-trigger'
    trigger.textContent = 'Open'
    document.body.appendChild(trigger)
    trigger.focus()
    modal('First', html`<div><input id="first-input"><button id="disabled-action" tabindex="0" disabled>Disabled</button></div>`, { label: 'OK' }, { label: 'Cancel' }, '#first-input')
    modal('Second', html`<div><input id="second-input"></div>`, { label: 'OK' }, { label: 'Cancel' }, '#second-input')
  })
  await expect(page.locator('#first-input')).toBeFocused()
  for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Tab']) {
    await page.keyboard.press(key)
    expect(await page.locator('#modal-dialog').evaluate(el => el.contains(document.activeElement))).toBe(true)
    await expect(page.locator('#disabled-action')).not.toBeFocused()
  }
  await page.keyboard.press('Escape')
  await expect(page.locator('#second-input')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('#modal-dialog')).toHaveCount(0)
  await expect(page.locator('#original-trigger')).toBeFocused()
})
