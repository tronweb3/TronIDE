import { test, expect } from '@playwright/test'
import { blockCompilerSources } from './helpers'

for (const [locale, message] of [
  ['en', 'The previous snapshot or workspace ownership changed; retry recovery safely. Reload before trying recovery again.'],
  ['zh-CN', '旧快照或工作区写入权限已发生变化，恢复操作已停止。请刷新页面后再尝试恢复。'],
  ['zh-TW', '舊快照或工作區寫入權限已變更，復原操作已停止。請重新整理頁面後再嘗試復原。']
]) {
  for (const fault of ['pointer-before', 'root-during']) {
    test(`QA250 snapshot rejection explains ${fault} and reload ${locale}`, { tag: '@gate' }, async ({ page }) => {
      await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
      await page.addScriptTag({ url: '/assets/js/browserfs.min.js' })
      const snapshot = await page.evaluate(() => new Promise<[string, string][]>((resolve, reject) => {
        const b = (window as any).BrowserFS
        b.getFileSystem({ fs: 'LocalStorage' }, (error: any, root: any) => {
          if (error) return reject(error)
          b.initialize(root); const fs = b.BFSRequire('fs')
          fs.mkdirSync('/.workspaces'); fs.mkdirSync('/.workspaces/reason-228')
          fs.writeFileSync('/.workspaces/reason-228/Retained.txt', 'Original snapshot bytes\r\n中文')
          resolve(Object.entries(localStorage))
        })
      }))
      await page.addInitScript(locale => {
        localStorage.setItem('tronide.locale', locale)
        Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined })
      }, locale)
      await blockCompilerSources(page); await page.goto('/', { waitUntil: 'domcontentloaded' })
      await page.locator('[data-id="workspaceRecoveryLegacy"]').click()
      await expect(page.locator('[data-id="workspaceRecoveryLegacyCancel"]')).toBeFocused()
      const beforeUrl = page.url()
      await page.evaluate(fault => {
        const w = window as any
        w.qa228Opened = 0
        const original = w.BrowserFS.getFileSystem.bind(w.BrowserFS)
        w.BrowserFS.getFileSystem = (config: any, done: any) => {
          w.qa228Opened++
          original(config, (error: any, root: any) => {
            if (fault === 'root-during') localStorage.setItem('/', 'qa228-isolated-root-changed-during-open')
            done(error, root)
          })
        }
        if (fault === 'pointer-before') localStorage.setItem('tronide_workspace_storage_state_v1', '{qa228 isolated pointer change}')
      }, fault)
      await page.locator('[data-id="workspaceRecoveryLegacyConfirm"]').click()
      await expect(page.locator('[data-id="workspaceRecoveryStatus"]')).toHaveText(message)
      const state = await page.evaluate(() => ({
        opened: (window as any).qa228Opened,
        writer: Boolean((window as any).tronideWorkspaceStorage),
        fs: Boolean((window as any).remixFileSystem),
        stored: Object.fromEntries(Object.entries(localStorage))
      }))
      expect(state.opened).toBe(fault === 'pointer-before' ? 0 : 1)
      expect(state.writer).toBe(false); expect(state.fs).toBe(false)
      for (const [key, value] of snapshot) {
        if (key === '/' && fault === 'root-during') continue
        expect(state.stored[key], 'retained snapshot key ' + key).toBe(value)
      }
      expect(page.url()).toBe(beforeUrl)
      await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toHaveCount(0)
      await expect(page.locator('[data-id="workspaceStorageRetry"]')).toBeEnabled()
      await expect(page.locator('[data-id="workspaceRecoveryLegacyConfirm"]')).toBeEnabled()
    })
  }
}
