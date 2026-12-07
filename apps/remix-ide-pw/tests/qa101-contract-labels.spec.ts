import { test, expect, Page } from '@playwright/test'
import { gotoHome, useBuiltinCompiler, ensureSidePanel } from './helpers'

async function upload (page: Page, name: string, content: string, path = name) {
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })
  await expect(page.locator(`[data-id="treeViewLitreeViewItem${path}"]`)).toBeVisible()
}

test('CORE-105: same-basename contracts have distinct labels without lengthening ordinary labels', { tag: '@gate' }, async ({ page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await gotoHome(page)
  for (const [folder, value] of [['alpha', 1], ['beta', 2]] as const) {
    await page.locator('[data-id="treeViewDivtreeViewItem"] > span > div').click()
    await page.locator('[data-id="fileExplorerNewFilecreateNewFolder"]').click()
    const input = page.getByRole('textbox', { name: 'Folder name', exact: true })
    await input.fill(folder); await input.press('Enter')
    await page.locator(`[data-id="treeViewLitreeViewItem${folder}"]`).click()
    await upload(page, 'Token.sol', `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract Token { function value() external pure returns(uint) { return ${value}; } function only${folder}() external pure {} }`, `${folder}/Token.sol`)
  }
  await page.locator('[data-id="treeViewDivtreeViewItem"] > span > div').click()
  await upload(page, 'Main.sol', '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; import {Token as AlphaToken} from "./alpha/Token.sol"; import {Token as BetaToken} from "./beta/Token.sol"; contract Main {}')
  await page.locator('[data-id="treeViewLitreeViewItemMain.sol"]').click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Main', { timeout: 45000 })
  const options = await page.locator('[data-id="compiledContracts"] option').evaluateAll(elements => elements.map(element => ({ value: (element as HTMLOptionElement).value, label: element.textContent })))
  const tokenOptions = options.filter(option => option.value.endsWith(':Token'))
  expect(tokenOptions.length).toBe(2)
  expect(tokenOptions.map(option => option.label).sort()).toEqual(['Token (alpha/Token.sol)', 'Token (beta/Token.sol)'])
  expect(options.find(option => option.value === 'Main')?.label).toBe('Main (Main.sol)')
  const copied = []
  for (const option of tokenOptions) {
    const source = option.value.replace(/:Token$/, '')
    const folder = source.split('/')[0]
    await page.locator('[data-id="compiledContracts"]').selectOption(option.value)
    await page.locator('[data-id="compilation-details"]').click()
    await expect(page.getByRole('dialog')).toContainText(option.value)
    await page.locator('[data-id="remixui_treeviewitem_metadata"] .remixui_copyDetails').click()
    const metadata = await page.evaluate(async () => JSON.parse(await navigator.clipboard.readText()))
    expect(metadata.settings.compilationTarget).toEqual({ [source]: 'Token' })
    await page.locator('[data-id="remixui_treeviewitem_bytecode"] .remixui_copyDetails').click()
    const detailBytecode = await page.evaluate(async () => JSON.parse(await navigator.clipboard.readText()))
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await page.locator('.remixui_contractHelperButtons').getByText('ABI', { exact: true }).click()
    const abi = await page.evaluate(async () => JSON.parse(await navigator.clipboard.readText()))
    expect(abi).toEqual(metadata.output.abi)
    expect(abi.filter(entry => entry.type === 'function').map(entry => entry.name).sort()).toEqual(['only' + folder, 'value'])
    await page.locator('.remixui_contractHelperButtons').getByText('Bytecode', { exact: true }).click()
    const bytecode = await page.evaluate(async () => navigator.clipboard.readText())
    expect(bytecode).toMatch(/^[0-9a-f]+$/i)
    expect(bytecode).toBe(detailBytecode.object)
    copied.push({ source, label: option.label, abi, bytecode, metadataTarget: metadata.settings.compilationTarget })
  }
  expect(copied[0].bytecode).not.toBe(copied[1].bytecode)
  await info.attach('qualified-contract-selection-and-copy', { body: JSON.stringify({ options, copied }), contentType: 'application/json' })
  await page.screenshot({ path: info.outputPath('qualified-contract-labels.png') })
})
