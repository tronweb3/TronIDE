/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page, Locator } from '@playwright/test'
import { deploy } from './fixtures/modular-r5-handoff'
import { ensureSidePanel, expandRunModule, useBuiltinCompiler, dismissWelcomeModal } from './helpers'
import fs from 'node:fs'

async function attach (page: Page, address: string) {
  await page.locator('input.ataddressinput').fill(address)
  await page.locator('#runAndDeployAtAdressButton').click()
  const instance = page.locator('.instance').first()
  await expect(instance).toBeVisible()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  return instance
}

async function write (page: Page, instance: Locator, value: number) {
  const attempts = page.locator('[data-id="transactionAttemptGroup"]')
  const count = await attempts.count()
  await instance.locator('input[title="uint256 v"]').fill(String(value))
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(attempts).toHaveCount(count + 1)
  await expect(attempts.last()).toHaveAttribute('data-status', 'success')
  return page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]')[0])
}

test('EX-02: repeated snapshot restores retain labelled history but only expose current timeline traces', async ({ page }, info) => {
  test.setTimeout(120_000)
  await deploy(page)
  let instance = page.locator('.instance').first()
  const address = (await instance.getAttribute('id'))!.replace(/^instance/, '')
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await write(page, instance, 42)
  await expandRunModule(page, 'vmSnapshotsCard')
  await page.locator('[data-id="vmSnapshotLabel"]').fill('repeatable42')
  await page.locator('[data-id="vmSnapshotCreate"]').click()
  const snapshot = page.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'repeatable42' })
  await expect(snapshot).toHaveCount(1)
  const download = page.waitForEvent('download')
  await snapshot.locator('[data-id="vmSnapshotDownload"]').click()
  const file = await download
  const manifest = JSON.parse(fs.readFileSync((await file.path())!, 'utf8'))
  fs.writeFileSync(info.outputPath('snapshot.json'), JSON.stringify(manifest, null, 2))
  const discarded: any[] = []
  for (const value of [99, 27182]) {
    discarded.push(await write(page, instance, value))
    page.once('dialog', (dialog) => dialog.accept())
    await snapshot.locator('[data-id="vmSnapshotRestore"]').click()
    await expect(page.locator('.instance')).toHaveCount(0)
    await expandRunModule(page, 'transactionHistoryCard')
    const earlier = page.locator('[data-history-id="earlier"]')
    await expect(earlier).toBeVisible()
    if (await earlier.getAttribute('open') === null) await earlier.locator(':scope > summary').click()
    for (const entry of discarded) {
      const row = earlier.locator('[data-id="transactionHistoryRow"]').filter({ hasText: entry.hash })
      await expect(row).toHaveCount(1)
      await expect(row.locator('[data-id="transactionHistoryDebug"]')).toHaveCount(0)
      await expect(row).toContainText('This trace belongs to another VM session or workspace.')
    }
    instance = await attach(page, address)
    // Do not read or debug first. The restored provider must accept a write immediately.
    const next = await write(page, instance, value + 1)
    expect(Number(next.blockNumber)).toBe(Number(BigInt(manifest.blockContext.latestBlockNumber)) + 1)
    // Attempt completion precedes asynchronous receipt rendering. Wait for the
    // requested hash instead of accidentally opening the previous timeline.
    const debugHash = `0x${String(next.hash).replace(/^0x/, '')}`
    await page.locator(`[data-id="txLoggerDebugButton${debugHash}"]`).click()
    await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 30_000 })
    await page.locator('[data-id="buttonNavigatorIntoForward"]').click()
    await expect(page.locator('[data-id="stepdetail"]')).toContainText('execution step:')
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await instance.getByRole('button', { name: 'value', exact: true }).click()
    await expect(instance.locator('[data-contract-call-result="read"]')).toContainText(String(value + 1))
    discarded.push(next)
  }
  fs.writeFileSync(info.outputPath('discarded-timeline-history.json'), JSON.stringify(discarded, null, 2))
  await page.screenshot({ path: info.outputPath('restored-timeline.png') })
})

test('EX-03: downloaded factory state restores child code and storage before the first write after remount', async ({ page }, info) => {
  test.setTimeout(120_000)
  const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n' +
    'contract Child {uint public x; constructor(){x=7;} function set(uint n) external {x=n;} function bump() external {x+=1;}} ' +
    'contract Factory {Child public child; constructor(){child=new Child();} function writeChild(uint n) external {child.set(n);} function bumpChild() external {child.bump();} function readChild() external view returns(uint){return child.x();}}'
  await deploy(page, { 'Factory.sol': source }, 'Factory.sol', 'Factory')
  let inst = page.locator('.instance').first()
  const address = (await inst.getAttribute('id'))!.replace(/^instance/, '')
  await inst.locator('[data-id="universalDappUiTitleExpander"]').click()
  await inst.locator('input[title="uint256 n"]').fill('42')
  await inst.getByRole('button', { name: 'writeChild', exact: true }).click()
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('2')
  await expandRunModule(page, 'vmSnapshotsCard')
  await page.locator('[data-id="vmSnapshotLabel"]').fill('factory42')
  await page.locator('[data-id="vmSnapshotCreate"]').click()
  const row = page.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'factory42' })
  await expect(row).toHaveCount(1)
  const pending = page.waitForEvent('download')
  await row.locator('[data-id="vmSnapshotDownload"]').click()
  const dl = await pending
  const bytes = fs.readFileSync((await dl.path())!)
  fs.writeFileSync(info.outputPath('factory-snapshot.json'), bytes)
  const manifest = JSON.parse(bytes.toString('utf8'))
  const child = manifest.accounts.find((entry: any) => entry.code !== '0x' && entry.address !== address.toLowerCase())
  expect(child).toBeTruthy()
  expect(child.code.length).toBeGreaterThan(2)
  expect(BigInt(child.storage.find((slot: any) => slot.key === '0x' + '0'.repeat(64)).value)).toBe(BigInt(42))

  await page.reload({ waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await ensureSidePanel(page, 'filePanel', '[data-id="filePanelFileExplorerTree"]')
  await page.locator('[data-id="treeViewLitreeViewItemFactory.sol"]').click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Factory')
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('Factory')
  await expandRunModule(page, 'vmSnapshotsCard')
  page.once('dialog', dialog => dialog.accept())
  await page.locator('[data-id="vmSnapshotImport"]').setInputFiles({ name: 'factory.json', mimeType: 'application/json', buffer: bytes })
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: /VM state restored/ }).first()).toBeVisible()
  inst = await attach(page, address)
  // Deliberately do NOT read first: that used to repair the missing-head bug.
  await inst.getByRole('button', { name: 'bumpChild', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
  await page.locator('[data-shared="txLoggerDebugButton"]').last().click()
  await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 30_000 })
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await inst.getByRole('button', { name: 'readChild', exact: true }).click()
  await expect(inst.locator('[data-contract-call-result="read"]').filter({ hasText: 'uint256:' })).toContainText('43')
  await page.screenshot({ path: info.outputPath('factory-restored-first-write.png') })
})
