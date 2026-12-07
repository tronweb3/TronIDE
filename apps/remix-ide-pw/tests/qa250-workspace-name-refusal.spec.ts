import { test, expect, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { blockCompilerSources, gotoHome, readSavedFile } from './helpers'

const key = 'tronide.workspace-operation-journal.v1'
async function tools (page: Page) {
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}
for (const [locale, name, message] of [
  ['en', "qa'bad", 'special characters are not allowed'], ['en', '\u200b', 'Workspace name cannot be blank.'],
  ['zh-CN', "qa'bad", '工作区名称不能包含特殊字符或路径分隔符。'], ['zh-CN', '\u200b', '工作区名称不能为空或仅包含空白字符。'],
  ['zh-TW', "qa'bad", '工作區名稱不能包含特殊字元或路徑分隔符號。'], ['zh-TW', '\u200b', '工作區名稱不能為空或僅包含空白字元。']
]) {
  test(`QA262 ${locale} ${JSON.stringify(name)} rejected project destination leaves files and recovery unchanged after reload @gate`, async ({ page }, info) => {
    await blockCompilerSources(page); await gotoHome(page); await tools(page)
    const current = await page.locator('#workspacesSelect').inputValue()
    const download = page.waitForEvent('download')
    await page.locator('[data-id="landingProjectBundleExport"]').click(); await page.locator('#modal-footer-ok').click()
    const bytes = readFileSync((await (await download).path())!)
    const files = JSON.parse(bytes.toString()).source.files
    const before = await page.evaluate(key => localStorage.getItem(key), key)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const upload = async (name: string) => {
      const chooser = page.waitForEvent('filechooser')
      await page.locator('[data-id="landingProjectBundleImport"]').click()
      await (await chooser).setFiles({ name: 'collision.json', mimeType: 'application/json', buffer: bytes })
      await expect(page.locator('[data-id="landingProjectBundleDestination"]')).toHaveValue('new-workspace')
      await page.locator('[data-id="landingProjectBundleWorkspaceName"]').fill(name)
      await page.locator('#modal-footer-ok').click()
    }
    await upload(name)
    const failure = page.locator('[data-id="modalDialogContainer"]')
    await expect(failure).toBeVisible()
    const error = await failure.textContent()
    await failure.locator('#modal-footer-ok').click()
    await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page); await tools(page)
    await expect(page.locator('#workspacesSelect')).toHaveValue(current)
    for (const path of Object.keys(files)) expect(await readSavedFile(page, path)).toBe(files[path])
    const after = await page.evaluate(key => localStorage.getItem(key), key)
    await info.attach('collision-evidence', { body: JSON.stringify({ current, error, before, after, sourcePaths: Object.keys(files), home: await page.locator('[data-id="landingWorkspaceStatus"]').textContent() }), contentType: 'application/json' })
    // Removing an empty reservation can serialize absent storage as []. Existing entries must be identical.
    expect(JSON.parse(after || '[]')).toEqual(JSON.parse(before || '[]'))
    expect(error).toContain(message)
    await expect(page.locator('[data-id="landingWorkspaceRecoveryReview"]')).not.toBeVisible()
    // A rejected duplicate must not poison the mutation lock or the next preview.
    const fresh = name.includes("'") ? 'qa262-valid-apostrophe' : 'qa262-valid-zero-width'
    await upload(fresh)
    await expect(page.locator('#workspacesSelect')).toHaveValue(fresh)
    await expect.poll(() => page.evaluate(({ key, fresh }) => JSON.parse(localStorage.getItem(key) || '[]').find((e: any) => e.workspace === fresh)?.state, { key, fresh })).toBe('completed')
    for (const path of Object.keys(files)) expect(await readSavedFile(page, path)).toBe(files[path])
  })
}
