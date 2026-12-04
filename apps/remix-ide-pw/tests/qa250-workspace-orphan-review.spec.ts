import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { blockCompilerSources, gotoHome, readSavedFile } from './helpers'
const key = 'tronide.workspace-operation-journal.v1'
for (const [locale, missing] of [['en', 'Destination workspace is missing.'], ['zh-CN', '目标工作区不存在。'], ['zh-TW', '目的工作區不存在。']]) {
  test('QA262 ' + locale + ' existing orphan recovery remains visible and frees only an explicitly acknowledged record before a real import', async ({ page }, info) => {
    test.setTimeout(120000)
    await blockCompilerSources(page); await gotoHome(page)
    const tools = async () => { const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click() }
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await tools(); const current = await page.locator('#workspacesSelect').inputValue()
    const download = page.waitForEvent('download'); await page.locator('[data-id="landingProjectBundleExport"]').click(); await page.locator('#modal-footer-ok').click()
    const bytes = readFileSync((await (await download).path())!); const files = JSON.parse(bytes.toString()).source.files
    const records = Array.from({ length: 32 }, (_, i) => ({ schemaVersion: 1, id: 'qa262-orphan-' + i, revision: i + 1, operation: 'import project bundle', workspace: i % 2 ? "qa'orphan" : '\u200b', generation: null, paths: ['contracts/1_Storage.sol'], state: 'failed', stage: 'failed', startedAt: 1, updatedAt: 2, history: [{ stage: 'failed', at: 2, count: 0, error: i % 2 ? 'special characters are not allowed' : 'Workspace name cannot be blank.' }] }))
    // Legacy journal entries only in a fresh synthetic browser context. These
    // are not proof that no files were written; never auto-acknowledge by text.
    await page.evaluate(({ key, records }) => localStorage.setItem(key, JSON.stringify(records)), { key, records })
    await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page); await tools()
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key)).toEqual(records)
    await expect(page.locator('[data-id="landingWorkspaceRecoveryReview"]')).toBeVisible()
    await page.locator('[data-id="landingWorkspaceRecoveryReview"]').click()
    const entries = page.locator('[data-id="landingWorkspaceRecoveryEntry"]'); await expect(entries).toHaveCount(32)
    await expect(entries.first()).toContainText(missing)
    await expect(entries.first()).toContainText(records[0].id)
    await entries.first().locator('[data-id="landingWorkspaceRecoveryAcknowledge"]').click()
    await expect(entries).toHaveCount(31)
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key)).toEqual(records.slice(1))
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('#workspacesSelect')).toHaveValue(current)
    for (const path of Object.keys(files)) expect(await readSavedFile(page, path)).toBe(files[path])
    const chooser = page.waitForEvent('filechooser'); await page.locator('[data-id="landingProjectBundleImport"]').click()
    await (await chooser).setFiles({ name: 'after-orphan-review.json', mimeType: 'application/json', buffer: bytes })
    await page.locator('[data-id="landingProjectBundleWorkspaceName"]').fill('qa262-after-review'); await page.locator('#modal-footer-ok').click()
    await expect(page.locator('#workspacesSelect')).toHaveValue('qa262-after-review')
    // Selecting the new workspace precedes its durable file imports.
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '[]').find((e: any) => e.workspace === 'qa262-after-review')?.state, key)).toBe('completed')
    for (const path of Object.keys(files)) expect(await readSavedFile(page, path)).toBe(files[path])
    const after = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key)
    expect(after.filter((e: any) => e.id.startsWith('qa262-orphan-'))).toEqual(records.slice(1))
    expect(after.find((e: any) => e.workspace === 'qa262-after-review')?.state).toBe('completed')
    await info.attach('explicit-orphan-review', { body: JSON.stringify({ before: records, after, sourcePaths: Object.keys(files) }), contentType: 'application/json' })
  })
}
