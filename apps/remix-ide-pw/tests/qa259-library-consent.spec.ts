import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile } from './helpers'

const source = 'pragma solidity ^0.8.0; library QaLibOne { function a() public pure returns(uint) { return 1; } } contract QaLibRec { uint public v; constructor() { v=QaLibOne.a(); } function fib(uint x) public pure returns(uint) { return x<2?x:fib(x-1)+fib(x-2); } function pay(address payable to) external payable { to.transfer(msg.value); } }'
async function prepare (page, content = source, contract = 'QaLibRec') {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'QaLibRec.sol', mimeType: 'text/plain', buffer: Buffer.from(content) })
  await expect.poll(() => readSavedFile(page, 'QaLibRec.sol')).toBe(content)
  await page.locator('[data-id="treeViewLitreeViewItemQaLibRec.sol"]').click()
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  if (await page.locator('#optimize').isChecked()) await page.locator('label[for="optimize"]').click()
  await expect(page.locator('#optimize')).not.toBeChecked()
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText(contract, { timeout: 45000 })
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption(contract)
}

test('QA259 library operation Cancel precedes every VM transaction @gate', async ({ page }, info) => {
  test.setTimeout(120000)
  await prepare(page)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  const dialog = page.locator('[data-id="modalDialogContainer"]:visible').filter({ has: page.locator('[data-id="protocolAnalysisConfirmation"]') })
  await expect(dialog).toBeVisible()
  const before = { transactions: await page.locator('[data-shared="txLoggerDebugButton"]').count(), terminal: await page.locator('[data-id="terminalJournal"]').textContent(), dialog: await dialog.textContent() }
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toBeHidden()
  await info.attach('operation-before-and-after-cancel', { body: JSON.stringify({ before, transactionsAfter: await page.locator('[data-shared="txLoggerDebugButton"]').count(), message: await page.locator('[data-id="protocolCapabilitiesMessage"]').textContent() }), contentType: 'application/json' })
  expect(before.transactions).toBe(0)
  await expect(page.locator('[data-shared="txLoggerDebugButton"]')).toHaveCount(0)
  await expect(page.locator('.instance')).toHaveCount(0)
  await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText('Nothing was sent')
})

for (const retry of [false, true]) {
  test(`QA259 approved library operation retry=${retry} has one consent per attempt and real library/main receipts @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    await prepare(page)
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    const dialog = page.locator('[data-id="modalDialogContainer"]:visible').filter({ has: page.locator('[data-id="protocolAnalysisConfirmation"]') })
    await expect(dialog).toBeVisible()
    if (retry) {
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).toBeHidden()
      await expect(page.locator('[data-shared="txLoggerDebugButton"]')).toHaveCount(0)
      await page.getByRole('button', { name: 'Deploy', exact: true }).click()
      await expect(dialog).toBeVisible()
    }
    const before = await page.locator('[data-shared="txLoggerDebugButton"]').count()
    await dialog.getByRole('button', { name: 'Continue anyway', exact: true }).click()
    await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
    await expect(dialog).toBeHidden()
    await expect(page.locator('[data-shared="txLoggerDebugButton"]')).toHaveCount(2)
    const instance = page.locator('.instance')
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'v', exact: true }).click()
    const result = instance.locator('[data-contract-call-result="read"] [data-id="treeViewDiv0"]')
    await expect(result).toHaveCount(1)
    await expect(result).toContainText(/uint256:\s*1(?:\s|$)/)
    await info.attach('approved-operation', { body: JSON.stringify({ transactionsBeforeConsent: before, terminal: await page.locator('[data-id="terminalJournal"]').textContent(), instance: await instance.textContent() }), contentType: 'application/json' })
    expect(before).toBe(0)
  })
}

test('QA259 ordinary linked library remains usable without an uncertainty override @gate', async ({ page }) => {
  test.setTimeout(120000)
  await prepare(page, 'pragma solidity ^0.8.0; library QaLibOne {function a() public pure returns(uint){return 1;}} contract PlainLib {uint public v; constructor(){v=QaLibOne.a();}}', 'PlainLib')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
  await expect(page.locator('[data-id="protocolAnalysisConfirmation"]')).toHaveCount(0)
  await expect(page.locator('[data-shared="txLoggerDebugButton"]')).toHaveCount(2)
})
for (const chunk of ['library-deployment-operation', 'deployment-compatibility']) {
  test(`QA259 ${chunk} load failure sends nothing and a later retry can open consent @gate`, async ({ page }) => {
    test.setTimeout(120000)
    let block = true; let intercepted = 0
    await page.route(new RegExp('/' + chunk + '\\.[a-f0-9]+\\.js'), route => { intercepted++; return block ? route.abort() : route.continue() })
    await prepare(page)
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect(page.locator('[data-id="terminalJournal"]')).toContainText(chunk)
    expect(intercepted).toBeGreaterThan(0)
    await expect(page.locator('[data-shared="txLoggerDebugButton"]')).toHaveCount(0)
    await expect(page.locator('.instance')).toHaveCount(0)
    block = false
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    const dialog = page.locator('[data-id="modalDialogContainer"]:visible').filter({ has: page.locator('[data-id="protocolAnalysisConfirmation"]') })
    await expect(dialog).toBeVisible()
    await expect(page.locator('[data-shared="txLoggerDebugButton"]')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  })
}
