import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile } from './helpers'
// Actual built-in compiler and VM; no provider or scanner substitution.
const source = 'pragma solidity >=0.8.0; contract RecP256 { function fib(uint x) public pure returns(uint) { return x < 2 ? x : fib(x - 1) + fib(x - 2); } function verify(bytes32 h) external view returns(bool ok) { (ok,) = address(0x100).staticcall(abi.encodePacked(h)); } }'
for (const optimized of [false, true]) {
  test('QA259 recursive P256 optimized=' + optimized + ' is blocked before VM execution', { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
    await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'RecP256.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await expect.poll(() => readSavedFile(page, 'RecP256.sol')).toBe(source)
    await page.locator('[data-id="treeViewLitreeViewItemRecP256.sol"]').click()
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
    await page.locator('#optimize').setChecked(optimized, { force: true })
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('RecP256', { timeout: 45000 })
    await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption('RecP256')
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    try {
      await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText('P-256 precompile (0x100) requires OSAKA')
      await expect(page.locator('.instance')).toHaveCount(0)
      expect(await page.evaluate(() => Boolean((window as any).__tronideLastDeployment))).toBe(false)
    } finally {
      await info.attach('deployment-observation', { body: JSON.stringify({ optimized, instances: await page.locator('.instance').count(), message: await page.locator('[data-id="protocolCapabilitiesMessage"]').textContent() }), contentType: 'application/json' })
    }
  })
}

for (const [mode, optimized] of [['pure', false], ['pure', true], ['limited', true]] as const) {
  test(`QA259 recursive ${mode} optimized=${optimized} distinguishes usable code from incomplete analysis`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
    await gotoHome(page); await ensureFilePanel(page)
    const content = mode === 'pure' ? source.slice(0, source.indexOf(' function verify')) + ' }' : source.replace('address(0x100)', 'address(0x101)')
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Recursive.sol', mimeType: 'text/plain', buffer: Buffer.from(content) })
    await expect.poll(() => readSavedFile(page, 'Recursive.sol')).toBe(content)
    await page.locator('[data-id="treeViewLitreeViewItemRecursive.sol"]').click()
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
    await page.locator('#optimize').setChecked(optimized, { force: true })
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('RecP256', { timeout: 45000 })
    await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption('RecP256')
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    if (mode === 'pure') {
      await expect(page.locator('.instance')).toHaveCount(1)
      await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toHaveText('')
      const instance = page.locator('.instance')
      await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
      await instance.locator('input[data-id="uint256 x"]').fill('7')
      await instance.getByRole('button', { name: 'fib', exact: true }).click()
      await expect(instance).toContainText('13')
    } else {
      const confirmation = page.locator('[data-id="modalDialogContainer"]:visible').filter({ has: page.locator('[data-id="protocolAnalysisConfirmation"]') })
      await expect(confirmation).toBeVisible()
      await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText('Nothing was sent')
      await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).not.toContainText('P-256 precompile')
      await expect(page.locator('.instance')).toHaveCount(0)
      expect(await page.evaluate(() => Boolean((window as any).__tronideLastDeployment))).toBe(false)
    }
    await info.attach('actual-recursive-outcome', { body: JSON.stringify({ mode, optimized, instances: await page.locator('.instance').count(), message: await page.locator('[data-id="protocolCapabilitiesMessage"]').textContent() }), contentType: 'application/json' })
  })
}

for (const optimized of [false, true]) {
  test(`QA259 recursive P256 legacy Recorder optimized=${optimized} cannot bypass preflight`, { tag: '@gate' }, async ({ page }) => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
    const solc = require('solc')
    const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Recursive.sol': { content: source } }, settings: { optimizer: { enabled: optimized, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } } })))
    expect((output.errors || []).filter((e: any) => e.severity === 'error')).toEqual([])
    const compiled = output.contracts['Recursive.sol'].RecP256
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
    await gotoHome(page); await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
    await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
    const scenario = JSON.stringify({ accounts: { 'account{0}': await page.locator('#txorigin').inputValue() }, linkReferences: {}, abis: { recursive: compiled.abi }, transactions: [{ timestamp: 1, record: { type: 'constructor', from: 'account{0}', value: '0', parameters: [], abi: 'recursive', contractName: 'RecP256', bytecode: compiled.evm.bytecode.object } }] })
    await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'recursive.json', mimeType: 'application/json', buffer: Buffer.from(scenario) })
    await page.locator('[data-id="treeViewLitreeViewItemrecursive.json"]').click()
    await ensureSidePanel(page, 'udapp', '#runTabView')
    const card = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
    if (!await page.locator('button.runtransaction').isVisible()) await card.locator('i[class*="arrow"]').first().click()
    await page.locator('button.runtransaction').click()
    await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText('Deployment blocked:')
    await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="failed"]')).toHaveCount(1)
    await expect(page.locator('.instance')).toHaveCount(0)
    expect(await page.evaluate(() => Boolean((window as any).__tronideLastDeployment))).toBe(false)
    expect(await readSavedFile(page, 'recursive.json')).toBe(scenario)
  })
}
