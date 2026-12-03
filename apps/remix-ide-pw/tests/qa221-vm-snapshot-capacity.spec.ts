import { test, expect, Page, Locator } from '@playwright/test'
import { deploy } from './fixtures/modular-r5-handoff'
import { expandRunModule } from './helpers'
import fs from 'node:fs/promises'
import { validateVMSnapshot } from '../../../libs/remix-simulator/src/vm-snapshot'

const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n' +
  'contract SnapshotChild {} contract SnapshotCapacity {uint public count; function spawn(uint n) public {for(uint i; i<n; i++){new SnapshotChild(); count++;}}}'

async function download (page: Page, row: Locator) {
  const pending = page.waitForEvent('download')
  await row.locator('[data-id="vmSnapshotDownload"]').click()
  return fs.readFile((await (await pending).path())!, 'utf8')
}

async function persisted (page: Page) {
  return page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => /snapshot/i.test(key))))
}

test('QA221 #10 @gate: actual VM rejects account overflow without saving and recovers from a retained snapshot', async ({ page }, info) => {
  test.setTimeout(180000)
  // Only the local VM is used. Every child account is created by compiled TVM
  // execution through the product; snapshot producers and storage are not mocked.
  await deploy(page, { 'SnapshotCapacity.sol': source }, 'SnapshotCapacity.sol', 'SnapshotCapacity')
  const instance = page.locator('.instance').first()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await expandRunModule(page, 'vmSnapshotsCard')
  const label = page.locator('[data-id="vmSnapshotLabel"]')
  const save = page.locator('[data-id="vmSnapshotCreate"]')
  const rows = page.locator('[data-id="vmSnapshotRow"]')
  await label.fill('capacity-baseline')
  await save.click()
  const original = rows.filter({ hasText: 'capacity-baseline' })
  await expect(original).toHaveCount(1)
  const baselineBytes = await download(page, original)
  const baseline = JSON.parse(baselineBytes)
  expect(validateVMSnapshot(baseline).valid).toBe(true)
  await fs.writeFile(info.outputPath('baseline.json'), baselineBytes)

  async function spawn (n: number) {
    const attempts = page.locator('[data-id="transactionAttemptGroup"]')
    const before = await attempts.count()
    await instance.locator('input[title="uint256 n"]').fill(String(n))
    await instance.getByRole('button', { name: 'spawn', exact: true }).click()
    await expect(attempts).toHaveCount(before + 1)
    await expect(attempts.last()).toHaveAttribute('data-status', 'success', { timeout: 30000 })
  }
  let remaining = 256 - baseline.accounts.length
  expect(remaining).toBeGreaterThan(0)
  while (remaining > 0) {
    const batch = Math.min(remaining, 40)
    await spawn(batch)
    remaining -= batch
  }
  await label.fill('at-256-accounts')
  await save.click()
  const atLimit = rows.filter({ hasText: 'at-256-accounts' })
  await expect(atLimit).toHaveCount(1)
  const exact = JSON.parse(await download(page, atLimit))
  expect(exact.accounts).toHaveLength(256)
  expect(validateVMSnapshot(exact).valid).toBe(true)
  await fs.writeFile(info.outputPath('exact-limit.json'), JSON.stringify(exact))
  await spawn(1)
  const before = await persisted(page)
  expect(Object.keys(before).length).toBeGreaterThan(0)
  await label.fill('over-257-must-not-save')
  await save.click()
  const failure = page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'VM snapshot save failed: Snapshot contains more than 256 accounts.' }).last()
  await expect(failure).toBeVisible()
  await expect(save).toBeEnabled()
  await expect(label).toHaveValue('over-257-must-not-save')
  await page.locator('[data-id="vmSnapshotRefresh"]').click()
  await expect(rows).toHaveCount(2)
  expect(await persisted(page)).toEqual(before)
  expect(await download(page, original)).toBe(baselineBytes)
  await instance.getByRole('button', { name: 'count', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText(`uint256: ${257 - baseline.accounts.length}`)
  await page.screenshot({ path: info.outputPath('rejected-overflow.png') })

  page.once('dialog', dialog => dialog.accept())
  await original.locator('[data-id="vmSnapshotRestore"]').click()
  await expect(page.locator('.instance')).toHaveCount(0)
  await label.fill('valid-retry')
  await save.click()
  const retry = rows.filter({ hasText: 'valid-retry' })
  await expect(retry).toHaveCount(1)
  const restored = JSON.parse(await download(page, retry))
  expect(restored.accounts).toEqual(baseline.accounts)
  expect(validateVMSnapshot(restored).valid).toBe(true)
  await fs.writeFile(info.outputPath('retry.json'), JSON.stringify(restored))
})
