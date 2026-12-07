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
for (const operation of ['deploy', 'write']) {
  for (const tokens of ['omitted', 'zero', 'explicit']) {
    test(`QA276 actual Chat ${operation} ${tokens} isolates stale panel TRC10 @gate`, async ({ page }, info) => {
      await setup(page); let address
      if (operation === 'write') { await page.getByRole('button', { name: 'Deploy', exact: true }).click(); await expect(page.locator('.instance')).toHaveCount(1); address = (await page.locator('.instance').getAttribute('id'))!.replace(/^instance/, '') }
      await panel(page); const before = await txRows(page).count()
      const payment = tokens === 'omitted' ? {} : { token_id: tokens === 'zero' ? '0' : '1000001', token_value: tokens === 'zero' ? '0' : '4' }
      const tool = operation === 'deploy' ? { name: 'deploy_contract', input: { contract_name: 'PaymentProbe', source_file: 'PaymentProbe.sol', args: [], value: '0', ...payment } } : { name: 'write_contract', input: { address, contract_name: 'PaymentProbe', method: 'f', args: [], value: '0', ...payment } }
      const requests = await configureConsentAI(page, [tool], true, true)
      const approval = page.locator('.ant-modal-confirm:visible'); await expect(approval).toBeVisible()
      const approvalText = await approval.innerText(); expect(approvalText).toContain('Value: 0 SUN')
      if (tokens === 'explicit')expect(approvalText).toContain('TRC10 token 1000001: amount 4')
      await approval.locator('.ant-btn-primary').click(); await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expect(page.locator('.instance')).toHaveCount(1)
      expect(await txRows(page).count() - before).toBe(1)
      const row = await txRows(page).last().innerText()
      await info.attach('actual-vm-payment', { body: JSON.stringify({ approvalText, row, requests }), contentType: 'application/json' })
      expect(row).toMatch(tokens === 'explicit' ? /tokenId:\s*1000001\s+tokenValue:\s*4\b/ : /tokenId:\s*0\s+tokenValue:\s*0\b/)
      await paid(page, '0')
    })
  }
}
for (const owner of ['manual', 'ai-zero', 'ai-positive']) {
  test(`QA277 actual VM ${owner} pays only the main automatic-library constructor @gate`, async ({ page }, info) => {
    await setup(page, true); await panel(page); const before = await txRows(page).count()
    if (owner === 'manual') await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    else {
      await configureConsentAI(page, [{ name: 'deploy_contract', input: { contract_name: 'PaymentProbe', source_file: 'PaymentProbe.sol', args: [], value: owner === 'ai-zero' ? '0' : '7', ...(owner === 'ai-positive' ? { token_id: '1000001', token_value: '4' } : {}) } }], true, true)
      const approval = page.locator('.ant-modal-confirm:visible'); await expect(approval).toBeVisible(); await approval.locator('.ant-btn-primary').click(); await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
      await ensureSidePanel(page, 'udapp', '#runTabView')
    }
    await expect(page.locator('.instance')).toHaveCount(1); expect(await txRows(page).count() - before).toBe(2)
    const rows = (await txRows(page).allInnerTexts()).slice(before)
    await info.attach('actual-vm-library-payments', { body: JSON.stringify({ rows }), contentType: 'application/json' })
    expect(rows[0]).toContain('QaLibOne'); expect(rows[0]).toMatch(/value:\s*0\s+sun\s+tokenId:\s*0\s+tokenValue:\s*0\b/)
    expect(rows[1]).toContain('PaymentProbe'); expect(rows[1]).toMatch(owner === 'manual' ? /value:\s*3\s+sun\s+tokenId:\s*1000001\s+tokenValue:\s*20\b/ : owner === 'ai-zero' ? /value:\s*0\s+sun\s+tokenId:\s*0\s+tokenValue:\s*0\b/ : /value:\s*7\s+sun\s+tokenId:\s*1000001\s+tokenValue:\s*4\b/)
    await paid(page, owner === 'manual' ? '3' : owner === 'ai-zero' ? '0' : '7')
  })
}
test('QA276 manual no-library deploy and method retain their panel payment @gate', async ({ page }, info) => {
  await setup(page); await panel(page)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click(); await expect(page.locator('.instance')).toHaveCount(1)
  const deploy = await txRows(page).last().innerText(); expect(deploy).toMatch(/value:\s*3\s+sun\s+tokenId:\s*1000001\s+tokenValue:\s*20\b/)
  await paid(page, '3'); await panel(page)
  const attempts = page.locator('[data-id="transactionAttemptGroup"]'); const beforeAttempts = await attempts.count(); const beforeRows = await txRows(page).count()
  await page.locator('.instance').getByRole('button', { name: 'f', exact: true }).click()
  await expect(attempts).toHaveCount(beforeAttempts + 1)
  await expect(attempts.last()).toHaveAttribute('data-status', 'success')
  await expect(txRows(page)).toHaveCount(beforeRows + 1)
  await expect(txRows(page).last()).toContainText('PaymentProbe.f()')
  const write = await txRows(page).last().innerText(); expect(write).toMatch(/value:\s*3\s+sun\s+tokenId:\s*1000001\s+tokenValue:\s*20\b/)
  await paid(page, '3'); await info.attach('manual-payment-control', { body: JSON.stringify({ deploy, write }), contentType: 'application/json' })
})
for (const operation of ['deploy', 'write']) {
  test(`QA276 reject ${operation} token approval leaves panel and chain untouched @gate`, async ({ page }, info) => {
    await setup(page); let address
    if (operation === 'write') { await page.getByRole('button', { name: 'Deploy', exact: true }).click(); await expect(page.locator('.instance')).toHaveCount(1); address = (await page.locator('.instance').getAttribute('id'))!.replace(/^instance/, '') }
    await panel(page); const before = await txRows(page).count()
    const input = { contract_name: 'PaymentProbe', source_file: 'PaymentProbe.sol', address, method: 'f', args: [], value: '0', token_id: '1000001', token_value: '4' }
    await configureConsentAI(page, [{ name: operation === 'deploy' ? 'deploy_contract' : 'write_contract', input }], true, true)
    const approval = page.locator('.ant-modal-confirm:visible'); await expect(approval).toBeVisible(); await expect(approval).toContainText('TRC10 token 1000001: amount 4')
    await approval.getByRole('button', { name: 'Reject', exact: true }).click(); await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    await ensureSidePanel(page, 'udapp', '#runTabView'); expect(await txRows(page).count()).toBe(before)
    expect(await page.locator('#value').inputValue()).toBe('3'); expect(await page.locator('#tokenId').inputValue()).toBe('1000001'); expect(await page.locator('#tokenValue').inputValue()).toBe('20')
    await info.attach('rejected-payment-no-send', { body: JSON.stringify({ before, after: await txRows(page).count() }), contentType: 'application/json' })
  })
}
