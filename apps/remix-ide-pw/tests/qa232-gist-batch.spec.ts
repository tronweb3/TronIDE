/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources, readSavedFile } from './helpers'

const labels = {
  en: { replace: 'Replace existing files', error: 'Gist load error', restored: 'All accepted file changes were restored', partial: 'could not be safely restored' },
  'zh-CN': { replace: '替换已有文件', error: 'Gist 加载失败', restored: '已恢复所有已写入的文件更改', partial: '以下路径无法安全恢复' },
  'zh-TW': { replace: '取代既有檔案', error: 'Gist 載入失敗', restored: '已還原所有已寫入的檔案變更', partial: '以下路徑無法安全還原' }
}

for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
  for (const preserveWritten of [false, true]) {
    test(`@gate QA232 ${locale} Gist interruption rolls back accepted files and preserves later edits (${preserveWritten ? 'changed first file' : 'changed later file'})`, async ({ page }, info) => {
      const copy = labels[locale]
      const id = 'bb112233445566778899aabbccddeeff0'
      const root = 'gist-' + id + '/'
      let revision = 'original'
      await blockCompilerSources(page)
      await page.route('https://api.github.com/gists/' + id, route => route.fulfill({
        json: {
          files: {
            'A.txt': { content: revision + ' A', truncated: false },
            'B.txt': { content: revision + ' B', truncated: false }
          }
        }
      }))
      await gotoHome(page)
      await page.locator('[data-id=headerInterfaceLanguage]').selectOption(locale)
      await page.goto('/#gist=' + id)
      await expect.poll(() => readSavedFile(page, root + 'A.txt')).toBe('original A')
      await expect.poll(() => readSavedFile(page, root + 'B.txt')).toBe('original B')
      revision = 'imported'
      await gotoHome(page)
      await page.goto('/#gist=' + id)
      const dialog = page.getByRole('dialog').filter({ hasText: copy.replace })
      await expect(dialog).toBeVisible()
      await page.evaluate(({ root, preserveWritten }) => {
        const fs = (window as any).remixFileSystem
        const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
        const path = '.workspaces/' + workspace + '/' + root
        const write = fs.writeFileSync.bind(fs)
        let injected = false
        ;(window as any).__qaGistWrites = []
        fs.writeFileSync = (target: string, content: any, ...args: any[]) => {
          ;(window as any).__qaGistWrites.push({ target, content: String(content), expected: path + 'A.txt' })
          const result = write(target, content, ...args)
          if (!injected && target === path + 'A.txt' && String(content) === 'imported A') {
            injected = true
            // Deterministic user-write boundary during the actual IndexedDB batch;
            // do not replace FileManager, its CAS writer, or rollback implementation.
            write(path + 'B.txt', 'later human B')
            if (preserveWritten) write(path + 'A.txt', 'later human A')
          }
          return result
        }
      }, { root, preserveWritten })
      await dialog.locator('#modal-footer-ok').click()
      await info.attach('actual-storage-writes', { body: JSON.stringify(await page.evaluate(() => (window as any).__qaGistWrites)), contentType: 'application/json' })
      const error = page.getByRole('dialog').filter({ hasText: copy.error })
      await expect(error).toBeVisible()
      await expect(error).toContainText(preserveWritten ? copy.partial : copy.restored)
      if (preserveWritten) await expect(error).toContainText(root + 'A.txt')
      expect(await readSavedFile(page, root + 'A.txt')).toBe(preserveWritten ? 'later human A' : 'original A')
      expect(await readSavedFile(page, root + 'B.txt')).toBe('later human B')
      await page.screenshot({ path: info.outputPath('gist-interrupted.png') })
      await error.locator('#modal-footer-ok').click()
      // A failed import must not leave its lock or loaded identity behind.
      await gotoHome(page)
      await page.goto('/#gist=' + id)
      const retry = page.getByRole('dialog').filter({ hasText: copy.replace })
      await expect(retry).toBeVisible()
      await retry.locator('#modal-footer-ok').click()
      await expect.poll(() => readSavedFile(page, root + 'A.txt')).toBe('imported A')
      await expect.poll(() => readSavedFile(page, root + 'B.txt')).toBe('imported B')
    })
  }
}

test('@gate QA232 Gist downloads recovery before any file write and retries in the same page', async ({ page }) => {
  const id = 'cc112233445566778899aabbccddeeff0'
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.evaluate(() => { (window as any).__qaGistPage = 'same-page' })
  let downloads = 0
  await page.route(/tron-project-bundle-layer-storage[^/]*\.js(?:\?|$)/, route => {
    downloads++
    return downloads === 1 ? route.abort('failed') : route.continue()
  })
  await page.route('https://api.github.com/gists/' + id, route => route.fulfill({ json: { files: { 'A.txt': { content: 'recovered A', truncated: false } } } }))
  await page.goto('/#gist=' + id)
  const error = page.getByRole('dialog').filter({ hasText: 'Gist load error' })
  await expect(error).toBeVisible()
  expect(downloads).toBe(1)
  expect(await readSavedFile(page, 'gist-' + id + '/A.txt')).toBe('')
  await error.locator('#modal-footer-ok').click()
  await page.goto('/#')
  await page.goto('/#gist=' + id)
  await expect.poll(() => readSavedFile(page, 'gist-' + id + '/A.txt')).toBe('recovered A')
  expect(downloads).toBe(2)
  expect(await page.evaluate(() => (window as any).__qaGistPage)).toBe('same-page')
})
