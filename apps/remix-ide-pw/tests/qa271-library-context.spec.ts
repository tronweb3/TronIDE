import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile } from './helpers'

const library = 'pragma solidity ^0.8.0; library Inner { function a() public pure returns(uint) { return 1; } } '
const cases = [
  { name: 'constructor', code: library + 'contract Main {uint public v; constructor(){v=Inner.a();}}', value: 1, count: 2 },
  { name: 'later call', code: library + 'contract Main {function v() external view returns(uint){return Inner.a();}}', value: 1, count: 2 },
  { name: 'nested shared library', code: library + 'library Outer {function a() public view returns(uint){return Inner.a()+2;}} contract Main {uint public v; constructor(){v=Outer.a()+Inner.a();}}', value: 4, count: 3 }
]
for (const c of cases) {
  test(`QA271 ${c.name} compile once then deploy fast-node-fast uses current-context libraries @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'ContextLibrary.sol', mimeType: 'text/plain', buffer: Buffer.from(c.code) })
    await page.locator('[data-id="treeViewLitreeViewItemContextLibrary.sol"]').click()
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
    if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
    if (await page.locator('#optimize').isChecked()) await page.locator('label[for="optimize"]').click()
    await expect(page.locator('#autoCompile')).not.toBeChecked()
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Main', { timeout: 45000 })
    await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption('Main')
    const observations = []
    try {
      for (const mode of ['vm-tron', 'vm-tron-node', 'vm-tron']) {
        await page.locator('#selectExEnvOptions').selectOption(mode)
        await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
        const instances = await page.locator('.instance').count()
        const transactions = await page.locator('[data-shared="txLoggerDebugButton"]').count()
        await page.getByRole('button', { name: 'Deploy', exact: true }).click()
        const disclosure = page.locator('[data-id="automaticLibraryDeploymentConfirmation"]')
        await expect(disclosure).toHaveAttribute('data-library-count', String(c.count - 1))
        await expect(disclosure).toContainText(`${c.count} transactions in total.`)
        await expect(disclosure.locator('li')).toHaveCount(c.count - 1)
        await page.getByRole('button', { name: 'Deploy libraries and contract', exact: true }).click()
        await expect(page.locator('.instance')).toHaveCount(instances + 1, { timeout: 30000 })
        await expect(page.locator('[data-shared="txLoggerDebugButton"]')).toHaveCount(transactions + c.count)
        const instance = page.locator('.instance').last()
        await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
        await instance.getByRole('button', { name: 'v', exact: true }).click()
        await expect(instance.locator('[data-contract-call-result="read"] [data-id="treeViewDiv0"]')).toContainText(new RegExp('uint256:\\s*' + c.value + '(?:\\s|$)'))
        observations.push({ mode, transactionDelta: c.count, value: await instance.locator('[data-contract-call-result="read"]').textContent() })
      }
      expect(await readSavedFile(page, 'ContextLibrary.sol')).toBe(c.code)
    } finally {
      await info.attach('compile-once-context-observations', { body: JSON.stringify({ observations, terminal: await page.locator('[data-id="terminalJournal"]').textContent() }), contentType: 'application/json' })
    }
  })
}
