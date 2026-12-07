import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, dismissAnalyticsConsent, ensureSidePanel, openAIAdvancedSettings, useBuiltinCompiler } from './helpers'

const language = '[data-id="headerInterfaceLanguage"]'
const common = {
  'zh-CN': require('../../../libs/remix-ui/i18n/locales/zh-CN.json'),
  'zh-TW': require('../../../libs/remix-ui/i18n/locales/zh-TW.json')
}
const ai = {
  'zh-CN': require('../../../libs/remix-code-reader/src/locales/zh-CN.json'),
  'zh-TW': require('../../../libs/remix-code-reader/src/locales/zh-TW.json')
}
async function open (page: Page, compile = false, locale = 'zh-CN') {
  if (!compile) await blockCompilerSources(page)
  else await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await page.addInitScript(locale => {
    localStorage.setItem('usageIntroductionModalOpened', 'true')
    localStorage.setItem('tronide.locale', locale)
  }, locale)
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('#verticalIconsKindgitPanel')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toBeVisible({ timeout: 30_000 })
  await dismissAnalyticsConsent(page)
}
async function plugin (page: Page, name: string, ready: string) {
  const icon = page.locator(`#icon-panel [plugin="${name}"]`)
  if (!await icon.count()) {
    await ensureSidePanel(page, 'pluginManager', `[data-id="pluginManagerComponentActivateButton${name}"]`)
    await page.locator(`[data-id="pluginManagerComponentActivateButton${name}"]`).click()
  }
  await ensureSidePanel(page, name, ready)
}

test('I18N-GAPS-01: Ollama, routing, search and tab attributes translate without changing settings', { tag: '@gate' }, async ({ page }) => {
  await open(page, false, 'en')
  await expect(page.locator('remix-tab#home .title')).toHaveText('Home')
  await openAIAdvancedSettings(page)
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-item-option').filter({ hasText: /Ollama/ }).first().click()
  await page.locator('[data-id="aiApiKeyInput"]').fill('Settings-opaque-token')
  const endpoint = await page.locator('[data-id="aiBaseUrlInput"]').inputValue()
  await ensureSidePanel(page, 'globalSearch', '[data-id="globalSearchInput"]')
  for (const locale of ['zh-CN', 'zh-TW']) {
    await page.locator(language).selectOption(locale)
    await expect(page.locator('[data-id="aiLocalWizardStatus"]')).toContainText(ai[locale]['Enter an Ollama loopback endpoint.'])
    await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveAttribute('placeholder', ai[locale]['Optional local bearer token'])
    await expect(page.locator('[data-id="aiCostBudgetInput"]')).toHaveAttribute('placeholder', ai[locale]['No limit'])
    await expect(page.locator('[data-id="aiTokenBudgetInput"]')).toHaveAttribute('aria-label', ai[locale]['AI session token budget'])
    await expect(page.locator('[data-id="globalSearchPanel"] [data-i18n-title="Match Case"]')).toHaveAttribute('title', common[locale]['Match Case'])
    await expect(page.locator('remix-tab#home .title')).toHaveText(common[locale].Home)
    await expect(page.locator('remix-tab#home .close')).toHaveAttribute('aria-label', common[locale]['Close {name}'].replace('{name}', common[locale].Home))
    await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('Settings-opaque-token')
    await expect(page.locator('[data-id="aiBaseUrlInput"]')).toHaveValue(endpoint)
  }
  await page.route(/127\.0\.0\.1:11434|localhost:11434/, route => route.abort())
  await page.locator('[data-id="aiRefreshModels"]').click()
  await expect(page.locator('[data-id="aiLocalWizardStatus"]')).toContainText(ai['zh-TW']['Could not reach the model-list endpoint. Check the URL, connection or browser CORS policy; existing choices are unchanged.'])
  await page.locator(language).selectOption('zh-CN')
  await expect(page.locator('[data-id="aiLocalWizardStatus"]')).toContainText(ai['zh-CN']['Could not reach the model-list endpoint. Check the URL, connection or browser CORS policy; existing choices are unchanged.'])
})

test('I18N-GAPS-02: missing-wallet toast translates in place and expires', { tag: '@gate' }, async ({ page }) => {
  await open(page)
  await page.locator('[data-id="headerWalletConnect"]').click()
  const toast = page.locator('.ant-message-error')
  const key = 'TronLink is not available to this page. Enable the extension or reload the page.'
  await expect(toast).toHaveText(common['zh-CN'][key])
  const original = await toast.elementHandle()
  await page.locator(language).selectOption('zh-TW')
  await expect(toast).toHaveText(common['zh-TW'][key])
  expect(await toast.evaluate((node, original) => node === original, original)).toBe(true)
  await expect(toast).toBeHidden({ timeout: 4500 })
  await page.locator(language).selectOption('zh-CN')
  await expect(toast).toHaveCount(0)
})

test('I18N-GAPS-03: invalid Git remote remains localized across language switches', { tag: '@gate' }, async ({ page }) => {
  await open(page)
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await page.locator('[data-id="gitInit"]').click()
  await page.locator('[data-id="gitAddRemoteUrl"]').fill('https://example.invalid/Settings')
  await page.locator('[data-id="gitAddRemote"]').click()
  const status = page.locator('[data-id="gitStatus"]')
  for (const locale of ['zh-CN', 'zh-TW']) {
    await page.locator(language).selectOption(locale)
    await expect(status).toContainText(locale === 'zh-CN' ? '仅支持' : '僅支援')
    await expect(status).toContainText('GitHub')
    await expect(page.locator('[data-id="gitAddRemoteUrl"]')).toHaveValue('https://example.invalid/Settings')
  }
})

test('I18N-GAPS-04: compiled details, verification download and VM transaction history translate', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(120_000)
  await open(page, true)
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 45_000 })
  const compilerStatus = page.locator('#verticalIconsKindsolidity > i[title]')
  await expect(compilerStatus).toHaveAttribute('title', /编译成功/)
  await page.locator('[data-id="compilation-details"]').click()
  const detail = page.locator('[data-id="remixui_treeviewitem_abi"] i.fa-question-circle')
  await expect(detail).toHaveAttribute('title', common['zh-CN']['ABI: describing all the functions (input/output params, scope, ...)'])
  // A second, standalone page changes the locale without interacting through a modal backdrop.
  const settings = await page.context().newPage()
  await settings.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
  await settings.evaluate(() => localStorage.setItem('tronide.locale', 'zh-TW'))
  await expect(detail).toHaveAttribute('title', common['zh-TW']['ABI: describing all the functions (input/output params, scope, ...)'])
  await expect(compilerStatus).toHaveAttribute('title', /編譯成功/)
  await settings.close()
  await page.locator('.modal:visible').last().getByRole('button', { name: common['zh-TW'].Close, exact: true }).last().click()
  await plugin(page, 'contractVerification', '[data-id="contractVerificationDownloadFlatten"]')
  const downloadPromise = page.waitForEvent('download')
  await page.locator('[data-id="contractVerificationDownloadFlatten"]').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/\.sol$/)
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk))
  expect(Buffer.concat(chunks).toString()).toContain('contract Storage')
  const key = 'Flattened Solidity file downloaded. It can be reviewed or shared with the verification package.'
  for (const locale of ['zh-CN', 'zh-TW']) {
    await page.locator(language).selectOption(locale)
    await expect(page.locator('[data-id="contractVerificationStatusResult"]')).toHaveText(common[locale][key])
  }
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#runTabView button').filter({ hasText: /^(Deploy|部署)$/ }).first().click()
  await expect(page.locator('.run-instance').first()).toBeVisible({ timeout: 30_000 })
  const toggle = page.locator('[data-id="transactionHistoryCardToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const row = page.locator('[data-id="transactionHistoryRow"]').first()
  await row.locator('summary').click()
  for (const locale of ['zh-CN', 'zh-TW']) {
    await page.locator(language).selectOption(locale)
    await expect(row).toContainText(common[locale].Arguments)
    await expect(row).toContainText('[]')
    await expect(row).toContainText('Storage')
  }
})
