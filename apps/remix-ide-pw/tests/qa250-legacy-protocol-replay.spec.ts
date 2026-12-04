import { expect, test } from '@playwright/test'
import { blockCompilerSources, ensureFilePanel, ensureSidePanel, gotoHome, readSavedFile } from './helpers'
// Compiler output is real. The legacy fixture deliberately omits runtime and
// source maps, and no live compiler artifact exists in the browser on replay.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const solc = require('solc')
function artifact (target: string, optimized: boolean, immutable: boolean) {
  const source = `pragma solidity >=0.8.0; contract Legacy { ${immutable ? 'uint public immutable seed; constructor(uint x) { seed=x; }' : ''} function probe(bytes memory data) external view returns(bool,bytes memory) { return address(${target}).staticcall(data); } }`
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Legacy.sol': { content: source } }, settings: { optimizer: { enabled: optimized, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } } })))
  expect((output.errors || []).filter((error: any) => error.severity === 'error')).toEqual([])
  return output.contracts['Legacy.sol'].Legacy
}

for (const [operation, bytecode] of [['PC', '60035801565b601e1e00'], ['CODESIZE', '60053803565b601e1e00']]) {
  test('QA250 #98 review legacy computed ' + operation + ' jump is blocked before VM execution', async ({ page }) => {
    await blockCompilerSources(page)
    await gotoHome(page)
    await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
    await page.locator('#selectExEnvOptions').selectOption('vm-tron')
    await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
    const sender = await page.locator('#txorigin').inputValue()
    const scenario = JSON.stringify({ accounts: { 'account{0}': sender }, linkReferences: {}, abis: { legacy: [{ type: 'constructor', inputs: [] }] }, transactions: [{ timestamp: 1, record: { type: 'constructor', from: 'account{0}', value: '0', parameters: [], abi: 'legacy', contractName: 'ComputedJump', bytecode } }] })
    await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'review98.json', mimeType: 'application/json', buffer: Buffer.from(scenario) })
    await page.locator('[data-id="treeViewLitreeViewItemreview98.json"]').click()
    await ensureSidePanel(page, 'udapp', '#runTabView')
    const card = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
    if (!await page.locator('button.runtransaction').isVisible()) await card.locator('i[class*="arrow"]').first().click()
    await page.locator('button.runtransaction').click()
    await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText('CLZ opcode requires OSAKA')
    await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="failed"]')).toHaveCount(1)
    await expect(page.locator('.instance')).toHaveCount(0)
    expect(await page.evaluate(() => Boolean((window as any).__tronideLastDeployment))).toBe(false)
    expect(await readSavedFile(page, 'review98.json')).toBe(scenario)
  })
}
for (const [feature, target, notice] of [
  ['p256', '0x0000000000000000000000000000000000000100', 'P-256 precompile (0x100) requires OSAKA'],
  ['history', '0x0000F90827F1C53a10cb7A02335B175320002935', 'Prague history contract requires PRAGUE'],
  ['ordinary', '0x0000000000000000000000000000000000000101', '']
]) {
  for (const optimized of [false, true]) {
    for (const immutable of [false, true]) {
      test(`QA250 #97 legacy creation-only ${feature} replay optimized=${optimized} immutable=${immutable} preserves protocol preflight`, async ({ page }) => {
        const compiled = artifact(target, optimized, immutable)
        await blockCompilerSources(page)
        await gotoHome(page)
        await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
        await page.locator('#selectExEnvOptions').selectOption('vm-tron')
        await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
        const sender = await page.locator('#txorigin').inputValue()
        const scenario = JSON.stringify({ accounts: { 'account{0}': sender }, linkReferences: {}, abis: { legacy: compiled.abi }, transactions: [{ timestamp: 1, record: { type: 'constructor', from: 'account{0}', value: '0', parameters: immutable ? ['7'] : [], abi: 'legacy', contractName: 'Legacy', bytecode: compiled.evm.bytecode.object } }] })
        await ensureFilePanel(page)
        await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'legacy97.json', mimeType: 'application/json', buffer: Buffer.from(scenario) })
        await page.locator('[data-id="treeViewLitreeViewItemlegacy97.json"]').click()
        await ensureSidePanel(page, 'udapp', '#runTabView')
        const card = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
        if (!await page.locator('button.runtransaction').isVisible()) await card.locator('i[class*="arrow"]').first().click()
        await page.locator('button.runtransaction').click()
        if (feature === 'ordinary') {
          await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(1)
          await expect(page.locator('.instance')).toHaveCount(1)
        } else {
          await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText(notice)
          await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="failed"]')).toHaveCount(1)
          await expect(page.locator('.instance')).toHaveCount(0)
          expect(await page.evaluate(() => Boolean((window as any).__tronideLastDeployment))).toBe(false)
        }
        expect(await readSavedFile(page, 'legacy97.json')).toBe(scenario)
      })
    }
  }
}
