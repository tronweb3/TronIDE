import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, dismissAnalyticsConsent } from './helpers'

const language = '[data-id="headerInterfaceLanguage"]'
const dictionaries = {
  'zh-CN': require('../../../libs/remix-ui/i18n/locales/zh-CN.json'),
  'zh-TW': require('../../../libs/remix-ui/i18n/locales/zh-TW.json')
}
async function seed (page: Page, locale: string) {
  await blockCompilerSources(page)
  await page.addInitScript(locale => {
    if (!localStorage.getItem('tronide.locale')) localStorage.setItem('tronide.locale', locale)
    localStorage.setItem('usageIntroductionModalOpened', 'true')
  }, locale)
}
async function plugin (page: Page, name: string) {
  const icon = page.locator(`#icon-panel div[plugin="${name}"]`)
  if (!await icon.count()) {
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    await page.locator(`[data-id="pluginManagerComponentActivateButton${name}"]`).click()
  }
  await icon.click()
}
for (const locale of ['zh-CN', 'zh-TW']) {
  test(`MBS-03: owned module copy switches without changing technical data (${locale})`, { tag: '@gate' }, async ({ page }) => {
    const d = dictionaries[locale]
    await seed(page, locale)
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page.locator('#verticalIconsKindgitPanel')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-id="aiApiKeyInput"]')).toBeVisible({ timeout: 30_000 })
    await dismissAnalyticsConsent(page)
    await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
    await expect(page.locator('[data-id="sidePanelSwapitTitle"]')).toHaveText(d['Search in Files'])
    const query = 'Settings <img> {query} QA_absent'
    await page.locator('[data-id="globalSearchInput"]').fill(query)
    const empty = page.getByText(d['No results matched "{query}"'].replace('{query}', query), { exact: true })
    await expect(empty).toBeVisible()
    await expect(page.locator('[data-id="globalSearchMeta"]')).toContainText(locale === 'zh-CN' ? '0 个文件中有 0 处结果' : '0 個檔案中有 0 處結果')
    await expect(page.locator('[data-id="terminalWorkspaceScope"]')).toContainText(d['Workspace: {name}'].replace('{name}', 'default_workspace'))
    if (!await page.locator('#terminalCli').isVisible()) await page.locator('[data-id="headerToggleBottomPanel"]').click()
    await page.locator('#terminalCli').click()
    await page.keyboard.type('remix.help()')
    await page.keyboard.press('Enter')
    await expect(page.locator('#journal')).toContainText(d['Display this help message'])
    await expect(page.locator('#journal')).toContainText('remix.help()')
    await plugin(page, 'solidity')
    const builtin = page.locator('option[value="builtin"]').first()
    await expect(builtin).toHaveText(d['Built-in upstream Solidity (not TRON/TVM) - {version}'].replace('{version}', '0.8.20'))
    await plugin(page, 'udapp')
    await expect(page.locator('[data-id="protocolPragueStatus"]')).toHaveText(d['Not simulated'])
    await expect(page.locator('#runTabView')).toContainText(d['Protocol checks are unavailable in the local VM; connect to a TRON node to check compatibility.'])
    await expect(page.locator('#runTabView')).toContainText(d['No compiled contracts'])
    await expect(page.locator('#runTabView')).toContainText(d['At Address'])
    await expect(page.locator('#runTabView')).toContainText(d['Transactions recorded'])
    const environment = await page.locator('#selectExEnvOptions').inputValue()
    await plugin(page, 'contractVerification')
    const status = page.locator('[data-id="contractVerificationStatusResult"]')
    const initial = 'Compile and select the deployed main contract, then choose its network before comparing runtime bytecode.'
    await expect(status).toHaveText(d[initial])
    // Language changes reuse the same status, without another compiler/network call.
    await page.locator(language).selectOption('en')
    await expect(status).toHaveText(initial)
    await page.locator(language).selectOption(locale)
    await expect(status).toHaveText(d[initial])
    await plugin(page, 'solidityStaticAnalysis')
    await expect(page.locator('[data-id="staticAnalysisDisabledReason"]')).toHaveText(d['Open a Solidity (.sol) file and compile it first. Run will enable when its compilation result is ready.'])
    await expect(page.getByRole('button', { name: d.Run, exact: true })).toBeVisible()
    await expect(page.getByText(d['Gas & Economy'], { exact: true })).toBeVisible()
    await plugin(page, 'solidityUml')
    await expect(page.locator('[data-id="umlStatus"]')).toHaveText(d['Open a .sol file, then click Generate.'])
    await plugin(page, 'pluginManager')
    for (const [id, description] of [['gitPanel', 'Local Git version control for the current workspace.'], ['solidity', 'Compile solidity contracts'], ['solidityStaticAnalysis', 'Checks the contract code for security vulnerabilities and bad practices.'], ['solidityUml', 'Class/inheritance diagram of the active Solidity file (Mermaid).']]) {
      await expect(page.locator(`#remixPluginManagerListItem_${id}`)).toContainText(d[description])
    }
    expect(await page.locator('#workspacesSelect').inputValue()).toBe('default_workspace')
    expect(await page.locator('#selectExEnvOptions').inputValue()).toBe(environment)
  })

  test(`MBS-04: real multi-tab storage lock inherits ${locale} and retry recovers`, { tag: '@gate' }, async ({ page, context }) => {
    await seed(page, locale)
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page.locator('#verticalIconsKindgitPanel')).toBeVisible({ timeout: 30_000 })
    const locked = await context.newPage()
    await locked.goto('/', { waitUntil: 'domcontentloaded' })
    const d = dictionaries[locale]
    await expect(locked.locator('[data-id="workspaceStorageRetry"]')).toHaveText(d.Retry, { timeout: 30_000 })
    await expect(locked.locator('html')).toHaveAttribute('lang', locale)
    await expect(locked.locator('#tronide-initial-status')).toHaveText(d['TRON IDE is already open in another tab. Close that tab, then retry.'])
    await expect(locked.locator('#icon-panel')).toHaveCount(0)
    await page.close()
    await locked.locator('[data-id="workspaceStorageRetry"]').click()
    await expect(locked.locator('#verticalIconsKindgitPanel')).toBeVisible({ timeout: 30_000 })
    await expect(locked.locator(language)).toHaveValue(locale)
    await expect(locked.locator('#workspacesSelect')).toHaveValue('default_workspace')
    await locked.close()
  })

  test(`MBS-04: all release sections inherit ${locale}, with no workbench load`, { tag: '@gate' }, async ({ page, context }) => {
    await seed(page, locale)
    const requests: string[] = []
    page.on('request', request => { if (request.resourceType() === 'script') requests.push(new URL(request.url()).pathname) })
    await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
    const d = require(`../../remix-ide/src/app/ui/release-notes/locales/${locale}.json`)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await expect(page).toHaveTitle(dictionaries[locale]['Release Notes'] + ' · TRON IDE')
    for (const version of ['232', '231', '230']) await page.locator(`[data-id="releaseNotesToggleV${version}"]`).click()
    for (const el of await page.locator('[data-id="releaseNotesView"] li, [data-id="releaseNotesView"] h3, figure strong, figure figcaption span').all()) {
      expect(Object.values(d)).toContain((await el.textContent())!.trim())
    }
    await expect(page.locator('figure img')).toHaveCount(24)
    for (const img of await page.locator('figure img').all()) {
      expect(Object.values(d)).toContain(await img.getAttribute('alt'))
      expect(await img.getAttribute('src')).toMatch(/^assets\/img\/release-notes\//)
    }
    expect(requests.some(path => /\/(main|vendor)\.js$/.test(path))).toBe(false)
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.locator('[data-id="releaseNotesView"]').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(false)
    await page.screenshot({ path: test.info().outputPath('release-notes.png') })
    // A real cross-tab preference change updates the standalone page without
    // collapsing an expanded historic release or changing image/link targets.
    const controller = await context.newPage()
    await controller.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
    await controller.evaluate(() => localStorage.setItem('tronide.locale', 'en'))
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator('h1')).toHaveText('Release Notes')
    await expect(page.locator('[data-id="releaseNotesDetailsV230"]')).toHaveJSProperty('open', true)
    await expect(page.locator('[data-id="releaseNotesReportIssue"]')).toHaveAttribute('href', 'https://github.com/tronweb3/TronIDE/issues')
    await controller.close()
  })
}

test('MBS-03: compiler fallback toast changes language without resetting expiry or reviving', { tag: '@gate' }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await seed(page, 'en')
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toBeVisible({ timeout: 30_000 })
  await plugin(page, 'solidity')
  const toast = page.locator('.remixui_tooltip[data-shared="tooltipPopup"]')
  await expect(toast).toContainText('Compiler versions are unavailable. Using built-in compiler (0.8.20).')
  // Cross the original toast's midpoint before switching. A fresh 7-second
  // lifetime after switching would miss the remaining expiry window below.
  await page.waitForTimeout(5000)
  await page.locator(language).selectOption('zh-CN')
  await expect(toast).toContainText('无法获取编译器版本。正在使用内置编译器（0.8.20）。')
  await expect(toast).toBeHidden({ timeout: 4500 })
  await page.locator(language).selectOption('zh-TW')
  await expect(toast).toBeHidden()
  expect(errors).toEqual([])
})
