import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome, createFile, setEditorText, ensureSidePanel, useBuiltinCompiler, seedGithubBffSession } from './helpers'

const language = '[data-id=headerInterfaceLanguage]'

test('@gate QA213 disconnected and connected account hover tracks language without translating the login', async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  const advanced = page.locator('[data-id=landingAdvancedToolsToggle]')
  if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
  const status = page.locator('[data-id=landingGithubAccountStatus]')
  for (const [locale, text] of [['zh-CN', '未连接。'], ['zh-TW', '未連線。'], ['en', 'Not connected.']]) {
    await page.locator(language).selectOption(locale)
    await expect(status).toHaveAttribute('title', new RegExp(text))
  }
  // Only the BFF transport is synthetic. No real account or token is used.
  await seedGithubBffSession(page, 'Settings')
  if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
  for (const [locale, text] of [['zh-CN', '已连接为 Settings'], ['zh-TW', '已連線為 Settings'], ['en', 'Connected as Settings']]) {
    await page.locator(language).selectOption(locale)
    await expect(status).toHaveAttribute('title', text)
    await expect(status).toHaveText('Settings')
  }
})

test('@gate QA213 standalone release navigation uses its own saved-language catalog', async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  for (const [locale, expected] of [['zh-CN', '版本说明导航'], ['zh-TW', '版本說明導航'], ['en', 'Release Notes navigation']]) {
    await page.locator(language).selectOption(locale)
    await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
    const nav = page.locator('nav[data-i18n-aria-label="Release Notes navigation"]')
    await expect(nav).toBeVisible()
    await expect(nav).toHaveAttribute('aria-label', expected)
    await gotoHome(page)
  }
})

test('@gate QA213 VM function titles and expanded actions translate while ABI names and input bytes stay literal', async ({ page }) => {
  test.setTimeout(120_000)
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
  await gotoHome(page)
  await createFile(page, 'Hover213.sol')
  await setEditorText(page, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract Hover213 { function Settings(string memory value) external pure returns(string memory){return value;} function Save(string memory value) external {} function Open(string memory value) external payable {} }')
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
  await expect(page.locator('[data-id=compiledContracts]')).toContainText('Hover213')
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1)
  await page.locator('.instance [data-id=universalDappUiTitleExpander]').click()
  const expanded = page.locator('.instance [data-id=multiParamManagerInputvalue]')
  for (const toggle of await page.locator('.instance [data-id=expandMethodParameters]').all()) await toggle.click()
  for (const input of await expanded.all()) await input.fill('Settings literal input')
  for (const [locale, call, transact] of [['zh-CN', '调用', '交易'], ['zh-TW', '調用', '交易'], ['en', 'call', 'transact']]) {
    await page.locator(language).selectOption(locale)
    for (const [name, suffix] of [['Settings', 'call'], ['Save', 'transact (not payable)'], ['Open', 'transact (payable)']]) {
      const action = page.locator(`.instance [data-id="${name} - ${suffix}"]`).last()
      await expect(action).toBeVisible()
      await expect(action).toHaveAttribute('title', new RegExp(`${name}.*${suffix === 'call' ? call : transact}`))
      await expect(action).toHaveText(suffix === 'call' ? call : transact)
    }
    for (const input of await expanded.all()) await expect(input).toHaveValue('Settings literal input')
  }
  await page.locator('.instance [data-id="Settings - call"]').last().click()
  await expect(page.locator('.instance')).toContainText('Settings literal input')
  await expect(page.locator('.instance')).toHaveCount(1)
})

test('@gate QA213 Deploy connection failure translates the known wallet diagnostic as well as its prefix', async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  const advanced = page.locator('[data-id=landingAdvancedToolsToggle]')
  if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
  await page.locator(language).selectOption('zh-CN')
  await page.locator('[data-id=landingRecipeNileDeploy]').click()
  const toast = page.locator('[data-shared=tooltipPopup]').filter({ hasText: 'TronLink' }).last()
  await expect(toast).toContainText('无法连接 TronLink：当前浏览器中没有可用的 TronLink。')
  await page.locator(language).selectOption('zh-TW')
  await expect(toast).toContainText('無法連線至 TronLink：目前瀏覽器中沒有可用的 TronLink。')
})

test('@gate QA213 VM account creation feedback preserves its real new address through locale changes', async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  const before = await page.locator('#txorigin option').allTextContents()
  await page.locator(language).selectOption('zh-CN')
  await page.locator('#remixRunPlus').click()
  await expect(page.locator('#txorigin option')).toHaveCount(before.length + 1)
  const toast = page.locator('[data-shared=tooltipPopup]').filter({ hasText: '已创建账户' }).last()
  await expect(toast).toBeVisible()
  const address = (await toast.innerText()).match(/T[1-9A-HJ-NP-Za-km-z]{33}/)?.[0]
  expect(address).toBeTruthy()
  await page.locator(language).selectOption('zh-TW')
  await expect(page.locator('[data-shared=tooltipPopup]').filter({ hasText: address! }).last()).toContainText('已建立帳戶 ' + address)
})
