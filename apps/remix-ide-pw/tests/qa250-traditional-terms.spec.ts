import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureSidePanel } from './helpers'

const language = '[data-id="headerInterfaceLanguage"]'
test('QA250 traditional terms: compiler language label changes copy, not selected language', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  const selected = await page.locator('#compilierLanguageSelector').inputValue()
  for (const [locale, copy] of [['zh-TW', '程式語言'], ['zh-CN', '编程语言'], ['en', 'Language']]) {
    await page.locator(language).selectOption(locale)
    await expect(page.locator('label[for="compilierLanguageSelector"]')).toHaveText(copy)
    await expect(page.locator('#compilierLanguageSelector')).toHaveValue(selected)
  }
})
test('QA250 traditional terms: metadata settings use local terms without toggling generation', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'settings', '[data-id="settingsLanguagePanel"]')
  const control = page.locator('[data-id="settingsTabGenerateContractMetadata"]')
  const selected = await control.isChecked()
  for (const [locale, copy] of [
    ['zh-TW', '產生合約中繼資料。在合約資料夾中產生 JSON 檔案，可指定合約依賴的程式庫位址；未指定時，TronIDE 會自動部署相依程式庫。'],
    ['en', 'Generate contract metadata. Generate a JSON file in the contract folder. Allows to specify library addresses the contract depends on. If nothing is specified, TronIDE deploys libraries automatically.']
  ]) {
    await page.locator(language).selectOption(locale)
    await expect(page.locator('[data-id="settingsTabGenerateContractMetadataLabel"]')).toHaveText(copy)
    expect(await control.isChecked()).toBe(selected)
  }
})
