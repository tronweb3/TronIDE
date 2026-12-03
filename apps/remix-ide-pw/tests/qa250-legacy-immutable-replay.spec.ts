import { expect, test } from '@playwright/test'
import { blockCompilerSources, ensureFilePanel, ensureSidePanel, gotoHome, readSavedFile } from './helpers'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const solc = require('solc')
for (const optimized of [false, true]) {
  test('QA250 #98 legacy immutable factory replays and retains constructor value optimized=' + optimized, async ({ page }) => {
    const content = 'pragma solidity >=0.8.0; contract Child3 { uint public immutable value; constructor(uint x) { value=x; } } contract Factory3 { uint public immutable seed; constructor(uint x) { seed=x; } function make() external returns(address) { return address(new Child3(3)); } }'
    const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Case3.sol': { content } }, settings: { optimizer: { enabled: optimized, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } } })))
    expect((output.errors || []).filter((error: any) => error.severity === 'error')).toEqual([])
    const compiled = output.contracts['Case3.sol'].Factory3
    await blockCompilerSources(page)
    await gotoHome(page)
    await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
    await page.locator('#selectExEnvOptions').selectOption('vm-tron')
    await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
    const sender = await page.locator('#txorigin').inputValue()
    const scenario = JSON.stringify({ accounts: { 'account{0}': sender }, linkReferences: {}, abis: { legacy: compiled.abi }, transactions: [{ timestamp: 1, record: { type: 'constructor', from: 'account{0}', value: '0', parameters: ['7'], abi: 'legacy', contractName: 'Factory3', bytecode: compiled.evm.bytecode.object } }] })
    await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'legacy98.json', mimeType: 'application/json', buffer: Buffer.from(scenario) })
    await page.locator('[data-id="treeViewLitreeViewItemlegacy98.json"]').click()
    await ensureSidePanel(page, 'udapp', '#runTabView')
    const card = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
    if (!await page.locator('button.runtransaction').isVisible()) await card.locator('i[class*="arrow"]').first().click()
    await page.locator('button.runtransaction').click()
    await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(1)
    const instance = page.locator('.instance').first()
    await expect(instance).toBeVisible()
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'seed', exact: true }).click()
    await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('7')
    expect(await readSavedFile(page, 'legacy98.json')).toBe(scenario)
  })
}
