import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, readSavedFile } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const solc = require('solc')
test.use({ video: 'off' })
const source = 'pragma solidity ^0.8.0; contract Qa259Balance { uint public v; constructor() payable { v=259; } }'
const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Qa259Balance.sol': { content: source } }, settings: { evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } } })))
async function setup (page: Page) {
  expect((output.errors || []).filter((e: any) => e.severity === 'error')).toEqual([])
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page); await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
  await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
  const account = await page.locator('#txorigin').inputValue(); const compiled = output.contracts['Qa259Balance.sol'].Qa259Balance
  const scenario = (value: string) => JSON.stringify({ accounts: { 'account{0}': account }, abis: { C: compiled.abi }, transactions: [{ timestamp: 1, record: { type: 'constructor', from: 'account{0}', value, parameters: [], abi: 'C', contractName: 'Qa259Balance', bytecode: compiled.evm.bytecode.object, linkReferences: compiled.evm.bytecode.linkReferences, creationSourceMap: compiled.evm.bytecode.sourceMap, deployedBytecode: compiled.evm.deployedBytecode } }] })
  const bad = scenario('10000000000000000000000000000000000000000'); const good = scenario('0')
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles([{ name: 'balance-fails.json', mimeType: 'application/json', buffer: Buffer.from(bad) }, { name: 'balance-works.json', mimeType: 'application/json', buffer: Buffer.from(good) }])
  await page.locator('[data-id="treeViewLitreeViewItembalance-fails.json"]').click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  const card = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
  if (!await page.locator('button.runtransaction').isVisible()) await card.locator('i[class*="arrow"]').first().click()
  return { bad, good }
}
async function assertGood (page: Page, attached = false) {
  await expect(page.locator('[data-id="terminalJournal"] span[id^="tx0x"]')).toHaveCount(1)
  const instance = attached ? page.locator('.instance') : page.locator('.instance').filter({ hasText: /Qa259Balance/i }); await expect(instance).toHaveCount(1)
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click(); await instance.getByRole('button', { name: 'v', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"] [data-id="treeViewDiv0"]')).toContainText(/uint256:\s*259(?:\s|$)/)
}
test('QA259 real VM first-step insufficient balance is not an unknown transaction', { tag: '@gate' }, async ({ page }, info) => {
  const { bad } = await setup(page); await page.locator('button.runtransaction').click()
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="failed"]')).toHaveCount(1)
  const summary = page.locator('[data-id="recorderDeployFlowSummary"]')
  await info.attach('actual-failure', { body: JSON.stringify({ summary: await summary.textContent(), terminal: await page.locator('[data-id="terminalJournal"]').textContent() }), contentType: 'application/json' })
  await expect(page.locator('[data-id="terminalJournal"] span[id^="tx0x"]')).toHaveCount(0)
  await expect(summary).not.toContainText('Earlier replay steps may already have sent')
  expect(await readSavedFile(page, 'balance-fails.json')).toBe(bad)
  await ensureFilePanel(page); await page.locator('[data-id="treeViewLitreeViewItembalance-works.json"]').click(); await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('button.runtransaction').click(); await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(1); await assertGood(page)
})
test('QA259 actual AI same task can request a newly approved funded replay after balance refusal', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(120000)
  await setup(page)
  const requests = await configureConsentAI(page, [{ name: 'replay_recording', input: { path: 'balance-fails.json' } }, { name: 'replay_recording', input: { path: 'balance-works.json' } }], true, true)
  const approval = (file: string) => page.locator('.ant-modal-confirm:visible').filter({ hasText: 'AI wants to REPLAY ' + file })
  await expect(approval('balance-fails.json')).toBeVisible(); await approval('balance-fails.json').getByRole('button', { name: 'Replay', exact: true }).click()
  const results = () => requests.flatMap(r => r.messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content)))
  await expect.poll(() => results().some(r => r.summary?.includes('Replay failed:'))).toBe(true)
  const failure = results().find(r => r.summary?.includes('Replay failed:'))
  await info.attach('actual-tool-failure', { body: JSON.stringify(failure), contentType: 'application/json' })
  expect(failure.code).toBe('NOT_READY'); expect(failure.uncertainty).toBeFalsy()
  await expect(approval('balance-works.json')).toBeVisible(); await expect(page.locator('[data-id="terminalJournal"] span[id^="tx0x"]')).toHaveCount(0)
  await approval('balance-works.json').getByRole('button', { name: 'Replay', exact: true }).click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  const replayed = results().find(r => r.summary?.startsWith('Replayed 1 transaction(s)'))
  const address = replayed?.summary.match(/Last deployed: Qa259Balance at (0x[0-9a-fA-F]{40}|T[1-9A-HJ-NP-Za-km-z]{33})/)?.[1]
  expect(address).toBeTruthy()
  // AI replay records the address but does not create a manual instance card.
  // Attach the returned address through the public ABI flow, then read real VM state.
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Qa259Balance.abi', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(output.contracts['Qa259Balance.sol'].Qa259Balance.abi)) })
  await page.locator('[data-id="treeViewLitreeViewItemQa259Balance.abi"]').click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('input.ataddressinput').fill(address)
  await page.locator('#runAndDeployAtAdressButton').click()
  await page.locator('#modal-footer-ok').click()
  await assertGood(page, true)
})
