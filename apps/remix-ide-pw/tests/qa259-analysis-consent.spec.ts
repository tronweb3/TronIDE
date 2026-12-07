import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile } from './helpers'
import { MOCK_FULLNODE } from './fixtures/qa100-pending-wallet'

const vault = 'pragma solidity >=0.8.0; contract QaVault { uint public value=259; function _safeTransfer(address token,address to,uint amount) internal { (bool ok,bytes memory ret)=token.call(abi.encodeWithSelector(bytes4(0xa9059cbb),to,amount)); require(ok,"transfer failed"); require(ret.length==0 || abi.decode(ret,(bool)),"bad return"); } ' + Array.from({ length: 30 }, (_, i) => `function payout${i}(address t,address to,uint a) external { _safeTransfer(t,to,a); }`).join(' ') + ' }'
const fib = 'pragma solidity >=0.8.0; contract FibPay { function fib(uint x) public pure returns(uint) {return x<2?x:fib(x-1)+fib(x-2);} function pay(address payable to) external payable {to.transfer(msg.value);} }'
async function compile (page: Page, content: string, name: string, optimized = false) {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
  await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: name + '.sol', mimeType: 'text/plain', buffer: Buffer.from(content) })
  await expect.poll(() => readSavedFile(page, name + '.sol')).toBe(content)
  await page.locator(`[data-id="treeViewLitreeViewItem${name}.sol"]`).click()
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  await page.locator('#optimize').setChecked(optimized, { force: true })
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText(name, { timeout: 45000 })
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption(name)
}
const dialog = (page: Page) => page.locator('[data-id="modalDialogContainer"]:visible').filter({ has: page.locator('[data-id="protocolAnalysisConfirmation"]') })
async function noSubmission (page: Page) {
  await expect(page.locator('.instance')).toHaveCount(0)
  expect(await page.evaluate(() => Boolean((window as any).__tronideLastDeployment))).toBe(false)
}

test('QA259 ordinary default vault requires cancellable one-attempt consent, then really deploys', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(120000)
  await compile(page, vault, 'QaVault')
  const deploy = page.getByRole('button', { name: 'Deploy', exact: true })
  await deploy.click(); await expect(dialog(page)).toBeVisible()
  await noSubmission(page)
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click()
  await noSubmission(page)
  await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText('cancelled')
  await deploy.click(); await expect(dialog(page)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Continue anyway', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1)
  await page.locator('.instance [data-id="universalDappUiTitleExpander"]').click()
  await page.locator('.instance').getByRole('button', { name: 'value', exact: true }).click()
  await expect(page.locator('.instance')).toContainText('259')
  await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).not.toContainText('not submitted')
  // Consent is scoped to the finished attempt, not a permanent override.
  await deploy.click(); await expect(dialog(page)).toBeVisible()
  await page.keyboard.press('Escape'); await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.instance')).toHaveCount(1)
})

test('QA259 optimized ordinary vault still deploys without an unnecessary warning prompt', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000); await compile(page, vault, 'QaVault', true)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1); await expect(dialog(page)).toHaveCount(0)
  await page.locator('.instance [data-id="universalDappUiTitleExpander"]').click()
  await page.locator('.instance').getByRole('button', { name: 'value', exact: true }).click()
  await expect(page.locator('.instance')).toContainText('259')
})

test('QA259 recursive ordinary transfer can proceed after explicit risk confirmation', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000); await compile(page, fib, 'FibPay', true)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(dialog(page)).toBeVisible(); await noSubmission(page)
  await dialog(page).getByRole('button', { name: 'Continue anyway', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1)
  await page.locator('.instance [data-id="universalDappUiTitleExpander"]').click()
  await page.locator('.instance input[data-id="uint256 x"]').fill('7')
  await page.locator('.instance').getByRole('button', { name: 'fib', exact: true }).click()
  await expect(page.locator('.instance')).toContainText('13')
})

for (const [locale, risk, cancel, mode] of [
  ['zh-CN', '消耗费用', '取消', 'keyboard'],
  ['zh-TW', '消耗費用', '取消', 'close']
]) {
  test(`QA259 ${locale} localized consent defaults to cancellation via ${mode}`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    // Change locale only after compilation so the common compile helper is not a translation test.
    await compile(page, vault, 'QaVault')
    await page.evaluate(language => { localStorage.setItem('tronide.locale', language); window.dispatchEvent(new StorageEvent('storage', { key: 'tronide.locale', newValue: language })) }, locale)
    // Reload applies the locale through the actual boot path; recompilation uses public controls.
    await page.reload(); await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('QaVault', { timeout: 45000 })
    await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption('QaVault')
    await page.locator('#runTabView button').filter({ hasText: locale === 'zh-CN' ? /^部署$/ : /^部署$/ }).click()
    const confirmation = dialog(page); await expect(confirmation).toBeVisible(); await expect(confirmation).toContainText(risk)
    await expect(confirmation.getByRole('button', { name: cancel, exact: true })).toBeFocused()
    await expect(confirmation.locator('[data-id="protocolAnalysisConfirmation"]')).toBeInViewport({ ratio: 1 })
    await expect(confirmation.locator('#modal-title-h6')).toBeInViewport({ ratio: 1 })
    await confirmation.locator('.modal-content').screenshot({ path: info.outputPath('localized-consent.png'), animations: 'disabled' })
    if (mode === 'keyboard') await page.keyboard.press('Enter')
    else await confirmation.locator('#modal-close').click()
    await expect(confirmation).toHaveCount(0); await noSubmission(page)
    await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText('取消')
  })
}

for (const mode of ['active', 'changed-endpoint']) {
  test(`QA259 injected ${mode} respects activation and stale confirmation`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(120000)
    await page.addInitScript({ content: MOCK_FULLNODE })
    await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
    await compile(page, vault, 'QaVault')
    await page.evaluate(active => {
      const w = window as any; w.__qa259Builds = 0
      w.tronWeb.trx.getChainParameters = async () => [{ key: 'getAllowTvmPrague', value: active ? 1 : 0 }, { key: 'getAllowTvmOsaka', value: active ? 1 : 0 }]
      w.tronWeb.transactionBuilder.createSmartContract = async () => { w.__qa259Builds++; throw new Error('QA259 synthetic build stop before signing') }
    }, mode === 'active')
    await page.locator('#selectExEnvOptions').selectOption('injected')
    await expect(page.locator('[data-id="protocolPragueStatus"]')).toHaveText(mode === 'active' ? 'Active' : 'Inactive')
    await expect(page.locator('[data-id="protocolOsakaStatus"]')).toHaveText(mode === 'active' ? 'Active' : 'Inactive')
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    if (mode === 'active') {
      await expect.poll(() => page.evaluate(() => (window as any).__qa259Builds)).toBe(1)
      await expect(dialog(page)).toHaveCount(0)
    } else {
      await expect(dialog(page)).toBeVisible()
      await page.evaluate(() => { (window as any).tronWeb.fullNode.host = 'https://api.shasta.trongrid.io' })
      await dialog(page).getByRole('button', { name: 'Continue anyway', exact: true }).click()
      await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText('context changed')
      expect(await page.evaluate(() => (window as any).__qa259Builds)).toBe(0)
    }
    const observed = await page.evaluate(() => ({ builds: (window as any).__qa259Builds, signs: (window as any).__fullNodeStatusFixture.signCalls, broadcasts: (window as any).__fullNodeStatusFixture.broadcasts }))
    expect(observed.signs).toBe(0); expect(observed.broadcasts).toBe(0)
    await info.attach('synthetic-node-no-real-wallet', { body: JSON.stringify(observed), contentType: 'application/json' })
  })
}

test('QA259 legacy vault Recorder cancels before execution and can retry with new explicit consent', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(120000)
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const solc = require('solc')
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Vault.sol': { content: vault } }, settings: { optimizer: { enabled: false }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } } })))
  expect((output.errors || []).filter((e: any) => e.severity === 'error')).toEqual([])
  const compiled = output.contracts['Vault.sol'].QaVault
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
  await gotoHome(page); await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
  const scenario = JSON.stringify({ accounts: { 'account{0}': await page.locator('#txorigin').inputValue() }, linkReferences: {}, abis: { vault: compiled.abi }, transactions: [{ timestamp: 1, record: { type: 'constructor', from: 'account{0}', value: '0', parameters: [], abi: 'vault', contractName: 'QaVault', bytecode: compiled.evm.bytecode.object } }] })
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'vault-replay.json', mimeType: 'application/json', buffer: Buffer.from(scenario) })
  await page.locator('[data-id="treeViewLitreeViewItemvault-replay.json"]').click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  const card = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
  if (!await page.locator('button.runtransaction').isVisible()) await card.locator('i[class*="arrow"]').first().click()
  await page.locator('button.runtransaction').click(); await expect(dialog(page)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="failed"]')).toHaveCount(1); await noSubmission(page)
  await page.locator('button.runtransaction').click(); await expect(dialog(page)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Continue anyway', exact: true }).click()
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(1)
  await expect(page.locator('.instance')).toHaveCount(1)
  await page.locator('.instance [data-id="universalDappUiTitleExpander"]').click()
  await page.locator('.instance').getByRole('button', { name: 'value', exact: true }).click()
  await expect(page.locator('.instance')).toContainText('259')
  expect(await readSavedFile(page, 'vault-replay.json')).toBe(scenario)
})

test('QA259 consent UI lazy-load failure sends nothing and a fresh attempt can retry', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  await compile(page, vault, 'QaVault')
  let fail = true
  await page.route('**/protocol-analysis-confirmation.*.js', route => fail ? route.abort() : route.continue())
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText('compatibility check failed')
  await noSubmission(page); await expect(dialog(page)).toHaveCount(0)
  fail = false
  await page.getByRole('button', { name: 'Deploy', exact: true }).click(); await expect(dialog(page)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Continue anyway', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1)
  await page.locator('.instance [data-id="universalDappUiTitleExpander"]').click()
  await page.locator('.instance').getByRole('button', { name: 'value', exact: true }).click()
  await expect(page.locator('.instance')).toContainText('259')
})
