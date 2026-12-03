import { test, expect, Page, Locator } from '@playwright/test'
import { gotoHome, blockCompilerSources, ensureSidePanel, expandRunModule, openAIAdvancedSettings } from './helpers'

async function tooltip (page: Page, trigger: Locator) {
  // Legacy panels can replace IDs when fields rerender. Resolve the current
  // sibling instead of retaining a tooltip ID from an earlier render.
  return trigger.locator('..').locator('[role="tooltip"]')
}

async function expectInViewport (page: Page, tip: Locator) {
  const rect = await tip.boundingBox()
  const viewport = page.viewportSize()!
  expect(rect).not.toBeNull()
  expect(rect!.x).toBeGreaterThanOrEqual(0)
  expect(rect!.y).toBeGreaterThanOrEqual(0)
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(viewport.width)
  expect(rect!.y + rect!.height).toBeLessThanOrEqual(viewport.height)
}

async function contrastRatio (locator: Locator) {
  return locator.evaluate(el => {
    const rgb = (s: string) => s.match(/[\d.]+/g)!.map(Number)
    const luminance = (c: number[]) => c.slice(0, 3).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0)
    const backgrounds: number[][] = []
    for (let node: Element | null = el; node; node = node.parentElement) backgrounds.push(rgb(getComputedStyle(node).backgroundColor))
    let background = [255, 255, 255]
    for (const color of backgrounds.reverse()) {
      const alpha = color[3] ?? 1
      background = background.map((value, index) => color[index] * alpha + value * (1 - alpha))
    }
    const a = luminance(rgb(getComputedStyle(el).color)); const b = luminance(background)
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  })
}

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
  await gotoHome(page)
})

test('Home help is optional, keyboard accessible, and cannot start an AI task', async ({ page }) => {
  const panel = page.locator('[data-id="landingAiTaskCards"]')
  const help = page.locator('[data-id="homeAITasksHelp"]')
  const tip = await tooltip(page, help)
  await expect(help.locator('svg')).toBeVisible()
  expect(await help.locator('svg path').evaluate(el => el.namespaceURI)).toBe('http://www.w3.org/2000/svg')
  await expect(tip).toBeHidden()
  await help.hover()
  await expect(tip).toBeVisible()
  await tip.hover()
  await expect(tip).toBeVisible()
  await help.focus()
  await help.press('Escape')
  await expect(tip).toBeHidden()
  await expect(help).toBeFocused()
  await help.press('Enter')
  await expect(tip).toBeVisible()
  await page.mouse.move(5, 5)
  await expect(tip).toBeVisible()
  await help.press('Enter')
  await expect(tip).toBeHidden()
  await expect(page.locator('.textarea-wrapper textarea')).toHaveValue('')
  await expect(panel.locator('button button')).toHaveCount(0)
  const references = page.locator('[data-id="landingAiWorkflowDetails"]')
  await expect(references).toHaveJSProperty('open', false)
  await expect(references.locator('ul')).toBeHidden()
  await references.locator('summary').press('Enter')
  await expect(references.locator('ul')).toBeVisible()
  await expect(references.locator('ul')).toContainText('Skill:')
})

test('Verification help leaves input, validation and disabled export controls unchanged', async ({ page }, testInfo) => {
  await page.locator('[data-id="landingPluginContractVerification"] button[aria-label="Open Verification"]').click()
  const help = page.locator('[data-id="verificationIntroHelp"]')
  const tip = await tooltip(page, help)
  await expect(tip).toBeHidden()
  const panel = page.locator('[data-id="contractVerificationPlugin"]')
  await expect(panel).toContainText('Does not publish source to an explorer.')
  await expect(page.locator('[data-id="contractVerificationCompileHint"]')).toBeVisible()
  await page.locator('[data-id="contractVerificationNetworkSelect"]').selectOption('nile')
  const address = page.locator('[data-id="contractVerificationAddressInput"]')
  await address.fill('invalid-address')
  await expect(page.locator('[data-id="contractVerificationAddressError"]')).toBeVisible()
  await help.hover()
  await expect(tip).toBeVisible()
  await expectInViewport(page, tip)
  await page.screenshot({ path: testInfo.outputPath('verification-help.png') })
  await help.focus()
  await help.press('Escape')
  await expect(tip).toBeHidden()
  await expect(address).toHaveValue('invalid-address')
  await expect(page.locator('[data-id="contractVerificationFlatten"]')).toBeDisabled()
  await expect(page.locator('[data-id="contractVerificationCheckStatus"]')).toBeDisabled()
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await expect(panel).toContainText('不向区块浏览器发布源码')
  await help.click()
  await expect(tip).toContainText('TRON FullNode')
  await expect(tip).not.toContainText('Compile locally')
})

test('AI explanations do not reset credentials or budget and keep charge/privacy disclosures visible', async ({ page }) => {
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').filter({ hasText: /^Anthropic$/ }).click()
  const key = page.locator('[data-id="aiApiKeyInput"]')
  await key.fill('qa-synthetic-copy-disclosure')
  const help = page.locator('[data-id="aiModelListHelp"]')
  const tip = await tooltip(page, help)
  await help.click()
  await expect(tip).toBeVisible()
  await expect(tip).toContainText('does not verify model capabilities')
  await help.press('Escape')
  await expect(key).toHaveValue('qa-synthetic-copy-disclosure')
  const review = page.locator('[data-id="aiReviewModeToggle"]')
  const wasChecked = await review.isChecked()
  await page.locator('[data-id="aiReviewModeHelp"]').click()
  await expect(review).toBeChecked({ checked: wasChecked })
  await openAIAdvancedSettings(page)
  await expect(page.locator('.ai-model-capabilities > p')).toHaveText('Runs up to 5 short requests and may incur API charges.')
  const budget = page.locator('[data-id="aiTokenBudgetInput"]')
  await budget.fill('12345')
  const costHelp = page.locator('[data-id="aiCostHelp"]')
  await costHelp.click()
  await expect(await tooltip(page, costHelp)).toBeVisible()
  await costHelp.press('Escape')
  await expect(budget).toHaveValue('12345')
  const analytics = page.locator('[data-id="usageAnalyticsSettings"]')
  await expect(analytics.locator(':scope > p').first()).toContainText('off until you agree')
  const definitions = page.locator('[data-id="usageAnalyticsDefinitions"]')
  await expect(definitions).toHaveJSProperty('open', false)
  await definitions.locator('summary').click()
  await expect(definitions.locator('p')).toContainText('browser-cookie counts, not accounts')
  await expect(key).toHaveValue('qa-synthetic-copy-disclosure')
  await expect(budget).toHaveValue('12345')
})

test('Git clone help preserves the URL draft and never starts a clone', async ({ page }) => {
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  const workspace = await page.locator('[data-id="workspacesSelect"]').inputValue()
  const url = page.locator('[data-id="gitCloneUrl"]')
  await url.fill('https://github.com/example/copy-disclosure-fixture.git')
  const help = page.locator('[data-id="gitCloneHelp"]')
  const tip = await tooltip(page, help)
  await help.click()
  await expect(tip).toBeVisible()
  await expect(tip).toContainText('Clones into a new workspace.')
  await help.press('Escape')
  await expect(page.locator('[data-id="gitCloneAuthHint"]')).toBeVisible()
  await expect(url).toHaveValue('https://github.com/example/copy-disclosure-fixture.git')
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(workspace)
  await expect(page.locator('[data-id="gitClone"]')).toHaveText('Clone')
})

for (const theme of ['Dark', 'Light']) {
  test(`Help stays readable in ${theme} across three languages and a 390px viewport`, async ({ page }, testInfo) => {
    await ensureSidePanel(page, 'settings', '[data-id="settingsInterfaceLanguage"]')
    await page.locator(`[data-id="settingsTabThemeLabel${theme}"]`).click()
    await expect(page.locator('#theme-link')).toHaveAttribute('href', new RegExp(theme.toLowerCase()))
    const help = page.locator('[data-id="interfaceLanguageHelp"]')
    const tip = await tooltip(page, help)
    for (const [locale, text] of [['en', 'Code and contract data are not translated.'], ['zh-CN', '代码和合约数据不会被翻译'], ['zh-TW', '程式碼和合約資料不會被翻譯']]) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      await help.click()
      await expect(tip).toBeVisible()
      await expect(tip).toContainText(text)
      await expectInViewport(page, tip)
      expect(await contrastRatio(tip)).toBeGreaterThanOrEqual(4.5)
      expect(await contrastRatio(help)).toBeGreaterThanOrEqual(3)
      await help.press('Escape')
    }
    await page.setViewportSize({ width: 390, height: 844 })
    // Wait for the resize-driven collapse before reopening: otherwise the
    // async resize handler can close a panel after the readiness check.
    await expect(help).toBeHidden()
    await ensureSidePanel(page, 'settings', '[data-id="settingsInterfaceLanguage"]')
    await help.click()
    await expect(tip).toBeVisible()
    await expectInViewport(page, tip)
    await page.screenshot({ path: testInfo.outputPath(`help-${theme}-390.png`) })
  })
}

test.describe('Touch help', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('A tap opens help and a second tap dismisses it without changing the field', async ({ page }) => {
    await ensureSidePanel(page, 'settings', '[data-id="settingsInterfaceLanguage"]')
    const language = page.locator('[data-id="settingsInterfaceLanguage"]')
    const before = await language.inputValue()
    const help = page.locator('[data-id="interfaceLanguageHelp"]')
    const tip = await tooltip(page, help)
    await help.tap()
    await expect(tip).toBeVisible()
    await expectInViewport(page, tip)
    await help.tap()
    await expect(tip).toBeHidden()
    await expect(language).toHaveValue(before)
  })
})

test('Deployment help cannot expand tools or hide retention and preview limitations', async ({ page }) => {
  await ensureSidePanel(page, 'udapp', '#runTabView')
  const environment = await page.locator('#selectExEnvOptions').inputValue()
  const help = page.locator('[data-id="vmSnapshotHelp"]')
  await expect(help).toBeVisible()
  await help.click()
  await expect(await tooltip(page, help)).toBeVisible()
  await expect(page.locator('[data-id="vmSnapshotsCardToggle"]')).toHaveAttribute('aria-expanded', 'false')
  await expandRunModule(page, 'vmSnapshotsCard')
  await expect(page.locator('[data-id="vmSnapshotsCardBody"]')).toContainText('Only the 5 newest snapshots survive reload.')
  await page.locator('[data-id="vmSnapshotLabel"]').fill('keep-this-name')
  await page.locator('[data-id="transactionHistoryHelp"]').click()
  await expect(page.locator('[data-id="vmSnapshotLabel"]')).toHaveValue('keep-this-name')
  await expandRunModule(page, 'dappWorkbenchCard')
  await expect(page.locator('[data-id="dappWorkbenchCardBody"]')).toContainText('Preview is UI-only.')
  await expect(page.locator('[data-id="dappWorkspaceScope"]')).toContainText('Files are generated in the current workspace.')
  await expandRunModule(page, 'encryptedSyncCard')
  await expect(page.locator('[data-id="encryptedSyncCardBody"]')).toContainText('Keep your recovery passphrase; it is not saved.')
  await expect(page.locator('#selectExEnvOptions')).toHaveValue(environment)
})
