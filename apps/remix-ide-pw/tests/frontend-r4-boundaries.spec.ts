/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureSidePanel, useBuiltinCompiler, blockCompilerSources } from './helpers'

const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n'
async function uploadCompile (page: Page, files: Record<string, string>, entry: string) {
  await gotoHome(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(Object.entries(files).map(([name, content]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })))
  await page.locator(`[data-id="treeViewLitreeViewItem${entry}"]`).click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toBeVisible({ timeout: 30000 })
}

test('same-name compiler artifacts remain separately selectable and deploy the selected file', { tag: '@gate' }, async ({ page }, info) => {
  await uploadCompile(page, {
    'R4A.sol': header + 'contract Twin { function first() external pure returns(uint){return 1;} }',
    'R4B.sol': header + 'contract Twin { function second() external pure returns(uint){return 2;} }',
    'R4Entry.sol': header + 'import {Twin as A} from "./R4A.sol"; import {Twin as B} from "./R4B.sol"; contract Entry {}'
  }, 'R4Entry.sol')
  await page.screenshot({ path: info.outputPath('compiler-before-assertion.png') })
  await expect(page.locator('[data-id="compiledContracts"] option').filter({ hasText: /^Twin/ })).toHaveCount(2)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  const contracts = page.locator('#runTabView select').filter({ has: page.locator('option').filter({ hasText: 'Twin - R4B.sol' }) })
  await contracts.selectOption({ label: 'Twin - R4B.sol' })
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  const instance = page.locator('.instance').first()
  await expect(instance).toBeVisible({ timeout: 30000 })
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await expect(instance.getByRole('button', { name: 'second', exact: true })).toBeVisible()
  await expect(instance.getByRole('button', { name: 'first', exact: true })).toHaveCount(0)
  await instance.getByRole('button', { name: 'second', exact: true }).click()
  await expect(instance).toContainText('uint256: 2')
  await expect(page.locator('#journal')).toContainText('Twin.second()')
  await expect(page.locator('#journal')).not.toContainText('Twin.(fallback)')
})

test('flattened NatSpec import aliases remain compilable', { tag: '@gate' }, async ({ page }, info) => {
  await uploadCompile(page, {
    'R4Base.sol': header + 'contract Base { /// Return a value.\n function f() public virtual returns(uint){return 1;} }',
    'R4Doc.sol': header + 'import {Base as Alias} from "./R4Base.sol"; contract Doc is Alias { /// @inheritdoc Alias\n function f() public override returns(uint){return 2;} }'
  }, 'R4Doc.sol')
  if (await page.locator('#icon-panel div[plugin="contractVerification"]').count() === 0) {
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
  }
  await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationFlatten"]')
  await page.locator('[data-id="contractVerificationFlatten"]').click()
  const output = page.locator('[data-id="contractVerificationFlattenText"]')
  await expect(output).toBeVisible()
  await page.screenshot({ path: info.outputPath('flatten-before-assertion.png') })
  await expect(output).toHaveValue(/@inheritdoc Base/)
  await expect(output).not.toHaveValue(/@inheritdoc Alias/)
})

test('Gist re-import cannot silently overwrite a saved local edit', { tag: '@gate' }, async ({ page }, info) => {
  const id = 'aabbccddeeff00112233445566778899'
  await blockCompilerSources(page)
  await page.route('https://api.github.com/gists/' + id, route => route.fulfill({ json: { files: { 'R4.txt': { content: 'remote', truncated: false } } } }))
  await gotoHome(page)
  await page.goto('/#gist=' + id)
  // The Gist importer binds gist-sample; a reload can leave the workspace
  // selector showing a different workspace. Read the bound persistent target,
  // not whichever workspace that unrelated control currently advertises.
  const path = '.workspaces/gist-sample/gist-' + id + '/R4.txt'
  const readImportedFile = () => page.evaluate((target) => {
    try { return (window as any).remixFileSystem.readFileSync(target, 'utf8') } catch (error) { return null }
  }, path)
  await expect.poll(readImportedFile).toBe('remote')
  await page.evaluate(async ({ path }) => {
    ;(window as any).remixFileSystem.writeFileSync(path, 'local edited version')
    await (window as any).tronideWorkspaceStorage.whenIdle()
  }, { path })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeAttached({ timeout: 30000 })
  await page.screenshot({ path: info.outputPath('gist-before-assertion.png') })
  // A conflicting import must wait for an explicit decision, not merely retain
  // an old editor buffer above overwritten persistent bytes.
  await expect(page.getByRole('dialog')).toContainText(/Replace existing|Confirm overwrite/)
  expect(await readImportedFile()).toBe('local edited version')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await readImportedFile()).toBe('local edited version')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByRole('dialog')).toContainText('Replace existing')
  await page.getByRole('dialog').getByRole('button', { name: 'OK', exact: true }).click()
  await expect.poll(readImportedFile).toBe('remote')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect.poll(readImportedFile).toBe('remote')
})

test('compiler copy controls contain no nested interactive elements and retain exact labels', { tag: '@gate' }, async ({ page }) => {
  await uploadCompile(page, { 'R4Copy.sol': header + 'contract Copy {}' }, 'R4Copy.sol')
  await expect(page.locator('#compileTabView button button')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Copy ABI to clipboard', exact: true })).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Copy Bytecode to clipboard', exact: true })).toHaveCount(1)
})

test('template help follows simplified and traditional Chinese without changing template names', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  for (const locale of ['zh-CN', 'zh-TW']) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await page.locator('[data-id="workspaceCreate"]').click()
    await expect(page.locator('#wsTemplateSelect option[value="simple-storage"]')).toHaveAttribute('title', locale === 'zh-CN' ? /最小存储合约/ : /最小儲存合約/)
    await expect(page.locator('#wsTemplateSelect option[value="simple-storage"]')).toHaveText('SimpleStorage')
    await page.locator('[data-id="workspacesModalDialog-modal-footer-cancel-react"]').click()
  }
})

test('unit-test controls reflect a missing directory before the first click', { tag: '@gate' }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await gotoHome(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill('r4-unit-empty')
  await page.locator('[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('r4-unit-empty')
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  await page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]').click()
  await page.locator('#icon-panel div[plugin="solidityUnitTesting"]').click()
  const create = page.locator('[data-id="testTabGenerateTestFolder"]')
  const sample = page.locator('[data-id="testTabGenerateTestFile"]')
  await expect(create).toBeEnabled()
  await expect(sample).toBeDisabled()
  await create.click()
  await expect(create).toBeDisabled()
  await expect(sample).toBeEnabled()
  await sample.click()
  await expect(page.locator('remix-tab[id$="_test.sol"]')).toBeVisible()
  expect(errors).toEqual([])
})
