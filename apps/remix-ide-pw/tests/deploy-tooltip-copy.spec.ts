import { test, expect } from '@playwright/test'
import { gotoHome, createFile, setEditorText, useBuiltinCompiler } from './helpers'

for (const payable of [false, true]) {
  test(`QA250 constructor hover localizes owned Deploy while ABI names remain literal ${payable ? 'payable' : 'nonpayable'}`, { tag: '@gate' }, async ({ page }) => {
    test.setTimeout(120000)
    await gotoHome(page); await createFile(page, 'Tooltip234.sol')
    await setEditorText(page, `pragma solidity ^0.8.0; contract Tooltip234 { constructor(string memory source) ${payable ? 'payable' : ''} {} function Deploy(string memory source) public {} }`)
    await page.locator('#icon-panel div[plugin="solidity"]').click(); await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Tooltip234', { timeout: 30000 })
    await page.locator('#icon-panel div[plugin="udapp"]').click()
    await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
    await page.locator('#runTabView select[class^="contractNames"]').selectOption('Tooltip234')
    const suffix = payable ? 'transact (payable)' : 'transact (not payable)'
    const id = `Deploy - ${suffix}`
    const compact = page.locator(`button[data-id="${id}"]:visible`)
    const block = compact.locator('xpath=../..')
    const input = block.locator('input[title="string source"]')
    await input.fill('"Keep Deploy <b> literal"')
    const toggler = block.locator('[data-id="expandMethodParameters"]')
    for (const locale of ['en', 'zh-CN', 'zh-TW', 'en']) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      const name = locale === 'en' ? 'Deploy' : '部署'
      const action = locale === 'en' ? suffix : payable ? '交易（可接收付款）' : '交易（不可接收付款）'
      await expect(compact).toHaveAttribute('title', name + ' - ' + action)
      await expect(compact).toHaveText(name)
      await expect(toggler).toHaveAttribute('title', name)
      await expect(input).toHaveValue('"Keep Deploy <b> literal"')
      await toggler.click()
      const expanded = block.locator(`button[data-id="${id}"]:visible`)
      await expect(expanded).toHaveAttribute('title', name + ' - ' + action)
      await expect(block.locator('[data-id="multiParamManagerInputsource"]')).toHaveValue('"Keep Deploy <b> literal"')
      await block.locator('[data-id="collapseMethodParameters"]').click()
    }
    await compact.click()
    const instance = page.locator('.instance, [data-id^="instance"]').first()
    await expect(instance).toBeVisible({ timeout: 30000 })
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    const functionButton = instance.locator('button[data-id="Deploy - transact (not payable)"]:visible')
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      await expect(functionButton).toHaveText('Deploy')
      await expect(functionButton).toHaveAttribute('title', 'Deploy - ' + (locale === 'en' ? 'transact (not payable)' : '交易（不可接收付款）'))
      await expect(instance.locator('[data-id="expandMethodParameters"]')).toHaveAttribute('title', 'Deploy')
    }
  })
}
