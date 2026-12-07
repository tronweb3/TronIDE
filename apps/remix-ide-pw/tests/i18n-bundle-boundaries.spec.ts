import { test, expect } from '@playwright/test'
import { blockCompilerSources } from './helpers'

const language = '[data-id="headerInterfaceLanguage"]'
// The development server keeps the named chunk unhashed while production
// adds the content hash. Both are valid outputs of the same lazy boundary.
const aiChunk = /\/ai-panel(?:\.[\da-f]+)?\.js(?:\?|$)/
const common = {
  'zh-CN': require('../../../libs/remix-ui/i18n/locales/zh-CN.json'),
  'zh-TW': require('../../../libs/remix-ui/i18n/locales/zh-TW.json')
}
const ai = {
  'zh-CN': require('../../../libs/remix-code-reader/src/locales/zh-CN.json'),
  'zh-TW': require('../../../libs/remix-code-reader/src/locales/zh-TW.json')
}
const text = (locale: string, message: string, catalog = common) => locale === 'en' ? message : catalog[locale][message]

for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`i18n bundles: delayed AI first render and live switching preserve state (${locale})`, { tag: '@gate' }, async ({ page }) => {
    await blockCompilerSources(page)
    await page.addInitScript(locale => {
      if (!localStorage.getItem('tronide.locale')) localStorage.setItem('tronide.locale', locale)
      localStorage.setItem('usageIntroductionModalOpened', 'true')
    }, locale)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    let release: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let chunkRequests = 0
    await page.route(aiChunk, async route => { chunkRequests++; await gate; await route.continue() })
    try {
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await expect(page.locator(language)).toHaveValue(locale, { timeout: 30_000 })
      await expect(page.locator('[data-id="aiPanelLoading"]')).toHaveText(text(locale, 'Loading AI Assistant…'), { timeout: 30_000 })
      await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveCount(0)
      release!()
      const key = page.locator('[data-id="aiApiKeyInput"]')
      await expect(key).toHaveAttribute('placeholder', text(locale, 'Paste your API Key here', ai), { timeout: 30_000 })
      const endpoint = page.locator('#aiBaseUrlInput')
      await endpoint.fill('https://gateway.example/qa/v1')
      await endpoint.blur()
      const workspace = await page.locator('#workspacesSelect').inputValue()
      await key.evaluate(el => { (window as any).__initialAiInput = el })
      for (const next of ['zh-CN', 'zh-TW', 'en']) {
        await page.locator(language).selectOption(next)
        await expect(key).toHaveAttribute('placeholder', text(next, 'Paste your API Key here', ai))
        await expect(endpoint).toHaveValue('https://gateway.example/qa/v1')
        expect(await key.evaluate(el => el === (window as any).__initialAiInput)).toBe(true)
        await expect(page.locator('#workspacesSelect')).toHaveValue(workspace)
      }
      expect(chunkRequests).toBe(1)
      expect(errors).toEqual([])
    } finally {
      release!()
    }
  })
}

test('i18n bundles: failed AI chunk has common translated recovery and retries with the latest language', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await page.addInitScript(() => {
    localStorage.setItem('tronide.locale', 'zh-CN')
    localStorage.setItem('usageIntroductionModalOpened', 'true')
  })
  let attempts = 0
  await page.route(aiChunk, route => ++attempts === 1 ? route.abort('failed') : route.continue())
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="aiPanelLoading"]')).toContainText(common['zh-CN']['AI Assistant could not load.'], { timeout: 30_000 })
  await page.locator(language).selectOption('zh-TW')
  await expect(page.locator('[data-id="aiPanelLoading"]')).toContainText(common['zh-TW']['AI Assistant could not load.'])
  await expect(page.locator('[data-id="aiPanelRetry"]')).toHaveText(common['zh-TW'].Retry)
  await page.locator('[data-id="aiPanelRetry"]').click()
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveAttribute('placeholder', ai['zh-TW']['Paste your API Key here'], { timeout: 30_000 })
  await expect(page.locator('[data-id="aiPanelRetry"]')).toHaveCount(0)
  expect(attempts).toBe(2)
})
