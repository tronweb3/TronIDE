import { test, expect } from '@playwright/test'
import { gotoHome, createFile, setEditorText, readSavedFile, ensureSidePanel, useBuiltinCompiler, blockCompilerSources } from './helpers'

test('quick compile persists unsaved editor changes before reading compiler inputs', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await gotoHome(page)
  await createFile(page, 'Fresh.sol')
  await setEditorText(page, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract Before {}')
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  const updated = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract AfterUnsaved {}'
  await setEditorText(page, updated)
  expect(await readSavedFile(page, 'Fresh.sol')).not.toBe(updated)
  await page.locator('[data-id="tabProxyCompileCurrent"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('AfterUnsaved', { timeout: 30_000 })
  expect(await readSavedFile(page, 'Fresh.sol')).toBe(updated)
})

test('AI settings bottom disclosure is keyboard reachable without changing its layout', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (!await settings.isVisible()) await page.locator('[data-id="headerToggleAiPanel"]').click()
  if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
  const collapse = page.locator('.collapse-wrap > button')
  await expect(collapse).toBeVisible()
  await expect(collapse).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(collapse).toHaveCSS('border-width', '0px')
  await page.locator('[data-id="aiAdvancedSettings"] > summary').focus()
  await page.keyboard.press('Tab')
  await expect(collapse).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(settings).toHaveAttribute('aria-expanded', 'false')
  await settings.click()
  await collapse.focus()
  await page.keyboard.press('Space')
  await expect(settings).toHaveAttribute('aria-expanded', 'false')
})

test('contract parameter views preserve empty strings, escapes and whitespace in VM calls', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await gotoHome(page)
  await createFile(page, 'Strings.sol')
  await setEditorText(page, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract Strings { function echo(string memory text) public pure returns (uint256) { return bytes(text).length; } function number(uint256 value) public pure returns (uint256) { return value; } }')
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="tabProxyCompileCurrent"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Strings', { timeout: 30_000 })
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await page.locator('button[data-id="Deploy - transact (not payable)"]:visible').click()
  const instance = page.locator('.instance').first()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  const input = instance.locator('input[data-id="string text"]')
  const expand = instance.locator('[data-id="expandMethodParameters"][title="echo"]')
  const expanded = instance.locator('[data-id="multiParamManagerInputtext"]')
  const collapse = instance.getByRole('button', { name: 'Collapse parameters', exact: true })
  await input.fill('"previous"'); await expand.click(); await collapse.click()
  await input.fill('""'); await expand.click()
  await expect(expanded).toHaveValue('""')
  await instance.locator('button[data-id="echo - call"]:visible').click()
  await expect(instance.locator('[data-id="contractCallResult"]').first()).toContainText('uint256: 0')
  await expanded.fill(''); await collapse.click(); await expect(input).toHaveValue('')
  await input.fill('"broken'); await expand.click()
  await expect(input).toBeVisible()
  await expect(instance.getByText('Check argument syntax.', { exact: true })).toBeVisible()
  for (const value of ['a"b', '  x  ', 'a\nb']) {
    await input.fill(JSON.stringify(value))
    await instance.locator('button[data-id="echo - call"]:visible').click()
    await expect(instance.locator('[data-id="contractCallResult"]').first()).toContainText('uint256: ' + value.length)
  }
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await instance.locator('input[data-id="uint256 value"]').fill('9007199254740993')
  await instance.locator('button[data-id="number - call"]:visible').click()
  await expect(page.getByText('整数超出安全范围', { exact: true })).toBeVisible()
})

test('excluded artifacts do not hide source search results or bury Git changes', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await createFile(page, 'Needle.sol')
  await setEditorText(page, '// qa_filtered_needle')
  await page.keyboard.press('Control+S')
  await expect.poll(() => readSavedFile(page, 'Needle.sol')).toContain('qa_filtered_needle')
  // Synthetic workspace fixtures only; the real collector and Git panel run unchanged.
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const name = (document.querySelector('[data-id="workspacesSelect"]') as HTMLSelectElement).value
    const dir = '.workspaces/' + name + '/artifacts'
    if (!fs.existsSync(dir)) fs.mkdirSync(dir)
    for (let i = 0; i < 205; i++) fs.writeFileSync(dir + '/qa-' + i + '.json', '{}')
  })
  await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  await page.locator('[data-id="globalSearchInclude"]').fill('Needle.sol')
  await page.locator('[data-id="globalSearchInput"]').fill('qa_filtered_needle')
  await expect(page.locator('[data-id="globalSearchMeta"]')).toContainText('1 results')
  await expect(page.locator('[data-id="globalSearchResultItem"]')).toHaveCount(1)
  if (!await page.locator('#icon-panel div[plugin="gitPanel"]').count()) {
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    await page.locator('[data-id="pluginManagerComponentActivateButtongitPanel"]').click()
  }
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  if (await page.locator('[data-id="gitInit"]').isVisible()) await page.locator('[data-id="gitInit"]').click()
  const group = page.locator('[data-id="gitGeneratedFiles"]')
  await expect(group).toBeVisible()
  await expect(group).not.toHaveAttribute('open')
  await expect(group.locator('[data-id="gitFileRow"]')).toHaveCount(205)
  await expect(group.locator('[data-id="gitFileRow"]').first()).toBeHidden()
  await expect(page.locator('[data-id="gitReviewFile"][title="Needle.sol"]')).toBeVisible()
  await group.locator('summary').click()
  await expect(group.locator('[data-id="gitFileRow"]').first()).toBeVisible()
})

test('unit test headers stay attached to their own file when paths previously collided', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(150_000)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await gotoHome(page)
  await createFile(page, 'Compiler.sol')
  await setEditorText(page, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract Compiler {}')
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const name = (document.querySelector('[data-id="workspacesSelect"]') as HTMLSelectElement).value
    const dir = '.workspaces/' + name + '/qa-tests'
    fs.mkdirSync(dir)
    for (const [filename, pass] of [['a.b_test.sol', true], ['a_b_test.sol', false]]) {
      fs.writeFileSync(dir + '/' + filename, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; import "remix_tests.sol"; contract CollisionSuite { function check() public { Assert.ok(' + pass + ', "Synthetic collision fixture"); } }')
    }
  })
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  await page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]').click()
  await ensureSidePanel(page, 'solidityUnitTesting', '[data-id="uiPathInput"]')
  await page.locator('[data-id="uiPathInput"]').fill('qa-tests')
  await page.locator('[data-id="uiPathInput"]').press('Enter')
  await expect(page.locator('.singleTest')).toHaveCount(2)
  await page.locator('#checkAllTests').check()
  const output = page.locator('[data-id="testTabSolidityUnitTestsOutput"]')
  for (let run = 0; run < 2; run++) {
    await page.locator('[data-id="testTabRunTestsTabRunAction"]').click()
    await expect(page.locator('[data-id="testTabRunProgress"]')).toContainText('Completed', { timeout: 120_000 })
    const headers = output.locator('[data-id="testTabSolidityUnitTestsOutputheader"]')
    await expect(headers).toHaveCount(2)
    await expect(headers.filter({ hasText: 'a.b_test.sol' })).toContainText('PASS')
    await expect(headers.filter({ hasText: 'a_b_test.sol' })).toContainText('FAIL')
    const ids = await headers.evaluateAll(elements => elements.map(element => element.id))
    expect(new Set(ids).size).toBe(2)
  }
})
