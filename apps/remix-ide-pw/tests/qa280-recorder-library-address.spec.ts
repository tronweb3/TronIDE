import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, readSavedFile } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const solc = require('solc')
const source = 'pragma solidity ^0.8.0; library L { function one() public pure returns(uint) { return 1; } } library Unused { function one() public pure returns(uint) { return 2; } } contract Main { uint public v; constructor() { v=L.one(); } }'
const compiled = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Main.sol': { content: source } }, settings: { evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } } })))
const txs = (page: Page) => page.locator('[data-id="terminalJournal"] span[id^="tx0x"]')
function plan (address?: string) {
  return {
    abis: Object.fromEntries(['L', 'Unused', 'Main'].map(n => [n, compiled.contracts['Main.sol'][n].abi])),
    linkReferences: address ? { 'Main.sol:L': address } : {},
    transactions: (address ? ['Unused', 'Main'] : ['L']).map((name, i) => {
      const c = compiled.contracts['Main.sol'][name]
      return { timestamp: i + 1, record: { type: 'constructor', from: 'account{0}', value: '0', parameters: [], abi: name, contractName: name, bytecode: c.evm.bytecode.object, linkReferences: c.evm.bytecode.linkReferences, creationSourceMap: c.evm.bytecode.sourceMap, deployedBytecode: c.evm.deployedBytecode } }
    })
  }
}
async function upload (page: Page, filename: string, value: any) {
  const body = JSON.stringify(value)
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: filename, mimeType: 'application/json', buffer: Buffer.from(body) })
  await page.locator(`[data-id="treeViewLitreeViewItem${filename}"]`).click()
  await expect.poll(() => readSavedFile(page, filename)).toBe(body)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  if (!await page.locator('button.runtransaction').isVisible()) await page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' }).locator('i[class*="arrow"]').first().click()
  return body
}
async function setup (page: Page) {
  expect((compiled.errors || []).filter((e: any) => e.severity === 'error')).toEqual([])
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
  await gotoHome(page); await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
  await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
  const account = await page.locator('#txorigin').inputValue()
  const library = { ...plan(), accounts: { 'account{0}': account } }
  await upload(page, 'existing-library.json', library)
  await page.locator('button.runtransaction').click()
  await expect(txs(page)).toHaveCount(1)
  await expect(page.locator('[data-id="recorderDeployFlowSummary"]')).toContainText('Replay completed: 1/1')
  const base58 = (await page.locator('[data-id="recorderAddressBookAddress"]').textContent())!.trim()
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let n = 0n
  for (const char of base58) { expect(alphabet.indexOf(char)).toBeGreaterThanOrEqual(0); n = n * 58n + BigInt(alphabet.indexOf(char)) }
  const raw = n.toString(16).padStart(50, '0')
  expect(raw).toHaveLength(50); expect(raw.slice(0, 2)).toBe('41')
  const hex = raw.slice(2, 42)
  return { base58, hex, make: (address: string) => ({ ...plan(address), accounts: { 'account{0}': account } }) }
}
for (const form of ['0x', '41', 'Base58', 'created']) {
  const expectedValue = form === 'created' ? 2 : 1
  test(`QA280 public ${form} replay sends exactly two transactions and reads v${expectedValue} @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    const f = await setup(page)
    const address = form === 'Base58' ? f.base58 : form === 'created' ? 'created{1}' : form + f.hex
    const bytes = await upload(page, 'fixed-replay.json', f.make(address))
    await page.locator('button.runtransaction').click()
    await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(2)
    await expect(txs(page)).toHaveCount(3)
    const main = page.locator('.instance').filter({ hasText: /Main/i })
    await expect(main).toHaveCount(1)
    await main.locator('[data-id="universalDappUiTitleExpander"]').click()
    await main.getByRole('button', { name: 'v', exact: true }).click()
    await expect(main.locator('[data-contract-call-result="read"] [data-id="treeViewDiv0"]')).toContainText(new RegExp('uint256:\\s*' + expectedValue + '(?:\\s|$)'))
    expect(await readSavedFile(page, 'fixed-replay.json')).toBe(bytes)
    await info.attach('replay-proof', { body: JSON.stringify({ form, terminal: await page.locator('[data-id="terminalJournal"]').textContent() }), contentType: 'application/json' })
  })
}
for (const [locale, text] of [['en', 'Invalid address for library'], ['zh-CN', '程序库'], ['zh-TW', '程式庫']]) {
  test(`QA280 public ${locale} invalid later library blocks before first transaction @gate`, async ({ page }) => {
    test.setTimeout(120000)
    const f = await setup(page)
    const bytes = await upload(page, 'bad-library.json', f.make('invalid-library-address'))
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await page.locator('button.runtransaction').click()
    const modal = page.locator('[data-id="modalDialogContainer"]:visible')
    await expect(modal).toContainText(text)
    await expect(modal).toContainText(locale === 'en' ? 'No transaction was sent.' : locale === 'zh-CN' ? '未发送任何交易' : '未傳送任何交易')
    await expect(txs(page)).toHaveCount(1)
    expect(await readSavedFile(page, 'bad-library.json')).toBe(bytes)
  })
}
test('QA280 AI invalid later library is NOT_READY and the same tool loop can approve a corrected replay @gate', async ({ page }, info) => {
  test.setTimeout(180000)
  const f = await setup(page)
  await upload(page, 'bad-library.json', f.make('invalid-library-address'))
  await upload(page, 'good-library.json', f.make(f.base58))
  const requests = await configureConsentAI(page, [{ name: 'replay_recording', input: { path: 'bad-library.json' } }, { name: 'replay_recording', input: { path: 'good-library.json' } }], true, true)
  const approval = (name: string) => page.locator('.ant-modal-confirm:visible').filter({ hasText: 'AI wants to REPLAY ' + name })
  await expect(approval('bad-library.json')).toBeVisible(); await approval('bad-library.json').getByRole('button', { name: 'Replay', exact: true }).click()
  await expect(approval('good-library.json')).toBeVisible()
  await expect(txs(page)).toHaveCount(1)
  const results = requests.flatMap(r => r.messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content)))
  const rejected = results.find(r => r.summary?.includes('Replay failed:'))
  expect(rejected?.code).toBe('NOT_READY'); expect(rejected?.uncertainty).toBeFalsy()
  expect(rejected?.summary).toContain('No transaction was sent.')
  expect(rejected?.summary).not.toContain('[object Object]')
  await approval('good-library.json').getByRole('button', { name: 'Replay', exact: true }).click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  await expect(txs(page)).toHaveCount(3)
  await info.attach('preflight-tool-result', { body: JSON.stringify(rejected), contentType: 'application/json' })
})
