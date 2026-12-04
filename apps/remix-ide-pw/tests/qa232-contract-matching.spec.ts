import { test, expect } from '@playwright/test'
import { gotoHome, dismissWelcomeModal, ensureSidePanel, ensureFilePanel, useBuiltinCompiler, readSavedFile, getEditorText } from './helpers'
import { createWorkspaceBundle } from '../../../libs/remix-code-reader/src/services/tron-workspace-bundle'
import fs from 'node:fs'

for (const immutable of [false, true]) {
  test(`QA232 II-2/II-3 @gate: ${immutable ? 'immutable' : 'ordinary'} similar contracts keep their VM transaction and debugger source identity`, async ({ page }, info) => {
    test.setTimeout(150000)
    const files: Record<string, string> = {}
    for (const [file, method] of [['A.sol', 'first'], ['B.sol', 'second']]) {
      files[file] = `pragma solidity ^0.8.0;\ncontract Twin {\n uint public ${immutable ? 'immutable ' : ''}salt;\n uint public value;\n constructor(uint x) { salt=x; }\n function ${method}(uint num) external { value=num; }\n}`
    }
    files['Entry.sol'] = 'pragma solidity ^0.8.0; import {Twin as A} from "./A.sol"; import {Twin as B} from "./B.sol";'
    // Only remote compiler discovery is disabled. The bundled compiler, VM,
    // transaction listener, debugger resolver and source mapping are real.
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await gotoHome(page)
    const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
    const chooser = page.waitForEvent('filechooser')
    await page.locator('[data-id="landingWorkspaceBundleImport"]').click()
    await (await chooser).setFiles({ name: 'contract-identity.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(createWorkspaceBundle({ workspaceName: 'qa232-contract-identity', files }))) })
    await expect(page.locator('[data-id="landingWorkspaceBundlePreview"]')).toBeVisible()
    await page.locator('#modal-footer-ok').click()
    for (const [name, content] of Object.entries(files)) await expect.poll(() => readSavedFile(page, name)).toBe(content)
    await ensureFilePanel(page)
    await page.locator('[data-id="treeViewLitreeViewItemEntry.sol"]').click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
    await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toBeVisible({ timeout: 30000 })
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await page.locator('#selectExEnvOptions').selectOption('vm-tron')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption('B.sol:Twin')
    await dismissWelcomeModal(page)
    await page.locator('#runTabView input[title="uint256 x"]').fill('42')
    await page.locator('[data-id="Deploy - transact (not payable)"]', { hasText: 'Deploy' }).click()
    const instance = page.locator('.instance').first()
    await expect(instance).toBeVisible({ timeout: 30000 })
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.locator('button[title="salt - call"]', { hasText: 'salt' }).click()
    await expect(instance.locator('[data-contract-call-result="read"]').filter({ hasText: /uint256:\s*42\b/ })).toBeVisible()
    await instance.locator('input[title="uint256 num"]').fill('77')
    await instance.locator('button[title="second - transact (not payable)"]', { hasText: 'second' }).click()
    const debug = page.locator('[data-shared="txLoggerDebugButton"]')
    await expect(debug).toHaveCount(2, { timeout: 30000 })
    const transaction = await debug.last().locator('..').locator('..').innerText()
    expect.soft(transaction, 'actual terminal must decode the second contract method, never fallback').toContain('Twin.second(uint256)')
    await instance.locator('button[title="value - call"]', { hasText: 'value' }).click()
    await expect(instance.locator('[data-contract-call-result="read"]').filter({ hasText: /uint256:\s*77\b/ })).toBeVisible()
    await debug.last().click()
    await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 60000 })
    await page.getByText('Solidity Locals', { exact: true }).click()
    const locals = page.locator('[data-id="solidityLocals"]')
    const forward = page.locator('[data-id="buttonNavigatorIntoForward"]')
    const samples = []
    for (let i = 0; i < 45; i++) {
      await page.waitForTimeout(650) // actual decoder debounce is 500ms
      const sample = { step: await page.locator('#slider').inputValue(), source: await getEditorText(page), locals: await locals.innerText() }
      samples.push(sample)
      if (/num:\s*77\b/.test(sample.locals) || !await forward.isEnabled()) break
      await forward.click()
    }
    fs.writeFileSync(info.outputPath('observations.json'), JSON.stringify({ immutable, files, transaction, samples }, null, 2))
    await page.screenshot({ path: info.outputPath('source-and-locals.png') })
    const actual = samples.find(sample => /num:\s*77\b/.test(sample.locals))
    expect(actual, 'the real debugger exposes the call argument').toBeTruthy()
    expect(actual?.source, 'source map selects B.sol, never the fuzzy predecessor A.sol').toBe(files['B.sol'])
    // A reverse/forward jump must resolve the same source again, not re-use A.
    await page.locator('#slider').press('Home')
    await page.locator('#slider').press('End')
    await expect.poll(() => getEditorText(page)).toBe(files['B.sol'])
  })
}
