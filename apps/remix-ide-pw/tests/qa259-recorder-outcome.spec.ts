import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, readSavedFile } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'

const source = 'pragma solidity ^0.8.0; library QaLibOne { function a() public pure returns(uint) { return 1; } } contract QaLibRec { uint public v; constructor() { v=QaLibOne.a(); } function fib(uint x) public pure returns(uint) { return x<2?x:fib(x-1)+fib(x-2); } function pay(address payable to) external payable { to.transfer(msg.value); } }'
// A real legacy scenario, compiled by the installed compiler, then executed by
// the product Recorder/VM. No mocked receipts, instances or transaction logs.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const solc = require('solc')
const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'QaLibRec.sol': { content: source } }, settings: { optimizer: { enabled: false }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } } })))
const confirmation = (page: Page) => page.locator('[data-id="modalDialogContainer"]:visible').filter({ has: page.locator('[data-id="protocolAnalysisConfirmation"]') })
async function setup (page: Page) {
  expect((output.errors || []).filter((e: any) => e.severity === 'error')).toEqual([])
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page); await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
  await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
  const scenario = JSON.stringify({
    accounts: { 'account{0}': await page.locator('#txorigin').inputValue() },
    linkReferences: { 'QaLibRec.sol:QaLibOne': 'created{1}' },
    abis: Object.fromEntries(['QaLibOne', 'QaLibRec'].map(name => [name, output.contracts['QaLibRec.sol'][name].abi])),
    transactions: ['QaLibOne', 'QaLibRec'].map((name, i) => {
      const compiled = output.contracts['QaLibRec.sol'][name]
      return { timestamp: i + 1, record: { type: 'constructor', from: 'account{0}', value: '0', parameters: [], abi: name, contractName: name, bytecode: compiled.evm.bytecode.object, linkReferences: compiled.evm.bytecode.linkReferences, creationSourceMap: compiled.evm.bytecode.sourceMap, deployedBytecode: compiled.evm.deployedBytecode } }
    })
  })
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'library-replay.json', mimeType: 'application/json', buffer: Buffer.from(scenario) })
  await page.locator('[data-id="treeViewLitreeViewItemlibrary-replay.json"]').click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  const card = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
  if (!await page.locator('button.runtransaction').isVisible()) await card.locator('i[class*="arrow"]').first().click()
  return scenario
}

for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA259 Recorder ${locale} cancellation preserves the earlier library transaction @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    const scenario = await setup(page)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await page.locator('button.runtransaction').click()
    await expect(confirmation(page)).toBeVisible()
    await expect(page.locator('.instance')).toHaveCount(1)
    await expect(page.locator('[data-id="terminalJournal"] span[id^="tx0x"]')).toHaveCount(1)
    await confirmation(page).getByRole('button', { name: locale === 'en' ? 'Cancel' : '取消', exact: true }).click()
    await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="failed"]')).toHaveCount(1)
    const message = page.locator('[data-id="protocolCapabilitiesMessage"]')
    const summary = page.locator('[data-id="recorderDeployFlowSummary"]')
    const warning = locale === 'en' ? 'Earlier replay steps' : locale === 'zh-CN' ? '此前的重放步骤' : '先前的重放步驟'
    await expect(message).toContainText(warning)
    await expect(summary).toContainText(warning)
    await expect(message).not.toContainText('Nothing was sent')
    await expect(summary).not.toContainText('Nothing was sent')
    await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(1)
    await expect(page.locator('[data-id="terminalJournal"] span[id^="tx0x"]')).toHaveCount(1)
    expect(await readSavedFile(page, 'library-replay.json')).toBe(scenario)
    await info.attach('partial-replay', { body: JSON.stringify({ message: await message.textContent(), summary: await summary.textContent(), terminal: await page.locator('[data-id="terminalJournal"]').textContent() }), contentType: 'application/json' })
  })
}

test('QA259 Recorder approved library scenario still reads back the linked result @gate', async ({ page }) => {
  test.setTimeout(120000)
  const scenario = await setup(page)
  await page.locator('button.runtransaction').click()
  await expect(confirmation(page)).toBeVisible()
  await confirmation(page).getByRole('button', { name: 'Continue anyway', exact: true }).click()
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(2)
  await expect(page.locator('[data-id="terminalJournal"] span[id^="tx0x"]')).toHaveCount(2)
  const main = page.locator('.instance').filter({ hasText: /QaLibRec/i })
  await expect(main).toHaveCount(1)
  await main.locator('[data-id="universalDappUiTitleExpander"]').click()
  await main.getByRole('button', { name: 'v', exact: true }).click()
  await expect(main.locator('[data-contract-call-result="read"] [data-id="treeViewDiv0"]')).toContainText(/uint256:\s*1(?:\s|$)/)
  expect(await readSavedFile(page, 'library-replay.json')).toBe(scenario)
})

test('QA259 AI replay cancellation reports the confirmed earlier transaction without resending @gate', async ({ page }, info) => {
  test.setTimeout(120000)
  await setup(page)
  const requests = await configureConsentAI(page, [{ name: 'replay_recording', input: { path: 'library-replay.json' } }], true, true)
  const approval = page.locator('.ant-modal-confirm:visible').filter({ hasText: 'AI wants to REPLAY library-replay.json' })
  await expect(approval).toBeVisible(); await approval.getByRole('button', { name: 'Replay', exact: true }).click()
  await expect(confirmation(page)).toBeVisible()
  await expect(page.locator('[data-id="terminalJournal"] span[id^="tx0x"]')).toHaveCount(1)
  await confirmation(page).getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  const results = requests.flatMap(r => r.messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content)))
  const result = results.find(r => r.summary?.includes('Replay failed:'))
  expect(result).toBeTruthy()
  expect(result.code).toBe('EXECUTION_REVERTED')
  expect(result.summary).toContain('confirmed')
  expect(result.summary).toMatch(/[a-f0-9]{64}/i)
  expect(result.summary).not.toContain('Nothing was sent')
  expect(result.uncertainty).toBeFalsy()
  await expect(page.locator('[data-id="terminalJournal"] span[id^="tx0x"]')).toHaveCount(1)
  await info.attach('actual-ai-replay-result', { body: JSON.stringify(result), contentType: 'application/json' })
})
