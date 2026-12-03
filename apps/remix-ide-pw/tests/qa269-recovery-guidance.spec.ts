import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome, readSavedFile } from './helpers'
const key = 'tronide.workspace-operation-journal.v1'
for (const [locale, blocked, guidance] of [
  ['en', false, 'Do not delete existing files or workspaces based only on this record.'],
  ['zh-CN', false, '不要仅凭此记录删除已有文件或工作区。'],
  ['zh-TW', false, '不要僅憑此記錄刪除既有檔案或工作區。'],
  ['en', true, 'Do not delete existing files or workspaces based only on this record.']
] as const) {
  test(`QA269 ${locale} retained recovery blocked=${blocked} never advises deleting an unproven destination @gate`, async ({ page }, info) => {
    await blockCompilerSources(page); await gotoHome(page)
    const current = await page.locator('#workspacesSelect').inputValue()
    const path = 'contracts/1_Storage.sol'; const bytes = await readSavedFile(page, path)
    expect(bytes).toBeTruthy()
    const record = { schemaVersion: 1, id: 'qa269_retained_record', operation: 'import project', workspace: current, generation: null, paths: [path], summary: {}, state: blocked ? 'pending' : 'failed', stage: blocked ? 'started' : 'failed', history: [{ stage: 'started', at: 1 }, ...(blocked ? [] : [{ stage: 'failed', at: 2, error: 'workspace already exists', count: 0 }])], revision: 1, startedAt: 1, updatedAt: 2 }
    const unrelated = { ...record, id: 'qa269_unrelated_record', workspace: 'unrelated' }
    await page.evaluate(({ key, records }) => localStorage.setItem(key, JSON.stringify(records)), { key, records: [record, unrelated] })
    await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const tools = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await tools.getAttribute('aria-expanded') !== 'true') await tools.click()
    await page.locator('[data-id="landingWorkspaceRecoveryReview"]').click()
    const preview = page.locator('[data-id="landingWorkspaceRecoveryPreview"]')
    await expect(preview).toContainText(guidance)
    await expect(preview).not.toContainText(/remove the partial destination|删除不完整的目标工作区|刪除不完整的目的工作區/)
    if (blocked) {
      await page.evaluate(key => {
        const set = Storage.prototype.setItem
      ;(window as any).qa269AllowJournal = false
        Storage.prototype.setItem = function (name, value) {
          if (this === localStorage && name === key && !(window as any).qa269AllowJournal) throw new DOMException('synthetic full journal', 'QuotaExceededError')
          return set.call(this, name, value)
        }
      }, key)
    }
    const acknowledge = preview.locator('[data-id="landingWorkspaceRecoveryEntry"]').first().locator('[data-id="landingWorkspaceRecoveryAcknowledge"]')
    await acknowledge.click()
    if (blocked) {
      await expect(preview.locator('[data-id="landingWorkspaceRecoveryEntry"]').first().locator('[data-id="landingWorkspaceRecoveryError"]')).toContainText('The recovery journal could not be saved.')
      await expect(acknowledge).toBeEnabled()
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key)).toEqual([record, unrelated])
      expect(await readSavedFile(page, path)).toBe(bytes)
      await page.evaluate(() => { (window as any).qa269AllowJournal = true })
      await acknowledge.click()
    }
    await expect(preview.locator('[data-id="landingWorkspaceRecoveryEntry"]')).toHaveCount(1)
    await expect(preview.locator('[data-id="landingWorkspaceRecoveryEntry"]')).toContainText('unrelated')
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key)).toEqual([unrelated])
    expect(await readSavedFile(page, path)).toBe(bytes)
    await info.attach('recovery-guidance', { body: JSON.stringify({ locale, blocked, guidance, preservedPath: path, originalRecord: record, unrelated }), contentType: 'application/json' })
  })
}
