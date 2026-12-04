/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page } from '@playwright/test'
import fs from 'node:fs/promises'
import { webcrypto } from 'node:crypto'
import { gotoHome, blockCompilerSources, ensureSidePanel, ensureFilePanel, expandRunModule, readSavedFile } from './helpers'
const phrase = 'qa-disposable-backup-order-2026'
const data = (page: Page, id: string) => page.locator(`[data-id="${id}"]`)
async function decrypt (envelope) {
  const material = await webcrypto.subtle.importKey('raw', Buffer.from(phrase), { name: 'PBKDF2' }, false, ['deriveKey'])
  const key = await webcrypto.subtle.deriveKey({ name: 'PBKDF2', salt: Buffer.from(envelope.salt, 'base64'), iterations: envelope.iterations, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
  const bytes = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(envelope.iv, 'base64') }, key, Buffer.from(envelope.ciphertext, 'base64'))
  return JSON.parse(Buffer.from(bytes).toString('utf8'))
}
async function download (page: Page) {
  const pending = page.waitForEvent('download')
  await data(page, 'encryptedSyncDownload').click()
  return JSON.parse(await fs.readFile((await (await pending).path())!, 'utf8'))
}
async function setup (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await data(page, 'fileExplorerFileUpload').setInputFiles({ name: 'backup-order.txt', mimeType: 'text/plain', buffer: Buffer.from('OLD 中文😀\n') })
  await expect.poll(() => readSavedFile(page, 'backup-order.txt')).toBe('OLD 中文😀\n')
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'encryptedSyncCard')
  await data(page, 'encryptedSyncPassphrase').fill(phrase)
  await data(page, 'encryptedSyncUnlock').click()
  await expect(data(page, 'encryptedSyncStatus')).toContainText('Unlocked for this tab')
}
async function holdFirstEncryption (page: Page) {
  await page.evaluate(() => {
    const w = window as any
    const encrypt = SubtleCrypto.prototype.encrypt
    w.__qaBackupEncryptions = 0
    SubtleCrypto.prototype.encrypt = async function (...args) {
      const result = await encrypt.apply(this, args as any)
      if ((args[0] as any).name === 'AES-GCM' && ++w.__qaBackupEncryptions === 1) {
        await new Promise<void>(resolve => { w.__qaReleaseBackup = resolve })
      }
      return result
    }
  })
  await data(page, 'encryptedSyncQueue').click()
  await expect.poll(() => page.evaluate(() => (window as any).__qaBackupEncryptions)).toBe(1)
}
test('ROOT-07: pending backup is single-flight and the next saved backup retains newer bytes after reload', { tag: '@gate' }, async ({ page }, info) => {
  await setup(page)
  await holdFirstEncryption(page)
  await expect(data(page, 'encryptedSyncQueue')).toBeDisabled()
  await expect(data(page, 'encryptedSyncQueue')).toHaveAttribute('aria-busy', 'true')
  await expect(data(page, 'encryptedSyncStatus')).toContainText('Encrypting workspace backup')
  for (const [locale, message] of [['zh-CN', '正在加密工作区备份…'], ['zh-TW', '正在加密工作區備份…'], ['en', 'Encrypting workspace backup…']]) {
    await page.locator('#headerInterfaceLanguage').selectOption(locale)
    await expect(data(page, 'encryptedSyncStatus')).toContainText(message)
    await expect(data(page, 'encryptedSyncQueue')).toBeDisabled()
  }
  await ensureFilePanel(page)
  await data(page, 'fileExplorerFileUpload').setInputFiles({ name: 'backup-order.txt', mimeType: 'text/plain', buffer: Buffer.from('NEW 中文😀\n') })
  await page.getByRole('dialog', { name: 'Confirm overwrite' }).getByRole('button', { name: 'OK', exact: true }).click()
  await expect.poll(() => readSavedFile(page, 'backup-order.txt')).toBe('NEW 中文😀\n')
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expect(data(page, 'encryptedSyncQueue')).toBeDisabled()
  await page.evaluate(() => (window as any).__qaReleaseBackup())
  await expect(data(page, 'encryptedSyncQueue')).toBeEnabled()
  const first = await download(page)
  expect((await decrypt(first[0].envelope)).files['backup-order.txt']).toBe('OLD 中文😀\n')
  await data(page, 'encryptedSyncQueue').click()
  await expect.poll(() => page.evaluate(() => (window as any).__qaBackupEncryptions)).toBe(2)
  await expect(data(page, 'encryptedSyncQueue')).toBeEnabled()
  const latest = await download(page)
  expect((await decrypt(latest[0].envelope)).files['backup-order.txt']).toBe('NEW 中文😀\n')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#workspacesSelect').waitFor()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'encryptedSyncCard')
  const persisted = await download(page)
  expect((await decrypt(persisted[0].envelope)).files['backup-order.txt']).toBe('NEW 中文😀\n')
  await info.attach('consumer', { body: JSON.stringify({ realAESGCM: true, onlyFirstCompletionHeld: true, oldSnapshot: 'OLD 中文😀', latestAndReloaded: 'NEW 中文😀', nativeDownload: true, independentNodeWebCryptoDecryption: true }), contentType: 'application/json' })
})
test('ROOT-07: native encryption failure releases the backup control for a successful retry', { tag: '@gate' }, async ({ page }) => {
  await setup(page)
  await page.evaluate(() => {
    const original = SubtleCrypto.prototype.encrypt
    SubtleCrypto.prototype.encrypt = function (...args) {
      SubtleCrypto.prototype.encrypt = original
      return Promise.reject(new DOMException('QA controlled encryption failure', 'OperationError'))
    }
  })
  await data(page, 'encryptedSyncQueue').click()
  await expect(data(page, 'encryptedSyncStatus')).toContainText('QA controlled encryption failure')
  await expect(data(page, 'encryptedSyncQueue')).toBeEnabled()
  await expect(data(page, 'encryptedSyncQueue')).not.toHaveAttribute('aria-busy', 'true')
  await data(page, 'encryptedSyncQueue').click()
  await expect(data(page, 'encryptedSyncStatus')).toContainText('Latest encrypted backup saved')
  expect((await decrypt((await download(page))[0].envelope)).files['backup-order.txt']).toBe('OLD 中文😀\n')
})
test('ROOT-07: locking during encryption remains visibly locked after the original backup settles', { tag: '@gate' }, async ({ page }) => {
  await setup(page)
  await holdFirstEncryption(page)
  await data(page, 'encryptedSyncClose').click()
  await expect(data(page, 'encryptedSyncStatus')).toContainText('Locked. The in-memory recovery key was discarded')
  await page.evaluate(() => (window as any).__qaReleaseBackup())
  await expect(data(page, 'encryptedSyncQueue')).not.toHaveAttribute('aria-busy', 'true')
  await expect(data(page, 'encryptedSyncStatus')).toContainText('Locked. The in-memory recovery key was discarded')
  await expect(data(page, 'encryptedSyncQueue')).toBeDisabled()
  expect((await decrypt((await download(page))[0].envelope)).files['backup-order.txt']).toBe('OLD 中文😀\n')
})
