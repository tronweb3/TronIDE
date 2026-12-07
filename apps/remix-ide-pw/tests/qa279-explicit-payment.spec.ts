import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
test.setTimeout(120000)
test.use({ video: 'off' })
async function setup (page: Page, library = false) {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page); await ensureFilePanel(page)
  const code = `pragma solidity ^0.8.0; ${library ? 'library QaLibOne {function a() public pure returns(uint){return 5;}}' : ''} contract PaymentProbe {uint public v; uint public paid; constructor() payable {v=${library ? 'QaLibOne.a()' : '5'};paid=msg.value;} function f() public payable {v++;paid=msg.value;}}`
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'PaymentProbe.sol', mimeType: 'text/plain', buffer: Buffer.from(code) })
  await page.locator('[data-id="treeViewLitreeViewItemPaymentProbe.sol"]').click()
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
  await page.locator('[data-id="compilerContainerCompileBtn"]').click(); await expect(page.locator('[data-id="compiledContracts"]')).toContainText('PaymentProbe', { timeout: 45000 })
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions'); await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('PaymentProbe')
}
async function panel (page: Page) {
  await page.locator('#unit').selectOption('sun'); await page.locator('#value').fill('3')
  if (!await page.locator('#tokenId').isVisible()) await page.locator('#extendbtn').click()
  await page.locator('#tokenId').fill('1000001'); await page.locator('#tokenValue').fill('20'); await page.locator('#gasLimit').click()
}
async function paid (page: Page, expected: string) {
  const instance = page.locator('.instance').last()
  if (!await instance.getByRole('button', { name: 'paid', exact: true }).isVisible()) await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.getByRole('button', { name: 'paid', exact: true }).click()
  await expect(instance.locator('div[class*="contractActionsContainer"]').filter({ has: page.getByRole('button', { name: 'paid', exact: true }) }).locator('[data-contract-call-result="read"]')).toContainText(new RegExp('uint256:\\s*' + expected + '(?:\\s|$)'))
}
const txRows = (page: Page) => page.locator('[data-id="terminalJournal"] span[id^="tx0x"]')

for (const [operation, tokens, badPanel] of [...['deploy', 'write'].flatMap(op => [['omitted', 'missing'], ['zero', 'overbalance'], ['positive', 'missing']].map(([tokens, panel]) => [op, tokens, panel])), ['deploy', 'omitted', 'valid']]) {
  test(`QA279 public ${operation} ${tokens} badPanel=${badPanel} uses approved payment @gate`, async ({ page }, info) => {
    await setup(page)
    let address
    if (operation === 'write') {
      await page.getByRole('button', { name: 'Deploy', exact: true }).click()
      await expect(page.locator('.instance')).toHaveCount(1)
      address = (await page.locator('.instance').getAttribute('id'))!.replace(/^instance/, '')
    }
    await panel(page)
    if (badPanel === 'missing') await page.locator('#tokenId').fill('1000002')
    if (badPanel === 'overbalance') await page.locator('#tokenValue').fill('99999999')
    await page.locator('#gasLimit').click()
    const before = await txRows(page).count()
    const value = tokens === 'positive' ? '7' : '0'
    const payment = tokens === 'positive' ? { token_id: '1000001', token_value: '4' } : tokens === 'zero' ? { token_id: '0', token_value: '0' } : {}
    const tool = operation === 'deploy'
      ? { name: 'deploy_contract', input: { contract_name: 'PaymentProbe', source_file: 'PaymentProbe.sol', args: [], value, ...payment } }
      : { name: 'write_contract', input: { address, contract_name: 'PaymentProbe', method: 'f', args: [], value, ...payment } }
    const requests = await configureConsentAI(page, [tool], true, true)
    const approval = page.locator('.ant-modal-confirm:visible')
    await expect(approval).toBeVisible()
    await expect(approval).toContainText('Value: ' + value + ' SUN')
    if (tokens === 'positive') await expect(approval).toContainText('TRC10 token 1000001: amount 4')
    const approvalText = await approval.innerText()
    await approval.locator('.ant-btn-primary').click()
    await expect.poll(async () => await txRows(page).count() > before).toBe(true)
    if (await txRows(page).count() !== before + 1) {
      await info.attach('actual-zero-send-failure', { body: JSON.stringify({ before, after: await txRows(page).count(), chat: await page.locator('.chat-content-wrapper').innerText(), requests }), contentType: 'application/json' })
      await expect(txRows(page)).toHaveCount(before + 1)
    }
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    const results = requests.flatMap(r => r.messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content)))
    const result = results.at(-1)
    await info.attach('actual-payment-effect', { body: JSON.stringify({ operation, tokens, badPanel, result, before, after: await txRows(page).count(), approvalText, terminal: await page.locator('[data-id="terminalJournal"]').innerText() }), contentType: 'application/json' })
    expect(result?.ok).toBe(true)
    await expect(txRows(page)).toHaveCount(before + 1)
    const row = await txRows(page).last().innerText()
    expect(row).toMatch(tokens === 'positive' ? /tokenId:\s*1000001\s+tokenValue:\s*4\b/ : /tokenId:\s*0\s+tokenValue:\s*0\b/)
    await ensureSidePanel(page, 'udapp', '#runTabView')
    // Sending proof was already checked with the bad panel. Restore ordinary
    // read settings only for an independent on-chain state observation.
    if (!await page.locator('#tokenId').isVisible()) await page.locator('#extendbtn').click()
    await page.locator('#tokenId').fill('0'); await page.locator('#tokenValue').fill('0'); await page.locator('#gasLimit').click()
    await paid(page, value)
    const instance = page.locator('.instance').last()
    await instance.getByRole('button', { name: 'v', exact: true }).click()
    await expect(instance.locator('div[class*="contractActionsContainer"]').filter({ has: page.getByRole('button', { name: 'v', exact: true }) }).locator('[data-contract-call-result="read"]')).toContainText(new RegExp('uint256:\\s*' + (operation === 'write' ? '6' : '5') + '(?:\\s|$)'))
  })
}

for (const operation of ['deploy', 'write']) {
  test(`QA279 public ${operation} fee rejection is NOT_READY and same task recovers without resending @gate`, async ({ page }, info) => {
    test.setTimeout(180000)
    await setup(page)
    let address
    if (operation === 'write') {
      await page.getByRole('button', { name: 'Deploy', exact: true }).click()
      await expect(page.locator('.instance')).toHaveCount(1)
      address = (await page.locator('.instance').getAttribute('id'))!.replace(/^instance/, '')
    }
    await panel(page)
    // VM hides fee controls; inject a deterministic invalid DOM draft to
    // exercise the real public preflight boundary, not a normal VM user action.
    await page.locator('#userFeePer').evaluate((input: HTMLInputElement) => { input.value = '-1'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })) })
    const before = await txRows(page).count()
    const tool = operation === 'deploy'
      ? { name: 'deploy_contract', input: { contract_name: 'PaymentProbe', source_file: 'PaymentProbe.sol', args: [], value: '0' } }
      : { name: 'write_contract', input: { address, contract_name: 'PaymentProbe', method: 'f', args: [], value: '0' } }
    const requests = await configureConsentAI(page, [tool, tool], true, true, false)
    let release: () => void = () => {}; let announce: (value: any) => void = () => {}
    const hold = new Promise<void>(resolve => { release = resolve })
    const observed = new Promise<any>(resolve => { announce = resolve })
    let held = false
    await page.route('https://qa-consent.invalid/v1/**', async route => {
      const body = route.request().method() === 'OPTIONS' ? {} : route.request().postDataJSON()
      const results = (body.messages || []).filter((m: any) => m.role === 'tool')
      if (!held && results.length) { held = true; announce(JSON.parse(results.at(-1).content)); await hold }
      return route.fallback()
    })
    await page.locator('.textarea-wrapper textarea').fill('Run both synthetic QA steps and report completion.')
    await page.locator('[data-id="aiSendButton"]').click()
    const approval = page.locator('.ant-modal-confirm:visible')
    await expect(approval).toBeVisible(); await approval.locator('.ant-btn-primary').click()
    const rejected = await observed
    try {
      expect(rejected.code).toBe('NOT_READY'); expect(rejected.uncertainty).toBeFalsy()
      expect(rejected.summary).toContain('nothing was sent'); expect(rejected.summary).toContain('User fee percentage')
      await expect(txRows(page)).toHaveCount(before)
      // The first Ant Design confirmation is still in its closing animation.
      // Keep the synthetic gateway held until it is gone; never pick .last()
      // to hide genuinely concurrent active approvals.
      await expect(approval).toBeHidden()
      await ensureSidePanel(page, 'udapp', '#runTabView')
      await page.locator('#userFeePer').evaluate((input: HTMLInputElement) => { input.value = '55'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })) })
    } finally { release() }
    await expect(approval).toBeVisible(); await approval.locator('.ant-btn-primary').click()
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    await expect(txRows(page)).toHaveCount(before + 1)
    const results = requests.flatMap(r => r.messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content)))
    expect(results.at(-1)?.ok).toBe(true)
    await ensureSidePanel(page, 'udapp', '#runTabView')
    if (!await page.locator('#tokenId').isVisible()) await page.locator('#extendbtn').click()
    await page.locator('#tokenId').fill('0'); await page.locator('#tokenValue').fill('0'); await page.locator('#gasLimit').click()
    const instance = page.locator('.instance').last()
    if (!await instance.getByRole('button', { name: 'v', exact: true }).isVisible()) await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'v', exact: true }).click()
    await expect(instance.locator('div[class*="contractActionsContainer"]').filter({ has: page.getByRole('button', { name: 'v', exact: true }) }).locator('[data-contract-call-result="read"]')).toContainText(new RegExp('uint256:\\s*' + (operation === 'write' ? '6' : '5') + '(?:\\s|$)'))
    await info.attach('same-task-no-send-recovery', { body: JSON.stringify({ rejected, results, before, after: await txRows(page).count() }), contentType: 'application/json' })
  })
}
for (const [locale, reason] of [['en', 'Insufficient TRC10 balance.'], ['zh-CN', 'TRC10 代币余额不足。'], ['zh-TW', 'TRC10 代幣餘額不足。']]) {
  test(`QA279 public ${locale} manual invalid tokens stay blocked with authored localized reason @gate`, async ({ page }) => {
    await setup(page); await panel(page)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await page.locator('#tokenValue').fill('99999999'); await page.locator('#gasLimit').click()
    await expect(page.locator('#tokenValueError')).toHaveText(reason)
    const alternate = locale === 'zh-TW' ? 'en' : 'zh-TW'
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(alternate)
    await expect(page.locator('#tokenValueError')).toHaveText(alternate === 'en' ? 'Insufficient TRC10 balance.' : 'TRC10 代幣餘額不足。')
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(page.locator('#tokenValueError')).toHaveText(reason)
    const before = await txRows(page).count()
    await page.locator('[data-id="Deploy - transact (payable)"]:visible').click()
    await expect(page.locator('[data-id="terminalJournal"]')).toContainText(reason)
    await expect(txRows(page)).toHaveCount(before)
    await expect(page.locator('.instance')).toHaveCount(0)
  })
}
