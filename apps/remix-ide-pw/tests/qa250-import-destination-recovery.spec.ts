/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { blockCompilerSources, gotoHome, ensureFilePanel, readSavedFile } from './helpers'
const key = 'tronide.workspace-operation-journal.v1'
const phases = [
  { phase: 'staging', locale: 'en', late: false },
  { phase: 'second file', locale: 'zh-CN', late: false },
  { phase: 'completed', locale: 'zh-TW', late: false },
  { phase: 'second file', locale: 'en', late: true }
]
for (const { phase, locale, late } of phases) {
  test(`QA250 #264/265 ${phase} ${locale} late=${late} restores selection and retains only recoverable data @gate`, async ({ page }, info) => {
    await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
    const sentinel = 'original Unicode source 中文 🌊\n'
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Keep.txt', mimeType: 'text/plain', buffer: Buffer.from(sentinel) })
    await expect.poll(() => readSavedFile(page, 'Keep.txt')).toBe(sentinel)
    await page.locator('.homeIcon[role="button"]').click()
    const tools = async () => { const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click() }
    await tools()
    const previous = await page.locator('#workspacesSelect').inputValue()
    const downloading = page.waitForEvent('download')
    await page.locator('[data-id="landingProjectBundleExport"]').click(); await page.locator('#modal-footer-ok').click()
    const bytes = readFileSync((await (await downloading).path())!); const files = JSON.parse(bytes.toString()).source.files
    const name = 'qa250-recovery-' + phase.replace(/ /g, '-') + (late ? '-late' : '')
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const upload = async (destination: string) => {
      const chooser = page.waitForEvent('filechooser'); await page.locator('[data-id="landingProjectBundleImport"]').click()
      await (await chooser).setFiles({ name: 'qa250-recovery.json', mimeType: 'application/json', buffer: bytes })
      await page.locator('[data-id="landingProjectBundleWorkspaceName"]').fill(destination)
    }
    await upload(name)
    await page.evaluate(({ key, name, phase, late }) => {
      const set = Storage.prototype.setItem; const w = window as any
      w.qa250Quota = { injected: false, destinationExisted: false }
      Storage.prototype.setItem = function (storageKey, value) {
        if (this === localStorage && storageKey === key && !w.qa250Quota.injected) {
          const entry = JSON.parse(value).find((e: any) => e.workspace === name)
          const event = entry?.history.at(-1)
          if (event && (event.stage === phase || (phase === 'second file' && event.stage === 'writing' && event.count === 2))) {
            const root = '/.workspaces/' + name
            w.qa250Quota = { injected: true, destinationExisted: w.remixFileSystem.existsSync(root) }
            if (late) w.remixFileSystem.writeFileSync(root + '/Late.txt', 'independent late edit')
            throw new DOMException('synthetic one-shot journal quota', 'QuotaExceededError')
          }
        }
        return set.call(this, storageKey, value)
      }
    }, { key, name, phase, late })
    await page.locator('#modal-footer-ok').click()
    await expect.poll(() => page.evaluate(() => (window as any).qa250Quota.injected)).toBe(true)
    expect(await page.evaluate(() => (window as any).qa250Quota.destinationExisted)).toBe(true)
    await expect(page.locator('#workspacesSelect')).toHaveValue(previous)
    const notices: string[] = []
    const dialog = page.locator('[data-id="modalDialogContainer"]')
    if (late) {
      await expect(dialog).toContainText('was retained for recovery')
      notices.push((await dialog.textContent())!); await dialog.locator('#modal-footer-ok').click()
    }
    await expect(dialog).toContainText(locale === 'en' ? 'The recovery journal could not be saved.' : locale === 'zh-CN' ? '无法保存恢复日志。' : '無法儲存復原日誌。')
    notices.push((await dialog.textContent())!)
    // A distinct keyboard acknowledgment is not a chained pointer gesture.
    await dialog.locator('#modal-footer-ok').press('Enter')
    await expect(dialog).toBeHidden()
    const destination = () => page.evaluate(name => {
      const fs = (window as any).remixFileSystem; const root = '/.workspaces/' + name
      return fs.existsSync(root) ? { entries: fs.readdirSync(root), late: fs.existsSync(root + '/Late.txt') ? fs.readFileSync(root + '/Late.txt', 'utf8') : null } : null
    }, name)
    if (late) expect(await destination()).toEqual({ entries: ['Late.txt'], late: 'independent late edit' })
    else expect(await destination()).toBe(null)
    for (const [path, text] of Object.entries(files)) expect(await readSavedFile(page, path)).toBe(text)
    await tools(); await page.locator('[data-id="landingWorkspaceRecoveryReview"]').click()
    const row = page.locator('[data-id="landingWorkspaceRecoveryEntry"]').filter({ hasText: name })
    await expect(row).toHaveCount(1)
    for (const [language, operation, failed] of [['en', 'Import project bundle', 'Recovery failed'], ['zh-CN', '导入项目交接包', '未完成'], ['zh-TW', '匯入專案交接包', '未完成']]) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(language)
      await expect(row).toContainText(operation); await expect(row).toContainText(failed)
      await expect(row).not.toContainText('synthetic one-shot journal quota')
    }
    await row.locator('[data-id="landingWorkspaceRecoveryAcknowledge"]').click()
    await expect(row).toHaveCount(0); await page.locator('#modal-footer-ok').click()
    if (late) expect(await destination()).toEqual({ entries: ['Late.txt'], late: 'independent late edit' })
    await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page); await tools()
    await expect(page.locator('#workspacesSelect')).toHaveValue(previous)
    for (const [path, text] of Object.entries(files)) expect(await readSavedFile(page, path)).toBe(text)
    if (late) {
      await page.evaluate(async name => (window as any).tronideWorkspaceStorage.prepareWorkspace(name), name)
      expect(await destination()).toEqual({ entries: ['Late.txt'], late: 'independent late edit' })
    } else expect(await destination()).toBe(null)
    await upload(name + '-retry'); await page.locator('#modal-footer-ok').click()
    await expect.poll(() => page.evaluate(({ key, name }) => JSON.parse(localStorage.getItem(key) || '[]').find((entry: any) => entry.workspace === name + '-retry')?.state, { key, name })).toBe('completed')
    for (const [path, text] of Object.entries(files)) expect(await readSavedFile(page, path)).toBe(text)
    await info.attach('native-import-recovery', { body: JSON.stringify({ phase, locale, late, previous, name, notices, sourcePaths: Object.keys(files) }), contentType: 'application/json' })
  })
}
