/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { blockCompilerSources, gotoHome, getEditorText } from './helpers'

const modal = (page: Page) => page.locator('[data-id="modalDialogContainer"]:visible')
async function settledDialog (page: Page) {
  const dialog = modal(page)
  await expect(dialog).toBeVisible()
  await expect.poll(() => dialog.evaluate(e => e.getAnimations({ subtree: true }).filter(a => a.pending || a.playState === 'running').length)).toBe(0)
  return dialog
}
async function tools (page: Page) {
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}
async function seed (page: Page, files: Record<string, string>) {
  await page.evaluate(async files => {
    const w = window as any; const fs = w.remixFileSystem; const root = '/.workspaces/qa283284'
    if (fs.existsSync(root)) throw Error('Fixture must not overwrite a workspace')
    fs.mkdirSync(root)
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(root + '/' + name, content)
    await w.tronideWorkspaceStorage.whenIdle()
  }, files)
  await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page)
  await page.locator('#workspacesSelect').selectOption('qa283284')
}
async function download (page: Page, kind: string) {
  const pending = page.waitForEvent('download')
  await page.locator(kind === 'portable' ? '[data-id="landingWorkspaceBundleExport"]' : '[data-id="landingProjectBundleExport"]').click()
  if (kind === 'project') await (await settledDialog(page)).locator('#modal-footer-ok').click()
  return JSON.parse(readFileSync((await (await pending).path())!, 'utf8'))
}

for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  for (const action of ['enter', 'click-ok']) {
    test(`QA283 ${locale} ArrowRight then ${action} releases Gist and URL navigation @gate`, async ({ page }, info) => {
      await blockCompilerSources(page); await gotoHome(page)
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      const a = 'a'.repeat(32); const b = 'b'.repeat(32); const requests: string[] = []
      await page.route('https://api.github.com/gists/**', async route => {
        const id = route.request().url().split('/').pop()!; requests.push(id)
        await route.fulfill({ json: { files: { 'QA283.txt': { content: 'remote ' + id, truncated: false } } } })
      })
      const read = (id = a) => page.evaluate(p => { try { return (window as any).remixFileSystem.readFileSync(p, 'utf8') } catch { return null } }, '/.workspaces/gist-sample/gist-' + id + '/QA283.txt')
      await page.evaluate(id => { location.hash = 'gist=' + id }, a)
      await expect.poll(() => read()).toBe('remote ' + a)
      // Successful imports keep their deep link. Leave it before importing the same Gist again.
      await page.evaluate(() => { location.hash = '' })
      await expect.poll(() => new URL(page.url()).hash).toBe('')
      // Gist import persists files without opening a tab. Seed only this
      // isolated fixture through the durable backend, then use the public UI.
      await page.evaluate(async p => { const w = window as any; w.remixFileSystem.writeFileSync(p, 'local edit'); await w.tronideWorkspaceStorage.whenIdle() }, '/.workspaces/gist-sample/gist-' + a + '/QA283.txt')
      await page.evaluate(id => { location.hash = 'gist=' + id }, a)
      const dialog = await settledDialog(page)
      await expect(dialog.locator('code')).toHaveText('gist-' + a + '/QA283.txt')
      await dialog.locator('#modal-body-id p').click()
      await page.keyboard.press('ArrowRight')
      await expect(dialog.locator('#modal-footer-cancel')).toHaveClass(/btn-dark/)
      if (action === 'enter') await page.keyboard.press('Enter')
      else await dialog.locator('#modal-footer-ok').click()
      await expect(modal(page)).toHaveCount(0)
      await expect.poll(() => read()).toBe(action === 'enter' ? 'local edit' : 'remote ' + a)
      await page.evaluate(id => { location.hash = 'gist=' + id }, b)
      await expect.poll(() => read(b)).toBe('remote ' + b)
      const url = 'https://raw.githubusercontent.com/qa283/fixture/main/Next.sol'
      await page.route(url, r => r.fulfill({ contentType: 'text/plain', body: '// next URL import' }))
      await page.evaluate(url => { location.hash = 'url=' + encodeURIComponent(url) }, url)
      await expect.poll(() => getEditorText(page)).toBe('// next URL import')
      expect(requests).toEqual([a, a, b])
      await info.attach('requests', { body: JSON.stringify(requests), contentType: 'application/json' })
    })
  }
  test(`QA250 #265 ${locale} cold Gist directory refusal is localized without bundle validation @gate`, async ({ page }) => {
    await blockCompilerSources(page); await gotoHome(page)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const id = 'c'.repeat(32); const path = '/.workspaces/gist-sample/gist-' + id + '/QA265.txt'
    await page.route('https://api.github.com/gists/**', r => r.fulfill({ json: { files: { 'QA265.txt': { content: 'remote source', truncated: false } } } }))
    await page.evaluate(id => { location.hash = 'gist=' + id }, id)
    await expect.poll(() => page.evaluate(path => { try { return (window as any).remixFileSystem.readFileSync(path, 'utf8') } catch { return null } }, path)).toBe('remote source')
    await page.evaluate(async path => {
      const w = window as any; w.remixFileSystem.unlinkSync(path); w.remixFileSystem.mkdirSync(path)
      await w.tronideWorkspaceStorage.whenIdle()
    }, path)
    // Reload directly into Gist import: no export, bundle preview, or recovery
    // page is visited to preload the import-refusal translations.
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(modal(page)).toContainText({ en: 'Import target is not a file: ', 'zh-CN': '导入目标不是文件：', 'zh-TW': '匯入目標不是檔案：' }[locale]!)
    await expect(modal(page)).toContainText('gist-' + id + '/QA265.txt')
    expect(await page.evaluate(path => (window as any).remixFileSystem.statSync(path).isDirectory(), path)).toBe(true)
  })
  for (const kind of ['portable', 'project']) {
    test(`QA284 ${locale} ${kind} downloads valid boundary files and names oversize omission @gate`, async ({ page }) => {
      await blockCompilerSources(page); await gotoHome(page)
      const files = { 'below.txt': 'x'.repeat(399999), 'at.txt': 'y'.repeat(400000), 'big.txt': 'z'.repeat(400001), 'normal.sol': 'contract Normal {}' }
      await seed(page, files); await tools(page)
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      const bundle = await download(page, kind)
      expect(kind === 'portable' ? bundle.files : bundle.source.files).toEqual({ 'below.txt': files['below.txt'], 'at.txt': files['at.txt'], 'normal.sol': files['normal.sol'] })
      const notice = page.locator('[data-shared="tooltipPopup"]').last()
      await expect(notice).toContainText('big.txt')
      await expect(notice).toContainText({ en: 'exceeds the 400000-character limit', 'zh-CN': '超过 400000 字符上限', 'zh-TW': '超過 400000 字元上限' }[locale]!)
      expect(await page.evaluate(() => (window as any).remixFileSystem.readFileSync('/.workspaces/qa283284/big.txt', 'utf8'))).toBe(files['big.txt'])
      if (kind === 'project') expect(bundle.manifest.completeness).toBe('incomplete')
    })
  }
  for (const kind of ['changed', 'directory']) {
    test(`QA250 #265 ${locale} actual ${kind} portable import refusal is localized and preserves files @gate`, async ({ page }) => {
      await blockCompilerSources(page); await gotoHome(page)
      await seed(page, { 'A.txt': 'original', 'B.txt': 'untouched' }); await tools(page)
      const bundle = await download(page, 'portable')
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      const chooser = page.waitForEvent('filechooser'); await page.locator('[data-id="landingWorkspaceBundleImport"]').click()
      await (await chooser).setFiles({ name: 'qa265.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bundle)) })
      await page.locator('[data-id="landingWorkspaceBundleConflict"]').selectOption('replace')
      await page.evaluate(kind => {
        const fs = (window as any).remixFileSystem; const p = '/.workspaces/qa283284/A.txt'
        if (kind === 'directory') { fs.unlinkSync(p); fs.mkdirSync(p) } else fs.writeFileSync(p, 'later edit')
      }, kind)
      await (await settledDialog(page)).locator('#modal-footer-ok').click()
      const expected = kind === 'changed'
        ? { en: 'Import target changed after preview: A.txt. No files were imported.', 'zh-CN': '导入目标在预览后发生变化：A.txt。未导入任何文件。', 'zh-TW': '匯入目標在預覽後發生變更：A.txt。未匯入任何檔案。' }
        : { en: 'Import target is not a file: A.txt', 'zh-CN': '导入目标不是文件：A.txt', 'zh-TW': '匯入目標不是檔案：A.txt' }
      await expect(modal(page)).toContainText(expected[locale]!)
      for (const l of ['en', 'zh-CN', 'zh-TW']) {
        // Header language is outside the modal focus trap. Dispatch the native
        // select change to test live descriptor rendering without closing it.
        await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(l)
        await expect(modal(page)).toContainText(expected[l]!)
      }
      expect(await page.evaluate(() => (window as any).remixFileSystem.readFileSync('/.workspaces/qa283284/B.txt', 'utf8'))).toBe('untouched')
    })
  }
}
