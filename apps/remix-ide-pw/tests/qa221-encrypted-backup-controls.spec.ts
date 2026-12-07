import { test, expect, Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { webcrypto } from 'node:crypto'
import { blockCompilerSources, gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, readSavedFile } from './helpers'

const phrase = 'qa221-disposable-encrypted-backup'
const key = 'tronide.encrypted-sync.outbox.v1'
const el = (page: Page, id: string) => page.locator(`[data-id="${id}"]`)
test.setTimeout(120000)

async function workspace (page: Page, name: string) {
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerCreateWorkspace"]').click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
}
async function panel (page: Page) {
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'encryptedSyncCard')
}
async function setup (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await workspace(page, 'qa221-encrypted-source')
  await el(page, 'fileExplorerFileUpload').setInputFiles({ name: 'backup.txt', mimeType: 'text/plain', buffer: Buffer.from('BACKUP 中文😀\n') })
  await expect.poll(() => readSavedFile(page, 'backup.txt')).toBe('BACKUP 中文😀\n')
  await panel(page)
  await el(page, 'encryptedSyncPassphrase').fill(phrase)
  await el(page, 'encryptedSyncUnlock').click()
  await expect(el(page, 'encryptedSyncStatus')).toContainText('Unlocked for this tab')
  await el(page, 'encryptedSyncQueue').click()
  await expect(el(page, 'encryptedSyncStatus')).toContainText('Latest encrypted backup saved')
}
async function saved (page: Page) {
  return page.evaluate(key => localStorage.getItem(key), key)
}
async function download (page: Page, direct = false) {
  const pending = page.waitForEvent('download')
  await el(page, direct ? 'encryptedSyncDirectDownload' : 'encryptedSyncDownload').click()
  return readFile((await (await pending).path())!, 'utf8')
}
async function decrypt (envelope: any) {
  const material = await webcrypto.subtle.importKey('raw', Buffer.from(phrase), 'PBKDF2', false, ['deriveKey'])
  const cryptoKey = await webcrypto.subtle.deriveKey({ name: 'PBKDF2', salt: Buffer.from(envelope.salt, 'base64'), iterations: envelope.iterations, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
  const plain = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(envelope.iv, 'base64') }, cryptoKey, Buffer.from(envelope.ciphertext, 'base64'))
  return JSON.parse(Buffer.from(plain).toString())
}
async function choose (page: Page, bytes: Buffer) {
  const chooser = page.waitForEvent('filechooser')
  await el(page, 'encryptedSyncRestore').click()
  await (await chooser).setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: bytes })
}

test('QA221 #11 @gate: full storage still allows a direct encrypted download and confirmed restore', async ({ page }, info) => {
  await setup(page)
  const before = await saved(page)
  // 4 MiB of valid source files exercises the original quota-sized workspace,
  // without exceeding the existing 400,000-character per-file export cap.
  await page.evaluate(async () => {
    const w = window as any
    for (let index = 0; index < 16; index++) w.remixFileSystem.writeFileSync(`/.workspaces/qa221-encrypted-source/large-${index}.txt`, 'x'.repeat(262144))
    await w.tronideWorkspaceStorage.whenIdle()
  })
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    ;(window as any).qa221RestoreStorage = () => { Storage.prototype.setItem = original }
    Storage.prototype.setItem = function () { throw new DOMException('QA full localStorage', 'QuotaExceededError') }
  })
  await el(page, 'encryptedSyncQueue').click()
  await expect(el(page, 'encryptedSyncStatus')).toContainText('nothing was queued')
  const bytes = await download(page, true)
  await expect(el(page, 'encryptedSyncStatus')).toContainText('without saving in browser storage')
  expect(await saved(page)).toBe(before)
  const entries = JSON.parse(bytes)
  expect(entries).toHaveLength(1)
  expect(entries[0].id).toMatch(/^sync-[a-f0-9]{32}$/)
  expect(bytes).not.toContain(phrase)
  expect(bytes).not.toContain('BACKUP 中文')
  const plain = await decrypt(entries[0].envelope)
  expect(plain.files['backup.txt']).toBe('BACKUP 中文😀\n')
  for (let index = 0; index < 16; index++) expect(plain.files[`large-${index}.txt`]).toBe('x'.repeat(262144))
  await writeFile(info.outputPath('direct-export.json'), bytes)
  await page.evaluate(() => (window as any).qa221RestoreStorage())
  await workspace(page, 'qa221-encrypted-target')
  await panel(page)
  await choose(page, Buffer.from(bytes))
  await expect(el(page, 'encryptedRestorePreview').or(el(page, 'encryptedRestorePassphrase'))).toBeVisible()
  if (await el(page, 'encryptedRestorePassphrase').isVisible()) {
    await el(page, 'encryptedRestorePassphrase').fill(phrase)
    await page.locator('#modal-footer-ok').click()
  }
  await expect(el(page, 'encryptedRestorePreview')).toBeVisible()
  expect(await readSavedFile(page, 'backup.txt')).toBe('')
  await page.locator('#modal-footer-cancel').click()
  expect(await readSavedFile(page, 'backup.txt')).toBe('')
  await choose(page, Buffer.from(bytes))
  await expect(el(page, 'encryptedRestorePreview').or(el(page, 'encryptedRestorePassphrase'))).toBeVisible()
  if (await el(page, 'encryptedRestorePassphrase').isVisible()) {
    await el(page, 'encryptedRestorePassphrase').fill(phrase)
    await page.locator('#modal-footer-ok').click()
  }
  await expect(el(page, 'encryptedRestorePreview')).toBeVisible()
  await page.locator('#modal-footer-ok').click()
  // The small first file is written before the remaining files. Await the
  // public completion result, not the first file, before asserting the batch.
  await expect(el(page, 'encryptedSyncStatus')).toHaveText('Restored 17 file(s); skipped 0 existing file(s).')
  const assertRestored = async () => {
    const result = await page.evaluate(() => {
      const fs = (window as any).remixFileSystem
      const base = '/.workspaces/qa221-encrypted-target/'
      return {
        small: fs.readFileSync(base + 'backup.txt', 'utf8'),
        large: Array.from({ length: 16 }, (_, index) => {
          const value = fs.readFileSync(base + `large-${index}.txt`, 'utf8')
          return { length: value.length, exact: value === 'x'.repeat(262144) }
        })
      }
    })
    expect(result.small).toBe('BACKUP 中文😀\n')
    expect(result.large).toEqual(Array.from({ length: 16 }, () => ({ length: 262144, exact: true })))
    expect(await saved(page)).toBe(before)
  }
  await assertRestored()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30000 })
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa221-encrypted-target')
  await assertRestored()
})

for (const [locale, fingerprint, confirmation, success] of [
  ['en', 'name fingerprints', 'Delete this encrypted backup?', 'Encrypted backup deleted.'],
  ['zh-CN', '名称指纹', '删除此加密备份？', '加密备份已删除'],
  ['zh-TW', '名稱指紋', '刪除此加密備份？', '加密備份已刪除']
]) {
  test(`QA221 #11/#12 @gate: ${locale} discloses identity limits and deletes one confirmed backup durably`, async ({ page }) => {
    await setup(page)
    await workspace(page, 'qa221-encrypted-second')
    await el(page, 'fileExplorerFileUpload').setInputFiles({ name: 'other.txt', mimeType: 'text/plain', buffer: Buffer.from('KEEP OTHER') })
    await panel(page)
    await el(page, 'encryptedSyncQueue').click()
    await expect(el(page, 'encryptedSyncStatus')).toContainText('Latest encrypted backup saved')
    const before = (await saved(page))!
    const original = JSON.parse(before)
    expect(original).toHaveLength(2)
    await page.locator('#headerInterfaceLanguage').selectOption(locale)
    await el(page, 'encryptedSyncBackups').locator('summary').click()
    await expect(el(page, 'encryptedSyncBackups')).toContainText(fingerprint)
    const bytes = await download(page)
    await choose(page, Buffer.from(bytes))
    await expect(el(page, 'encryptedRestoreEntry')).toBeVisible()
    await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText(fingerprint)
    await page.locator('#modal-footer-cancel').click()
    let message = ''
    page.once('dialog', async dialog => { message = dialog.message(); await dialog.dismiss() })
    await el(page, 'encryptedSyncDelete').first().click()
    expect(message).toContain(confirmation)
    expect(await saved(page)).toBe(before)
    page.once('dialog', dialog => dialog.accept())
    await el(page, 'encryptedSyncDelete').first().click()
    await expect(el(page, 'encryptedSyncStatus')).toContainText(success)
    await expect(el(page, 'encryptedSyncBackupRow')).toHaveCount(1)
    expect(JSON.parse((await saved(page))!)).toEqual([original[1]])
    expect(await readSavedFile(page, 'other.txt')).toBe('KEEP OTHER')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await panel(page)
    expect(JSON.parse((await saved(page))!)).toEqual([original[1]])
    expect(await readSavedFile(page, 'other.txt')).toBe('KEEP OTHER')
  })
}

for (const failure of ['write', 'stale']) {
  test(`QA221 #11 @gate: ${failure} deletion failure retains the backup and refresh enables a safe retry`, async ({ page }) => {
    await setup(page)
    await el(page, 'encryptedSyncBackups').locator('summary').click()
    await page.evaluate(({ key, failure }) => {
      if (failure === 'write') {
        const original = Storage.prototype.setItem
        ;(window as any).qa221RestoreStorage = () => { Storage.prototype.setItem = original }
        Storage.prototype.setItem = function (name, value) {
          if (name === key) throw new Error('QA deletion write refused')
          return original.call(this, name, value)
        }
      } else {
        const entries = JSON.parse(localStorage.getItem(key)!)
        entries[0].envelope.integrity += '-new-revision'
        localStorage.setItem(key, JSON.stringify(entries))
      }
    }, { key, failure })
    const before = await saved(page)
    page.once('dialog', dialog => dialog.accept())
    await el(page, 'encryptedSyncDelete').click()
    await expect(el(page, 'encryptedSyncStatus')).toContainText(failure === 'write' ? 'could not be removed' : 'This backup changed')
    await expect(el(page, 'encryptedSyncDelete')).toBeEnabled()
    expect(await saved(page)).toBe(before)
    if (failure === 'write') await page.evaluate(() => (window as any).qa221RestoreStorage())
    await el(page, 'encryptedSyncRefresh').click()
    page.once('dialog', dialog => dialog.accept())
    await el(page, 'encryptedSyncDelete').click()
    await expect(el(page, 'encryptedSyncBackupRow')).toHaveCount(0)
    expect(JSON.parse((await saved(page))!)).toEqual([])
    expect(await readSavedFile(page, 'backup.txt')).toBe('BACKUP 中文😀\n')
  })
}

test('QA221 #11 @gate: locking during direct encryption prevents a late download and permits retry', async ({ page }) => {
  await setup(page)
  const before = await saved(page)
  await page.evaluate(() => {
    const original = SubtleCrypto.prototype.encrypt
    ;(window as any).qa221RestoreEncrypt = () => { SubtleCrypto.prototype.encrypt = original }
    SubtleCrypto.prototype.encrypt = async function (...args) {
      const result = await original.apply(this, args as any)
      await new Promise<void>(resolve => { (window as any).qa221ReleaseEncrypt = resolve })
      return result
    }
  })
  let downloads = 0
  page.on('download', () => downloads++)
  await el(page, 'encryptedSyncDirectDownload').click()
  await expect.poll(() => page.evaluate(() => typeof (window as any).qa221ReleaseEncrypt)).toBe('function')
  await expect(el(page, 'encryptedSyncQueue')).toBeDisabled()
  await expect(el(page, 'encryptedSyncDirectDownload')).toBeDisabled()
  await el(page, 'encryptedSyncClose').click()
  await page.evaluate(() => { (window as any).qa221ReleaseEncrypt(); (window as any).qa221RestoreEncrypt() })
  await expect(el(page, 'encryptedSyncDirectDownload')).not.toHaveAttribute('aria-busy', 'true')
  expect(downloads).toBe(0)
  expect(await saved(page)).toBe(before)
  await el(page, 'encryptedSyncPassphrase').fill(phrase)
  await el(page, 'encryptedSyncUnlock').click()
  expect((await decrypt(JSON.parse(await download(page, true))[0].envelope)).files['backup.txt']).toBe('BACKUP 中文😀\n')
})

for (const size of [18874367, 18874368, 18874369]) {
  test(`QA221 #11: encrypted import file-size boundary ${size} bytes`, async ({ page }) => {
    await blockCompilerSources(page)
    await gotoHome(page)
    await panel(page)
    // Padding keeps valid JSON; no cryptographic validity is asserted. Within
    // the file boundary it must reach recovery input, not fail as oversized.
    const bytes = Buffer.alloc(size, ' ')
    bytes.write('[{"envelope":{}}]')
    await choose(page, bytes)
    if (size > 18874368) await expect(el(page, 'encryptedSyncStatus')).toContainText('Encrypted outbox file is too large.')
    else {
      await expect(el(page, 'encryptedRestorePassphrase')).toBeVisible()
      await page.locator('#modal-footer-cancel').click()
    }
  })
}
