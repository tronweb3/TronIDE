import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, dismissWelcomeModal, ensureFilePanel, ensureSidePanel, getEditorText, setEditorText, useBuiltinCompiler } from './helpers'

const selector = '[data-id="headerInterfaceLanguage"]'
async function open (page: Page, noCompiler = true) {
  if (noCompiler) await blockCompilerSources(page)
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await expect(page.locator('[data-id="landingHeroTitle"]')).toBeVisible({ timeout: 30_000 })
  // Header/Home paint before the remaining plugins activate. The Git icon is
  // registered after that activation batch and catches startup regressions.
  await expect(page.locator('#verticalIconsKindgitPanel')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(selector)).toHaveValue('en')
}
async function language (page: Page, locale: string) {
  await page.locator(selector).selectOption(locale)
  await expect(page.locator('html')).toHaveAttribute('lang', locale)
}

test.describe('Interface language', () => {
  test('switches both Chinese variants immediately and remembers the choice after reload', { tag: '@gate' }, async ({ page }) => {
    await open(page)
    await page.evaluate(() => { (window as any).__languageProbe = { unchanged: true } })
    await language(page, 'zh-CN')
    await expect(page.locator('[data-id="landingHeroTitle"]')).toHaveText('TRON 原生智能合约 IDE')
    await expect(page.locator('[data-id="headerWalletConnect"]')).toHaveText('连接钱包')
    await expect(page.locator('[data-id="landingAiTaskCodeTest"]')).toContainText('编辑、编译与测试')
    await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toContainText('5 个文件')
    await expect(page.locator('[data-id="landingWalletStatus"]')).toContainText('钱包： 未连接')
    await language(page, 'zh-TW')
    await expect(page.locator('[data-id="landingHeroTitle"]')).toHaveText('TRON 原生智慧合約 IDE')
    await expect(page.locator('[data-id="landingAiTaskCodeTest"]')).toContainText('編輯、編譯與測試')
    await expect(page.locator('[data-id="landingWalletStatus"]')).toContainText('錢包： 未連接')
    expect(await page.evaluate(() => (window as any).__languageProbe.unchanged)).toBe(true)
    expect(await page.evaluate(() => localStorage.getItem('tronide.locale'))).toBe('zh-TW')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator(selector)).toHaveValue('zh-TW')
    await expect(page.locator('[data-id="landingHeroTitle"]')).toHaveText('TRON 原生智慧合約 IDE')
    await language(page, 'en')
    await expect(page.locator('[data-id="landingHeroTitle"]')).toHaveText('TRON Native Smart Contract IDE')
    await expect(page.locator('[data-id="landingWalletStatus"]')).toHaveText('Wallet: Not connected')
  })

  test('Settings and header stay synchronized without changing editor content or workspace identity', { tag: '@gate' }, async ({ page }) => {
    await open(page)
    await ensureFilePanel(page)
    const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
    if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
    await file.click()
    const source = '// Settings Home Deploy 中文 繁體\npragma solidity ^0.8.0;\ncontract Home { string public value = "Deploy & Run"; }\n'
    await setEditorText(page, source)
    const workspace = await page.locator('[data-id="headerWorkspaceDropdown"]').innerText()
    await page.evaluate(() => {
      const el = document.getElementById('input') as any
      ;(window as any).__languageEditor = el.editor
    })
    await ensureSidePanel(page, 'settings', '[data-id="settingsInterfaceLanguage"]')
    await page.locator('[data-id="settingsInterfaceLanguage"]').selectOption('zh-CN')
    await expect(page.locator(selector)).toHaveValue('zh-CN')
    await expect(page.locator('[data-id="settingsLanguagePanel"]')).toContainText('界面语言')
    await expect(page.locator('[data-id="sidePanelSwapitTitle"]')).toHaveText('设置')
    await language(page, 'zh-TW')
    await expect(page.locator('[data-id="settingsInterfaceLanguage"]')).toHaveValue('zh-TW')
    await expect(page.locator('[data-id="sidePanelSwapitTitle"]')).toHaveText('設定')
    await expect(page.locator('[data-id="settingsLanguagePanel"]')).toContainText('介面語言')
    expect(await getEditorText(page)).toBe(source)
    expect(await page.locator('[data-id="headerWorkspaceDropdown"]').innerText()).toBe(workspace)
    expect(await page.evaluate(() => (document.getElementById('input') as any).editor === (window as any).__languageEditor)).toBe(true)
    await language(page, 'en')
    expect(await getEditorText(page)).toBe(source)
    await expect(page.locator('[data-id="settingsInterfaceLanguage"]')).toHaveAccessibleName('Interface language')
  })

  test('updates legacy panels and freshly opened dialogs after repeated switches', { tag: '@gate' }, async ({ page }) => {
    await open(page)
    await ensureSidePanel(page, 'udapp', '#runTabView')
    const environment = page.locator('#selectExEnvOptions')
    const before = await environment.inputValue()
    for (const locale of ['zh-CN', 'zh-TW', 'en', 'zh-CN']) {
      await language(page, locale)
      const title = locale === 'en' ? 'Deploy & run transactions' : (locale === 'zh-CN' ? '部署与运行交易' : '部署與執行交易')
      await expect(page.locator('[data-id="sidePanelSwapitTitle"]')).toHaveText(title)
      expect(await environment.inputValue()).toBe(before)
    }
    await page.locator('[data-id="headerWorkspaceDropdown"]').click()
    await page.locator('[data-id="headerCreateWorkspace"]').click()
    await expect(page.getByText('工作区名称', { exact: true })).toBeVisible()
    // Inspect whichever real input is present; do not submit or replace a workspace.
    const dialog = page.locator('.modal:visible').last()
    await expect(dialog).toBeVisible()
    const field = dialog.locator('input[type="text"]').first()
    await field.fill('Settings')
    await language(page, 'zh-TW')
    await expect(field).toHaveValue('Settings')
    await expect(page.getByText('工作區名稱', { exact: true })).toBeVisible()
    const cancel = dialog.locator('button').filter({ hasText: /^取消$/ }).last()
    await cancel.click()
    await language(page, 'en')
    await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).not.toContainText('Settings')
  })

  test('ignores invalid saved locales and synchronizes a storage change from another tab', { tag: '@gate' }, async ({ page, context }) => {
    await page.addInitScript(() => { if (!localStorage.getItem('tronide.locale')) localStorage.setItem('tronide.locale', 'unsupported') })
    await open(page)
    const other = await context.newPage()
    await other.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
    await other.evaluate(() => localStorage.setItem('tronide.locale', 'zh-TW'))
    await expect(page.locator(selector)).toHaveValue('zh-TW')
    await expect(page.locator('[data-id="landingHeroTitle"]')).toHaveText('TRON 原生智慧合約 IDE')
    await other.close()
  })

  test('preserves deployed VM instances and localizes their accessible actions without changing ABI inputs', { tag: '@gate' }, async ({ page }) => {
    test.setTimeout(120_000)
    await open(page, false)
    await ensureFilePanel(page)
    const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
    if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
    await file.click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
    await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 60_000 })
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
    await page.locator('#runTabView button').filter({ hasText: /^Deploy$/ }).click()
    const instance = page.locator('.run-instance[data-shared="universalDappUiInstance"]').first()
    await expect(instance).toBeVisible({ timeout: 20_000 })
    const expander = instance.locator('[data-id="universalDappUiTitleExpander"]')
    const remove = instance.locator('[data-id="universalDappUiUdappClose"]')
    await expect(expander).toHaveAccessibleName('Expand Storage contract instance')
    await expander.click()
    await expect(instance.getByRole('button', { name: 'store', exact: true })).toBeVisible()
    const field = instance.locator('input:visible').first()
    await field.fill('123456')
    const instanceBefore = await instance.getAttribute('id')
    const actionNames = {
      'zh-CN': ['展开 Storage 合约实例', '收起 Storage 合约实例', '移除 Storage 合约实例'],
      'zh-TW': ['展開 Storage 合約實例', '收起 Storage 合約實例', '移除 Storage 合約實例'],
      en: ['Expand Storage contract instance', 'Collapse Storage contract instance', 'Remove Storage contract instance']
    }
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      await language(page, locale)
      await expect(page.locator('#versionSelector')).toHaveValue('builtin')
      await expect(instance).toHaveAttribute('id', instanceBefore!)
      await expect(instance.getByRole('button', { name: 'store', exact: true })).toBeVisible()
      await expect(field).toHaveValue('123456')
      const [expandName, collapseName, removeName] = actionNames[locale]
      await expect(expander).toHaveAccessibleName(collapseName)
      await expect(remove).toHaveAccessibleName(removeName)
      await expander.click()
      await expect(expander).toHaveAccessibleName(expandName)
      await expect(expander).toHaveAttribute('aria-expanded', 'false')
      await expander.click()
      await expect(expander).toHaveAccessibleName(collapseName)
      await expect(expander).toHaveAttribute('aria-expanded', 'true')
      await expect(field).toHaveValue('123456')
    }
  })
})

test('legacy adapter transfers bindings on morphs and never translates repurposed user-data nodes', { tag: '@gate' }, async ({ page }) => {
  const browserify = require('browserify')
  const path = require('path')
  const bundler = browserify(path.join(__dirname, 'fixtures/i18n-dom.cjs'), { standalone: 'i18nFixture' })
  const bundle = await new Promise<string>((resolve, reject) => bundler.bundle((error, buffer) => error ? reject(error) : resolve(buffer.toString())))
  await page.goto('about:blank')
  await page.addScriptTag({ content: bundle })
  const results = await page.evaluate(() => {
    const { html, i18nText, setLocale } = (window as any).i18nFixture
    html``
    html`${null}`
    const root = html`<section><p data-i18n-title="Settings" title="Settings">${i18nText('Settings')}</p><input data-i18n-placeholder="Optional workspace name" placeholder="Optional workspace name"></section>`
    const affixes = html`<div>(${i18nText('Settings')}) ${'Settings.sol'}</div>`
    const separated = html`<span>${i18nText('Wallet:')} ${i18nText('Not connected')}</span>`
    document.body.appendChild(root)
    root.querySelector('input').value = 'Settings <script>raw user value</script>'
    const input = root.querySelector('input')
    const placeholderEnglish = input.getAttribute('placeholder')
    const detached = html`<span>${i18nText('Cancel')}</span>`
    setLocale('zh-TW')
    const first = root.querySelector('p').textContent
    setLocale('zh-CN')
    const placeholderSimplified = input.getAttribute('placeholder')
    html.update(root, html`<section><p data-i18n-title="Compile" title="Compile">${i18nText('Compile')}</p><input></section>`)
    const morphed = { text: root.querySelector('p').textContent, title: root.querySelector('p').title }
    html.update(root, html`<section><p>${'Settings'}</p><input></section>`)
    setLocale('zh-TW')
    // A fragment/text root is valid too; it must not require hasAttribute.
    const textRoot = html`${i18nText('Settings')}`
    document.body.appendChild(textRoot)
    document.body.appendChild(detached)
    return {
      first,
      placeholderEnglish,
      placeholderSimplified,
      morphed,
      userText: root.querySelector('p').textContent,
      inputSame: input === root.querySelector('input'),
      value: input.value,
      detached: detached.textContent,
      affixes: affixes.textContent,
      separated: separated.textContent,
      scripts: document.querySelectorAll('section script').length
    }
  })
  expect(results).toEqual({
    first: '設定',
    placeholderEnglish: 'Optional workspace name',
    placeholderSimplified: '可选工作区名称',
    morphed: { text: '编译', title: '编译' },
    userText: 'Settings',
    inputSame: true,
    value: 'Settings <script>raw user value</script>',
    detached: '取消',
    affixes: '(設定) Settings.sol',
    separated: '錢包： 未連接',
    scripts: 0
  })
})
