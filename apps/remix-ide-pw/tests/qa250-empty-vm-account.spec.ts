import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { deploy } from './fixtures/modular-r5-handoff'
import { expandRunModule } from './helpers'
const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract R5 { uint public value; function probe() external { (bool ok,) = address(uint160(0x123456789)).call(""); require(ok); value=248; } }'
test('QA250 #248 real VM nested CALL to absent account preserves state without storage error noise @gate', async ({ page }, info) => {
  await deploy(page, { 'R5.sol': source })
  const noise: string[] = []
  page.on('console', message => { if (message.text().includes('Storage account is unavailable')) noise.push(message.text()) })
  const instance = page.locator('.instance').first()
  const address = (await instance.getAttribute('id'))!.replace(/^instance/, '').toLowerCase()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  const before = await page.locator('[data-id="transactionAttemptGroup"]').count()
  await instance.getByRole('button', { name: 'probe', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(before + 1)
  await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
  await instance.getByRole('button', { name: 'value', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('248')
  await expandRunModule(page, 'vmSnapshotsCard')
  await page.locator('[data-id="vmSnapshotLabel"]').fill('qa248-absent')
  await page.locator('[data-id="vmSnapshotCreate"]').click()
  const row = page.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'qa248-absent' })
  await expect(row).toContainText('vm+localStorage')
  const download = page.waitForEvent('download'); await row.locator('[data-id="vmSnapshotDownload"]').click()
  const snapshot = JSON.parse(readFileSync((await (await download).path())!, 'utf8'))
  expect(BigInt(snapshot.accounts.find((account: any) => account.address === address).storage[0].value)).toBe(248n)
  await info.attach('state-and-console', { body: JSON.stringify({ snapshot, noise }), contentType: 'application/json' })
  expect(noise).toEqual([])
})
