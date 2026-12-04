import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, useBuiltinCompiler } from './helpers'
import fs from 'node:fs'
const solc = require('solc')
const header = '// 中文 offsets 🧪\npragma solidity ^0.8.0;\n'

function compile (sources: Record<string, { content: string }>) {
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings: { metadata: { bytecodeHash: 'none' }, outputSelection: { '*': { '*': ['abi', 'evm.deployedBytecode.object', 'userdoc'] } } } })))
  expect((output.errors || []).filter(error => error.severity === 'error')).toEqual([])
  return output
}

for (const style of ['line', 'block']) {
  test(`QA232 I-1/II-1 @gate: ${style} SPDX plus re-exported inheritdoc flatten through the panel without losing code`, async ({ page }, info) => {
    test.setTimeout(90000)
    const docs = style === 'line' ? '/// SPDX-License-Identifier: MIT\n/// @inheritdoc NB.NA.Base\n' : '/** SPDX-License-Identifier: MIT\n * @inheritdoc NB.NA.Base\n */\n'
    const sources = {
      'Q232Base.sol': { content: header + 'contract Base { /// Returns a value.\n function f() public virtual returns(uint){return 1;} }' },
      'Q232Exports.sol': { content: header + 'import * as NA from "./Q232Base.sol";' },
      'Q232Doc.sol': { content: header + 'import * as NB from "./Q232Exports.sol"; contract Doc is NB.NA.Base {\n' + docs + 'function f() public override returns(uint){return 2;} function g() external pure returns(uint){return 3;} string public note = "@inheritdoc NB.NA.Base"; }' }
    }
    const original = compile(sources).contracts['Q232Doc.sol'].Doc
    // Block optional remote catalogs, but retain the same-origin built-in compiler.
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await gotoHome(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(Object.entries(sources).map(([name, source]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(source.content) })))
    await page.locator('[data-id="treeViewLitreeViewItemQ232Doc.sol"]').click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
    await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toBeVisible({ timeout: 30000 })
    if (await page.locator('#icon-panel div[plugin="contractVerification"]').count() === 0) {
      await page.locator('#icon-panel div[plugin="pluginManager"]').click()
      await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
    }
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationFlatten"]')
    await page.locator('[data-id="contractVerificationFlatten"]').click()
    const output = page.locator('[data-id="contractVerificationFlattenText"]')
    await expect(output).toBeVisible()
    const content = await output.inputValue()
    fs.writeFileSync(info.outputPath('panel-flattened.sol'), content)
    await page.screenshot({ path: info.outputPath('panel-flattened.png') })
    expect(content).toMatch(/@inheritdoc Base\b/)
    expect(content).toContain('"@inheritdoc NB.NA.Base"')
    // Recompile the exact public-panel output with the same native compiler
    // used for the original fixtures; no product flattener is imported here.
    const flattened = compile({ 'Flat.sol': { content } }).contracts['Flat.sol'].Doc
    expect(flattened.abi).toEqual(original.abi)
    expect(flattened.evm.deployedBytecode.object).toBe(original.evm.deployedBytecode.object)
    expect(flattened.userdoc.methods['f()'].notice).toContain('Returns a value.')
  })
}
