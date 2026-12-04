/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { blockCompilerSources, gotoHome, ensureFilePanel, readSavedFile } from './helpers'
const key = 'tronide.workspace-operation-journal.v1'
for (const initial of ['zh-CN', 'zh-TW']) {
  test(`QA250 #265 native import conflict preserves parameterized recovery across reload ${initial} @gate`, async ({ page }) => {
    await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
    const name = '中文 {value}.txt'; const original = 'original source\r\n'; const late = 'independent later edit\r\n'
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(original) })
    await expect.poll(() => readSavedFile(page, name)).toBe(original)
    await page.locator('.homeIcon[role="button"]').click()
    const tools = async () => { const button = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await button.getAttribute('aria-expanded') !== 'true') await button.click() }
    await tools(); const workspace = await page.locator('#workspacesSelect').inputValue()
    const download = page.waitForEvent('download'); await page.locator('[data-id="landingProjectBundleExport"]').click(); await page.locator('#modal-footer-ok').click()
    const bytes = readFileSync((await (await download).path())!)
    const files = JSON.parse(bytes.toString()).source.files
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(initial)
    const upload = async () => {
      const chooser = page.waitForEvent('filechooser'); await page.locator('[data-id="landingProjectBundleImport"]').click()
      await (await chooser).setFiles({ name: 'parameterized.json', mimeType: 'application/json', buffer: bytes })
      await page.locator('[data-id="landingProjectBundleDestination"]').selectOption('active')
      await page.locator('[data-id="landingProjectBundleConflict"]').selectOption('replace')
    }
    await upload()
    // One isolated filesystem race after the product journal accepts staging.
    // No fake recovery record or fake translated Error is inserted.
    await page.evaluate(({ key, workspace, name, late }) => {
      const set = Storage.prototype.setItem; const w = window as any; w.qa265Injected = false
      Storage.prototype.setItem = function (storageKey, value) {
        set.call(this, storageKey, value)
        if (this === localStorage && storageKey === key && !w.qa265Injected && JSON.parse(value).at(-1)?.history.at(-1)?.stage === 'staging') {
          w.qa265Injected = true; w.remixFileSystem.writeFileSync('/.workspaces/' + workspace + '/' + name, late)
        }
      }
    }, { key, workspace, name, late })
    await page.locator('#modal-footer-ok').click()
    await expect.poll(() => page.evaluate(() => (window as any).qa265Injected)).toBe(true)
    await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText(initial === 'zh-CN' ? '项目导入失败' : '專案匯入失敗')
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('#workspacesSelect')).toHaveValue(workspace)
    for (const [path, content] of Object.entries(files)) expect(await readSavedFile(page, path)).toBe(path === name ? late : content)
    const review = async () => {
      await tools(); await page.locator('[data-id="landingWorkspaceRecoveryReview"]').click()
      const row = page.locator('[data-id="landingWorkspaceRecoveryEntry"]').filter({ hasText: workspace })
      await expect(row).toHaveCount(1)
      for (const [locale, expected] of [['en', `Import target changed after preview: ${name}. Start the import again.`], ['zh-CN', `导入目标在预览后发生变化：${name}。请重新开始导入。`], ['zh-TW', `匯入目標在預覽後發生變更：${name}。請重新開始匯入。`]]) {
        await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
        await expect(row).toContainText(expected); await expect(row).not.toContainText('原始诊断'); await expect(row).not.toContainText('原始診斷')
      }
      return row
    }
    await review(); await page.locator('#modal-footer-ok').click()
    await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page)
    expect(await readSavedFile(page, name)).toBe(late)
    const row = await review(); await row.locator('[data-id="landingWorkspaceRecoveryAcknowledge"]').click(); await expect(row).toHaveCount(0)
    await page.locator('#modal-footer-ok').click()
    expect(await readSavedFile(page, name)).toBe(late)
    await upload(); await page.locator('#modal-footer-ok').click()
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '[]').at(-1)?.state, key)).toBe('completed')
    for (const [path, content] of Object.entries(files)) expect(await readSavedFile(page, path)).toBe(content)
  })
}
