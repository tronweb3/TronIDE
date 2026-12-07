/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel } from './helpers'

const cases = [
  { name: '__proto__', file: 'Dependency.sol', importPath: './Dependency.sol' },
  { name: 'toString', file: 'Dependency.sol', importPath: './Dependency.sol' },
  // Solidity requires escaped non-ASCII characters in an import string.
  { name: '__proto__', file: '合同.sol', importPath: './\\u5408\\u540c.sol' }
]

for (const { name, file, importPath } of cases) {
  test(`ROOT-08: ${name} with ${file} remains selectable and executes`, { tag: '@gate' }, async ({ page, context }, info) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await gotoHome(page)
    const dependency = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; library ImportedLibrary { function value() internal pure returns(uint) { return 77; } }'
    const source = `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; import "${importPath}"; contract ${name} { function value() external pure returns(uint) { return ImportedLibrary.value(); } }`
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles([
      { name: file, mimeType: 'text/plain', buffer: Buffer.from(dependency) },
      { name: 'Prototype.sol', mimeType: 'text/plain', buffer: Buffer.from(source) }
    ])
    await page.locator('[data-id="treeViewLitreeViewItemPrototype.sol"]').click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
    await expect(page.locator('#versionSelector')).toBeEnabled({ timeout: 30000 })
    await page.locator('#versionSelector').selectOption('builtin')
    await expect(page.locator('[data-id="compilerContainerCompileBtn"]')).toBeEnabled({ timeout: 45000 })
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText(name, { timeout: 45000 })
    await page.locator('[data-id="compiledContracts"]').selectOption(name)

    await page.locator('[data-id="compilation-details"]').click()
    await page.locator('[data-id="remixui_treeviewitem_metadata"] .remixui_copyDetails').click()
    const metadata = await page.evaluate(async () => JSON.parse(await navigator.clipboard.readText()))
    expect(Object.keys(metadata.sources)).toContain(file)
    expect(metadata.settings.compilationTarget['Prototype.sol']).toBe(name)
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()

    await ensureSidePanel(page, 'udapp', '#runTabView')
    await page.locator('#selectExEnvOptions').selectOption('vm-tron')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption(name)
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    const instance = page.locator('.instance').first()
    await expect(instance).toBeVisible({ timeout: 30000 })
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'value', exact: true }).click()
    await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('uint256: 77')
    await info.attach('actual-compiler-and-vm-consumer', {
      body: JSON.stringify({ name, file, metadata, readResult: await instance.locator('[data-contract-call-result="read"]').textContent(), compilerAndTransactionsMocked: false }),
      contentType: 'application/json'
    })
  })
}
