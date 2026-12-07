import { test, expect, Page } from '@playwright/test'
import { gotoHome, blockCompilerSources, seedGithubBffSession } from './helpers'

// Isolated storage and synthetic responses only; never calls a real model or
// signs a transaction. These cases also run against the deployed candidate.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await blockCompilerSources(page)
})

async function selectProvider (page: Page, label: string) {
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')
    .filter({ has: page.locator('.ant-select-item-option-content', { hasText: new RegExp('^' + label + '$') }) }).click()
}

test('MOD-FIX-01: Bank refresh times out, preserves choices, cancels and ignores late results', { tag: '@gate' }, async ({ page }) => {
  let pending = false
  let calls = 0
  const held: Array<() => void> = []
  await page.route('https://api.bankofai.io/v1/models', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    calls++
    const delayed = pending
    if (delayed) await new Promise<void>(resolve => held.push(resolve))
    await route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ data: [
      { id: delayed ? 'qa-late-model' : 'qa-retained-model', supported_endpoint_types: ['anthropic'] }
    ] }) }).catch(() => {})
  })
  await gotoHome(page)
  const load = page.locator('[data-id="bankOfAILoadModels"]')
  const cancel = page.locator('[data-id="bankOfAICancelModelLoad"]')
  const error = page.locator('[data-id="bankOfAIModelLoadError"]')
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-key')
  await load.click()
  await expect(page.locator('[data-id="aiModelSelect"]')).toContainText('qa-retained-model')
  pending = true
  await load.click()
  await expect(cancel).toBeVisible()
  await expect(error).toHaveText('Model-list refresh timed out. Existing choices are unchanged.', { timeout: 25000 })
  await expect(load).toBeEnabled()
  await expect(cancel).toHaveCount(0)
  await expect(page.locator('[data-id="bankOfAIModelLoadHelp"]')).toContainText('1 models loaded')
  expect(calls).toBe(2)
  for (const [locale, message] of [['zh-CN', '更新模型列表超时，原有选项保持不变。'], ['zh-TW', '更新模型列表逾時，原有選項維持不變。']]) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(error).toHaveText(message)
  }
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
  held.splice(0).forEach(release => release())
  await load.click()
  await expect.poll(() => calls).toBe(3)
  await cancel.click()
  held.splice(0).forEach(release => release())
  await expect(load).toBeEnabled()
  await expect(cancel).toHaveCount(0)
  await expect(error).toHaveCount(0)
  await expect(page.locator('[data-id="aiModelSelect"]')).toContainText('qa-retained-model')
  await expect(page.locator('[data-id="bankOfAIModelLoadHelp"]')).toContainText('1 models loaded')
  pending = false
  await load.click()
  await expect(load).toBeEnabled()
  expect(calls).toBe(4)
})

test('MOD-FIX-02: unsupported URL structure has localized feedback and recovers without changing inference policy', { tag: '@gate' }, async ({ page }) => {
  let requests = 0
  await page.route('https://model-boundary-fixture.example/**', route => { requests++; return route.abort() })
  await gotoHome(page)
  await selectProvider(page, 'OpenAI')
  const url = page.locator('[data-id="aiBaseUrlInput"]')
  const key = page.locator('[data-id="aiApiKeyInput"]')
  for (const suffix of ['?tenant=qa', '#qa']) {
    await url.fill('https://model-boundary-fixture.example/v1' + suffix)
    await key.fill('qa-synthetic-key')
    await expect(url).toHaveAttribute('aria-invalid', 'true')
    await expect(url).toHaveAttribute('aria-describedby', 'aiBaseUrlHint')
    await expect(page.locator('[data-id="aiRefreshModels"]')).toBeDisabled()
    await expect(page.locator('[data-id="aiCheckCapabilities"]')).toBeDisabled()
    for (const [locale, expected] of [
      ['en', 'Model lists and capability checks require a base URL without user info, query parameters or a fragment.'],
      ['zh-CN', '模型列表和能力检查需要不含用户信息、查询参数或片段标识的基础 URL。'],
      ['zh-TW', '模型列表和能力檢查需要不含使用者資訊、查詢參數或片段識別的基礎 URL。']
    ]) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      await expect(page.locator('[data-id="aiBaseUrlHint"]')).toHaveText(expected)
      await expect(page.locator('[data-id="aiModelListStatus"]')).toHaveText(expected)
    }
    await url.fill('https://model-boundary-fixture.example/v1')
    await expect(url).toHaveAttribute('aria-invalid', 'false')
    await expect(page.locator('[data-id="aiBaseUrlHint"]')).toHaveCount(0)
    await expect(page.locator('[data-id="aiRefreshModels"]')).toBeEnabled()
    await expect(page.locator('[data-id="aiCheckCapabilities"]')).toBeEnabled()
  }
  expect(requests).toBe(0)
})

test('MOD-FIX-03: GitHub accessible name survives breakpoints, locale and session changes', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  const button = page.locator('[data-id="headerGithubConnect"]')
  for (const width of [1440, 1280, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 })
    for (const [locale, name] of [['en', 'Connect GitHub'], ['zh-CN', '连接 GitHub'], ['zh-TW', '連接 GitHub']]) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      await expect(button).toHaveAccessibleName(name)
      await expect(button).toHaveAttribute('title', name)
    }
  }
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
  await seedGithubBffSession(page)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(button).toHaveAccessibleName('GitHub: tron-tester')
    await button.focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-id="headerGithubMenu"]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-id="headerGithubMenu"]')).toBeHidden()
  }
  await button.click()
  await page.locator('[data-id="headerGithubDisconnect"]').click()
  await expect(button).toHaveAccessibleName('Connect GitHub')
})

for (const theme of ['Dark', 'Light']) test(`MOD-FIX-04: ${theme} composer keeps its theme and hit targets across widths`, { tag: '@gate' }, async ({ page }, info) => {
  await page.addInitScript(themeName => {
    const key = 'config-v0.8:.remix.config'
    const config = JSON.parse(localStorage.getItem(key) || '{}')
    config['settings/theme'] = themeName
    localStorage.setItem(key, JSON.stringify(config))
  }, theme)
  await gotoHome(page)
  await expect(page.locator('#theme-link')).toHaveAttribute('href', new RegExp(`remix-${theme.toLowerCase()}_`))
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'true') await header.click()
  const color = () => page.locator('.chat-input-wrapper').evaluate(element => getComputedStyle(element).backgroundColor)
  const desktopColor = await color()
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('Unsent responsive draft')
  for (const width of [390, 768, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await expect.poll(color).toBe(desktopColor)
    await expect(input).toHaveValue('Unsent responsive draft')
    for (const target of [input, page.locator('[data-id="aiSendButton"]')]) {
      await expect(target).toBeInViewport({ ratio: 1 })
      expect(await target.evaluate(element => {
        const box = element.getBoundingClientRect()
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        return !!hit && (element === hit || element.contains(hit))
      })).toBe(true)
    }
    await info.attach(`composer-${theme}-${width}`, { body: await page.screenshot(), contentType: 'image/png' })
  }
})
