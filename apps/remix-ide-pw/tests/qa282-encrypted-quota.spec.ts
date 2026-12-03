import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, readSavedFile } from './helpers'
import { createSyncEnvelope } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'
import { createWorkspaceBundle } from '../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js'

const phrase = 'synthetic QA282 recovery phrase'
const files = { 'QA282_A.txt': 'first exact bytes 中文😀\n', 'QA282_B.txt': 'second exact bytes 繁體\n' }
const keep = 'pre-existing bytes must survive quota and retry\n'
const copy: Record<string, string> = {
  en: 'Workspace import failed; all accepted file changes were rolled back. Browser storage is full. The recovery journal could not be saved. Free browser storage space and try again; back up important work before removing data.',
  'zh-CN': '工作区导入失败，所有已接受的文件更改均已回滚。 浏览器存储空间已满，无法保存恢复日志。请释放浏览器存储空间后重试；删除数据前请备份重要工作。',
  'zh-TW': '工作區匯入失敗，所有已接受的檔案變更均已還原。 瀏覽器儲存空間已滿，無法儲存復原日誌。請釋放瀏覽器儲存空間後重試；刪除資料前請備份重要工作。'
}
async function restore (page: Page, bytes: Buffer, phase?: string) {
  const picker = page.waitForEvent('filechooser')
  await page.locator('[data-id="encryptedSyncRestore"]').click()
  await (await picker).setFiles({ name: 'qa282-backup.json', mimeType: 'application/json', buffer: bytes })
  await page.locator('[data-id="encryptedRestorePassphrase"]').fill(phrase)
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="encryptedRestorePreview"]')).toBeVisible()
  if (phase) await page.evaluate(phase => { sessionStorage.setItem('qa282-phase', phase); sessionStorage.setItem('qa282-error-type', phase === 'non-quota' ? 'ordinary' : 'quota'); sessionStorage.setItem('qa282-full', 'yes') }, phase)
  await page.locator('#modal-footer-ok').click()
}
for (const phase of ['second file', 'completed', 'non-quota']) {
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    test(`QA282 encrypted restore ${phase === 'non-quota' ? '' : 'quota '}${phase} ${locale} retains cause, locale reactivity and safe retry @gate`, async ({ page }, info) => {
      await page.addInitScript(() => {
        const set = Storage.prototype.setItem
        Storage.prototype.setItem = function (key: string, value: string) {
          if (this === localStorage && key === 'tronide.workspace-operation-journal.v1' && sessionStorage.getItem('qa282-full') === 'yes') {
            const phase = sessionStorage.getItem('qa282-phase')
            const event = JSON.parse(value).at(-1)?.history.at(-1)
            if (phase === 'blocked' || event?.stage === phase || ((phase === 'second file' || phase === 'non-quota') && event?.stage === 'writing' && event.count === 2)) {
              if (phase !== 'blocked') sessionStorage.setItem('qa282-fired', JSON.stringify(event))
              sessionStorage.setItem('qa282-phase', 'blocked')
              if (sessionStorage.getItem('qa282-error-type') === 'ordinary') throw new Error('synthetic QA250 non-quota journal detail')
              throw new DOMException('synthetic QA282 quota detail', 'QuotaExceededError')
            }
          }
          return set.call(this, key, value)
        }
      })
      await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
      await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Keep282.txt', mimeType: 'text/plain', buffer: Buffer.from(keep) })
      await expect.poll(() => readSavedFile(page, 'Keep282.txt')).toBe(keep)
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
      const envelope = await createSyncEnvelope(createWorkspaceBundle({ workspaceName: 'qa282-source', files }), { passphrase: phrase })
      const bytes = Buffer.from(JSON.stringify([{ envelope }]))
      await restore(page, bytes, phase)
      const status = page.locator('[data-id="encryptedSyncStatus"]')
      const ordinaryCopy: Record<string, string> = { en: 'Workspace import failed; all accepted file changes were rolled back.', 'zh-CN': '工作区导入失败，所有已接受的文件更改均已回滚。', 'zh-TW': '工作區匯入失敗，所有已接受的檔案變更均已還原。' }
      const message = (language: string) => phase === 'non-quota' ? ordinaryCopy[language] : copy[language]
      await expect(status).toHaveText(message(locale))
      const fired = await page.evaluate(() => JSON.parse(sessionStorage.getItem('qa282-fired') || 'null'))
      expect(fired?.stage).toBe(phase === 'completed' ? 'completed' : 'writing')
      if (phase !== 'completed') expect(fired.count).toBe(2)
      for (const file of Object.keys(files)) expect(await readSavedFile(page, file)).toBe('')
      expect(await readSavedFile(page, 'Keep282.txt')).toBe(keep)
      for (const next of ['en', 'zh-CN', 'zh-TW', locale]) {
        await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(next)
        await expect(status).toHaveText(message(next))
      }
      await info.attach('quota-phase-and-status', { body: JSON.stringify({ phase, locale, fired, status: await status.textContent(), walletScope: 'not used', layer: 'real encrypted file / preview / import / rollback; injected journal ' + (phase === 'non-quota' ? 'Error' : 'QuotaExceededError') + ' only' }), contentType: 'application/json' })
      await page.evaluate(() => sessionStorage.removeItem('qa282-full'))
      await restore(page, bytes)
      for (const [file, content] of Object.entries(files)) await expect.poll(() => readSavedFile(page, file)).toBe(content)
      await expect(status).toHaveClass(/text-success/)
      expect(await readSavedFile(page, 'Keep282.txt')).toBe(keep)
      await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page)
      for (const [file, content] of Object.entries(files)) expect(await readSavedFile(page, file)).toBe(content)
      expect(await readSavedFile(page, 'Keep282.txt')).toBe(keep)
    })
  }
}
