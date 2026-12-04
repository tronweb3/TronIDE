import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel, getEditorText } from './helpers'
import fs from 'node:fs'
const JSZip = require('jszip')

for (const [locale, label] of [['en', 'Legacy file names'], ['zh-CN', '旧文件名称'], ['zh-TW', '舊檔案名稱']]) {
  test(`QA221 #7 @gate: ${locale} migrates literal backslashes without losing collisions or legacy bytes`, async ({ page }, info) => {
    test.setTimeout(90000)
    await blockCompilerSources(page)
    await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
    await page.addScriptTag({ url: '/assets/js/browserfs.min.js' })
    const legacyEntries = await page.evaluate(async locale => {
      // Isolated Playwright context only; the standalone page has no IDE writer.
      localStorage.clear()
      const bfs = (window as any).BrowserFS
      const legacy = await new Promise<any>((resolve, reject) => bfs.getFileSystem({ fs: 'LocalStorage' }, (error: Error, value: any) => error ? reject(error) : resolve(value)))
      bfs.initialize(legacy)
      const fs = bfs.BFSRequire('fs')
      const Buffer = bfs.BFSRequire('buffer').Buffer
      for (const folder of ['/.workspaces', '/.workspaces/legacy-names', '/.workspaces/legacy-names/dir\\name', '/.workspaces/legacy-names/empty\\folder']) fs.mkdirSync(folder)
      for (const [name, bytes] of Object.entries({ 'odd\\name.sol': 'renamed original', 'odd%5Cname.sol': 'literal encoded', 'odd%5Cname~recovered-1.sol': 'literal suffix' })) fs.writeFileSync('/.workspaces/legacy-names/' + name, bytes, 'utf8')
      fs.writeFileSync('/.workspaces/legacy-names/dir\\name/binary.dat', Buffer.from([0, 127, 128, 255]))
      const entries = Object.entries(localStorage)
      localStorage.setItem('tronide.locale', locale)
      return entries
    }, locale)
    await gotoHome(page)
    expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage?.mode)).toBe('indexeddb-mirror')
    const notice = page.locator('#tronide-migration-names')
    await expect(notice.locator('summary')).toContainText(label)
    await notice.locator('summary').click()
    await expect(notice.locator('[data-id="workspaceMigrationRenamedPaths"]')).toContainText('odd\\name.sol → .workspaces/legacy-names/odd%5Cname~recovered-2.sol')
    const inspect = () => page.evaluate(entries => {
      const w = window as any; const fs = w.remixFileSystem
      return {
        files: ['odd%5Cname~recovered-2.sol', 'odd%5Cname.sol', 'odd%5Cname~recovered-1.sol'].map(name => String(fs.readFileSync('/.workspaces/legacy-names/' + name, 'utf8'))),
        binary: Array.from(fs.readFileSync('/.workspaces/legacy-names/dir%5Cname/binary.dat')),
        empty: fs.readdirSync('/.workspaces/legacy-names/empty%5Cfolder'),
        report: w.tronideWorkspaceStorage.renamedPaths,
        originalUnchanged: entries.every(([key, value]) => localStorage.getItem(key) === value)
      }
    }, legacyEntries)
    const before = await inspect()
    expect(before.files).toEqual(['renamed original', 'literal encoded', 'literal suffix'])
    expect(before.binary).toEqual([0, 127, 128, 255])
    expect(before.empty).toEqual([])
    expect(before.report).toHaveLength(4)
    expect(before.originalUnchanged).toBe(true)
    await page.screenshot({ path: info.outputPath('migration-renames-' + locale + '.png') })
    await notice.locator('[data-id="workspaceMigrationNamesClose"]').click()
    await expect(notice).toHaveCount(0)
    if (locale === 'en') {
      await ensureFilePanel(page)
      await page.locator('#workspacesSelect').selectOption('legacy-names')
      await page.locator('[data-id="treeViewLitreeViewItemodd%5Cname~recovered-2.sol"]').click()
      await expect.poll(() => getEditorText(page)).toBe('renamed original')
      const menu = page.locator('[data-id="headerWorkspaceDropdown"]')
      if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click()
      const downloading = page.waitForEvent('download')
      await page.locator('[data-id="headerBackupWorkspace"]').click()
      const download = await downloading
      const archivePath = info.outputPath('migrated-workspace.zip')
      await download.saveAs(archivePath)
      const zip = await JSZip.loadAsync(fs.readFileSync(archivePath), { checkCRC32: true })
      expect(await zip.file('.workspaces/legacy-names/odd%5Cname~recovered-2.sol').async('string')).toBe('renamed original')
      expect(await zip.file('.workspaces/legacy-names/odd%5Cname.sol').async('string')).toBe('literal encoded')
      expect(Array.from(await zip.file('.workspaces/legacy-names/dir%5Cname/binary.dat').async('uint8array'))).toEqual([0, 127, 128, 255])
      await expect.poll(() => page.evaluate(() => (window as any).tronideWorkspaceStorage.shouldWarnBeforeUnload())).toBe(false)
    }
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor({ timeout: 30000 })
    await expect(page.locator('#tronide-migration-names summary')).toContainText(label)
    expect(await inspect()).toEqual(before)
  })
}
