/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureSidePanel, expandRunModule } from './helpers'
import fs from 'node:fs'
const key = 'tronide.vm.snapshots.v1'
async function panel (page: Page) {
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'vmSnapshotsCard')
  return page.locator('[data-id="vmSnapshotsCard"]')
}
async function stored (page: Page) {
  return page.evaluate(k => ({ raw: localStorage.getItem(k), backups: Object.keys(localStorage).filter(name => name.startsWith(k + '.corrupt-backup')).map(name => localStorage.getItem(name)), sentinel: localStorage.getItem('qa232-untouched') }), key)
}
async function download (page: Page, name: string) {
  const pending = page.waitForEvent('download')
  await page.locator('[data-id="vmSnapshotRow"]').filter({ hasText: name }).locator('[data-id="vmSnapshotDownload"]').click()
  return fs.readFileSync((await (await pending).path())!)
}
test('QA232 II-6 @gate: malformed snapshot list can be repaired without clearing other data', async ({ page }, info) => {
  test.setTimeout(120000)
  await gotoHome(page)
  const card = await panel(page)
  await page.evaluate(k => { localStorage.setItem(k, 'broken {'); localStorage.setItem('qa232-untouched', 'keep') }, key)
  await card.locator('[data-id="vmSnapshotRefresh"]').click()
  await expect(card.locator('[role="alert"]')).toBeVisible()
  fs.writeFileSync(info.outputPath('before.json'), JSON.stringify({ stored: await stored(page), text: await card.innerText() }, null, 2))
  const repair = card.locator('[data-id="vmSnapshotRepair"]')
  await expect(repair).toBeVisible()
  page.once('dialog', async dialog => { expect(dialog.message()).toContain('Back up'); await dialog.dismiss() })
  await repair.click()
  expect(await stored(page)).toEqual({ raw: 'broken {', backups: [], sentinel: 'keep' })
  page.once('dialog', async dialog => { expect(dialog.message()).toContain('Back up'); await dialog.accept() })
  await repair.click()
  await expect(repair).toBeHidden()
  expect(await stored(page)).toEqual({ raw: '[]', backups: ['broken {'], sentinel: 'keep' })
  await card.locator('[data-id="vmSnapshotLabel"]').fill('repaired-state')
  await card.locator('[data-id="vmSnapshotCreate"]').click()
  const row = card.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'repaired-state' })
  await expect(row).toContainText('vm+localStorage')
  const manifest = JSON.parse((await download(page, 'repaired-state')).toString())
  expect(manifest.label).toBe('repaired-state')
  expect(Array.isArray(manifest.accounts)).toBe(true)
  await page.reload({ waitUntil: 'domcontentloaded' }); await panel(page)
  await expect(row).toContainText('localStorage')
  page.once('dialog', async dialog => { expect(dialog.message()).toContain('Delete snapshot'); await dialog.accept() })
  await row.locator('[data-id="vmSnapshotDelete"]').click()
  await expect(row).toHaveCount(0)
  const after = await stored(page)
  expect(after).toEqual({ raw: '[]', backups: ['broken {'], sentinel: 'keep' })
  fs.writeFileSync(info.outputPath('observations.json'), JSON.stringify({ after, manifest }, null, 2))
  await page.screenshot({ path: info.outputPath('recovered.png') })
})
test('QA232 II-6 @gate: Save and Import recover non-array history and persist across reload', async ({ page }, info) => {
  test.setTimeout(120000)
  await gotoHome(page)
  const card = await panel(page)
  await page.evaluate(k => localStorage.setItem(k, '{}'), key)
  await card.locator('[data-id="vmSnapshotRefresh"]').click()
  await expect(card.locator('[role="alert"]')).toBeVisible()
  await card.locator('[data-id="vmSnapshotLabel"]').fill('auto-recovered')
  await card.locator('[data-id="vmSnapshotCreate"]').click()
  const row = card.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'auto-recovered' })
  await expect(row).toBeVisible()
  fs.writeFileSync(info.outputPath('after-save.json'), JSON.stringify({ stored: await stored(page), text: await card.innerText() }, null, 2))
  await expect(row).toContainText('vm+localStorage')
  expect((await stored(page)).backups).toEqual(['{}'])
  const bytes = await download(page, 'auto-recovered')
  await page.reload({ waitUntil: 'domcontentloaded' }); await panel(page)
  await expect(row).toContainText('localStorage')
  await page.evaluate(k => localStorage.setItem(k, 'null'), key)
  page.once('dialog', async dialog => { expect(dialog.message()).toContain('Restore this VM snapshot'); await dialog.accept() })
  await card.locator('[data-id="vmSnapshotImport"]').setInputFiles({ name: 'qa232-state.json', mimeType: 'application/json', buffer: bytes })
  // Portable import restores the VM but does not add an in-memory snapshot
  // record. Await actual durable recovery, not the old row's unchanged text.
  await expect.poll(async () => (await stored(page)).backups.sort()).toEqual(['null', '{}'].sort())
  await expect(row).toContainText('localStorage')
  const imported = JSON.parse((await stored(page)).raw!)[0]
  expect(imported.contentHash).toBe(JSON.parse(bytes.toString()).contentHash)
  expect(imported.label).toBe('auto-recovered')
  await page.reload({ waitUntil: 'domcontentloaded' }); await panel(page)
  await expect(row).toContainText('localStorage')
  fs.writeFileSync(info.outputPath('observations.json'), JSON.stringify({ after: await stored(page), manifest: JSON.parse(bytes.toString()) }, null, 2))
})
