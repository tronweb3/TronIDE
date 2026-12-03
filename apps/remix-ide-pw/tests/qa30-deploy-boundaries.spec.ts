/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page } from '@playwright/test'
import fs from 'node:fs'
import { MOCK_FULLNODE, compileStorageOnInjected, SUCCESS_TX } from './fixtures/qa100-pending-wallet'
import { dismissWelcomeModal, ensureSidePanel, expandRunModule } from './helpers'

// Public UI entries; only the injected-provider scenarios replace the wallet/RPC.
// VM compilation, state reads, address aliases and token balances use the real build.
test.setTimeout(120000)
async function deployVM (page:Page, source:string, name = 'Probe') {
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ state: 'attached' })
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: name + '.sol', mimeType: 'text/plain', buffer: Buffer.from('// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n' + source) })
  await page.locator(`[data-id="treeViewLitreeViewItem${name}.sol"]`).click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await expect(page.locator('#versionSelector')).toHaveValue('builtin')
  await expect(page.locator('[aria-label="compiler is loading"]')).toHaveCount(0, { timeout: 60000 })
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText(name, { timeout: 60000 })
  await ensureSidePanel(page, 'udapp', '#runTabView'); await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption(name)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click(); await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
  await page.locator('.instance [data-id="universalDappUiTitleExpander"]').click()
  return page.locator('.instance').first()
}

test('late receipt must preserve a newer transaction amount draft', async ({ page }, info) => {
  await page.addInitScript({ content: MOCK_FULLNODE }); await page.route('https://nile.trongrid.io/**', r => r.abort())
  await page.goto('/', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page); await compileStorageOnInjected(page)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
  await page.evaluate(id => (window as any).__fullNodeStatusFixture.release(id, 'SUCCESS'), SUCCESS_TX)
  await expect(page.locator('.instance')).toHaveCount(1)
  expect(await page.locator('#value').inputValue()).toBe('0')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(2)
  await page.locator('#value').fill('7')
  const before = await page.locator('#value').inputValue()
  await page.evaluate(() => (window as any).__fullNodeStatusFixture.release('2'.repeat(64), 'SUCCESS'))
  await expect(page.locator('.instance')).toHaveCount(2)
  const after = await page.locator('#value').inputValue()
  fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify({ before, after, boundary: 'synthetic wallet/FullNode, public Deploy entry; subsequent unsubmitted value draft' }))
  await page.screenshot({ path: info.outputPath('observed.png') })
  expect(after).toBe('7')
})

test('expanded parameters must not discard an extra argument', async ({ page }, info) => {
  await deployVM(page, 'contract Args { function sum(uint a,uint b) public pure returns(uint){return a+b;} }', 'Args')
  const instance = page.locator('.instance').first()
  const field = instance.locator('input[title="uint256 a, uint256 b"]')
  await field.fill('7,8'); await instance.getByRole('button', { name: 'sum', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('15')
  await field.fill('7,8,9')
  await instance.locator('[data-id="expandMethodParameters"]').click()
  const inputs = await instance.locator('[data-id^="multiParamManagerInput"]').evaluateAll(es => es.map(e => ({ value: (e as HTMLInputElement).value, id: e.id, title: e.getAttribute('title') })))
  const expanded = await instance.locator('[data-id="collapseMethodParameters"]').isVisible()
  if (expanded) await instance.locator('[data-id="collapseMethodParameters"]').click()
  const after = await field.inputValue()
  fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify({ before: '7,8,9', inputs, expanded, after, body: await page.locator('body').innerText() }))
  await page.screenshot({ path: info.outputPath('observed.png') })
  expect(after).toBe('7,8,9')
})

test('expanded argument visible labels focus their own field', async ({ page }, info) => {
  const instance = await deployVM(page, 'contract Probe {function sum(uint a,uint b) public pure returns(uint){return a+b;}}')
  await instance.locator('input[title="uint256 a, uint256 b"]').fill('7,8'); await instance.locator('[data-id="expandMethodParameters"]').click()
  const a = instance.locator('input[title="a"]'); const b = instance.locator('input[title="b"]')
  await b.click(); await expect(b).toBeFocused(); await a.click(); await expect(a).toBeFocused()
  await instance.locator('label').filter({ hasText: /^\s*b:/ }).click()
  const focused = await page.evaluate(() => ({ tag: document.activeElement?.tagName, title: document.activeElement?.getAttribute('title'), id: document.activeElement?.id }))
  fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify({ focused, inputs: await instance.locator('[data-id^="multiParamManagerInput"]').evaluateAll(es => es.map(e => ({ id: e.id, title: e.getAttribute('title'), labels: (e as HTMLInputElement).labels?.length }))) }))
  await page.screenshot({ path: info.outputPath('observed.png') }); await expect(b).toBeFocused()
})

test('alias instance read must become stale after same address write', async ({ page }, info) => {
  const first = await deployVM(page, 'contract Probe { uint public value; function set(uint n) public {value=n;} }')
  const address = (await first.getAttribute('id'))!.replace('instance', '')
  await first.getByRole('button', { name: 'value', exact: true }).click()
  await expect(first.locator('[data-contract-call-result="read"]')).toContainText('0')
  await page.locator('input.ataddressinput').fill(address); await page.locator('#runAndDeployAtAdressButton').click()
  await expect(page.locator('.instance')).toHaveCount(2)
  const second = page.locator('.instance').nth(1); await second.locator('[data-id="universalDappUiTitleExpander"]').click()
  await second.getByRole('button', { name: 'value', exact: true }).click()
  await expect(second.locator('[data-contract-call-result="read"]')).toContainText('0')
  await first.locator('input[title="uint256 n"]').fill('88'); await first.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
  const observed = { first: await first.locator('[data-contract-call-result="read"]').innerText(), second: await second.locator('[data-contract-call-result="read"]').innerText(), ids: await page.locator('.instance').evaluateAll(es => es.map(e => e.id)) }
  await second.getByRole('button', { name: 'value', exact: true }).click(); await expect(second.locator('[data-contract-call-result="read"]')).toContainText('88')
  fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify({ ...observed, actual: await second.locator('[data-contract-call-result="read"]').innerText() })); await page.screenshot({ path: info.outputPath('observed.png') })
  expect(observed.first).toContain('outdated'); expect(observed.second).toContain('outdated')
})

test('late balance check cannot mark a new zero draft insufficient', async ({ page }, info) => {
  await page.addInitScript({ content: MOCK_FULLNODE })
  await page.route('https://nile.trongrid.io/**', r => r.abort())
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect.poll(() => page.locator('#txorigin option').count()).toBeGreaterThan(0)
  await page.locator('#unit').selectOption({ label: 'trx' })
  await page.locator('#value').fill('999'); await page.locator('#gasLimit').click()
  await expect(page.locator('#valueError')).toContainText('Insufficient TRX')
  await page.locator('#value').fill('0'); await page.locator('#gasLimit').click(); await expect(page.locator('#valueError')).toBeEmpty()
  await page.evaluate(() => { const w = window as any; w.__balanceGate = { calls: 0, releases: [] }; w.tronWeb.trx.getBalance = async () => { w.__balanceGate.calls++; return new Promise(resolve => w.__balanceGate.releases.push(() => resolve(10000000))) } })
  await page.locator('#value').fill('999'); await page.locator('#gasLimit').click()
  await expect.poll(() => page.evaluate(() => (window as any).__balanceGate.calls)).toBeGreaterThan(0)
  await page.locator('#value').fill('0'); await page.locator('#gasLimit').click(); await expect(page.locator('#valueError')).toBeEmpty()
  await page.evaluate(() => { const w = window as any; w.tronWeb.trx.getBalance = async () => 10000000; w.__balanceGate.releases.forEach(f => f()) })
  await page.waitForTimeout(300)
  const observed = { value: await page.locator('#value').inputValue(), error: await page.locator('#valueError').innerText(), invalid: await page.locator('#value').getAttribute('aria-invalid') }
  fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify(observed)); await page.screenshot({ path: info.outputPath('observed.png') })
  expect(observed.error).toBe(''); expect(observed.invalid).toBe('false')
})

test('VM token balance Set updates actual account', async ({ page }, info) => {
  const errors:string[] = []; page.on('pageerror', e => errors.push(e.message))
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await expect.poll(() => page.locator('#txorigin option').count()).toBeGreaterThan(0)
  await page.locator('#extendbtn').click(); await page.locator('#remixTokenPlus').click()
  const before = await page.locator('#promptTokens').innerText(); expect(before).toContain('1000001')
  await page.locator('#promptTokenId').fill('1000009'); await page.locator('#promptTokenVal').fill(''); await page.locator('#promptTokenSet').click()
  await expect(page.getByText('Token value must be a positive number', { exact: true })).toBeVisible(); expect(errors).toEqual([])
  await page.locator('#promptTokenVal').fill('23'); await page.locator('#promptTokenSet').click()
  await page.waitForTimeout(300)
  const after = await page.locator('#promptTokens').innerText()
  await page.locator('#modal-footer-ok').click(); await page.locator('#remixTokenPlus').click()
  const reopened = await page.locator('#promptTokens').innerText()
  const observed = { before, after, reopened, errors }; fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify(observed)); await page.screenshot({ path: info.outputPath('observed.png') })
  expect(errors).toEqual([]); await expect(page.locator('#promptTokenId1000009')).toContainText('23')
})

test('snapshot deleted while injected stays deleted when returning to VM', async ({ page }, info) => {
  await page.addInitScript({ content: MOCK_FULLNODE }); await page.route('https://nile.trongrid.io/**', r => r.abort())
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await page.locator('#selectExEnvOptions').selectOption('vm-tron'); await expandRunModule(page, 'vmSnapshotsCard')
  const row = (label:string) => page.locator('[data-id="vmSnapshotRow"]').filter({ hasText: label })
  const save = async (label:string) => { await page.locator('[data-id="vmSnapshotLabel"]').fill(label); await page.locator('[data-id="vmSnapshotCreate"]').click(); await expect(row(label)).toHaveCount(1) }
  await save('normal-delete'); page.once('dialog', d => d.accept()); await row('normal-delete').locator('[data-id="vmSnapshotDelete"]').click(); await expect(row('normal-delete')).toHaveCount(0)
  await save('cross-env-delete'); await page.locator('#selectExEnvOptions').selectOption('injected'); await expect(page.locator('[data-id="vmSnapshotCreate"]')).toBeDisabled(); await expect(row('cross-env-delete')).toHaveCount(1)
  page.once('dialog', d => d.accept()); await row('cross-env-delete').locator('[data-id="vmSnapshotDelete"]').click(); await expect(row('cross-env-delete')).toHaveCount(0)
  await page.locator('#selectExEnvOptions').selectOption('vm-tron'); await page.locator('[data-id="vmSnapshotRefresh"]').click(); await page.waitForTimeout(200)
  const observed = { list: await page.locator('[data-id="vmSnapshotList"]').innerText(), returned: await row('cross-env-delete').count() }; fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify(observed)); await page.screenshot({ path: info.outputPath('observed.png') })
  expect(observed.returned).toBe(0)
})

test('TRC10 VM balance uses the canonical numeric token identity', async ({ page }, info) => {
  const instance = await deployVM(page, 'contract Probe {function ping() public payable {}}')
  await page.locator('#extendbtn').click()
  const set = async (id:string, value:string) => {
    await page.locator('#remixTokenPlus').click(); await page.locator('#promptTokenId').fill(id); await page.locator('#promptTokenVal').fill(value); await page.locator('#promptTokenSet').click()
    await expect(page.locator('#promptTokens')).toContainText(value)
    const rows = await page.locator('#promptTokens').innerText()
    await page.locator('#modal-footer-ok').click(); return rows
  }
  await set('1000002', '10')
  await page.locator('#tokenId').fill('1000002'); await page.locator('#tokenValue').fill('1'); await page.locator('#gasLimit').click()
  await instance.getByRole('button', { name: 'ping', exact: true }).click(); await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
  await set('1000002', '0'); const rows = await set('01000002', '5')
  await page.locator('#tokenId').fill('01000002'); await page.locator('#tokenValue').fill('1'); await page.locator('#gasLimit').click()
  await instance.getByRole('button', { name: 'ping', exact: true }).click()
  await page.waitForTimeout(300)
  const observed = { rows, tokenId: await page.locator('#tokenId').inputValue(), error: await page.locator('#tokenValueError').innerText(), journal: await page.locator('#journal').innerText() }
  fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify(observed)); await page.screenshot({ path: info.outputPath('observed.png') })
  expect(observed.error).toBe(''); await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
})
