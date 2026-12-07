import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'

test('QA250 fresh startup checks are polite rather than interruptive alerts', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any
    w.qaStartupNoticeRoles = []
    const capture = (node: Node) => {
      if (!(node instanceof Element)) return
      const candidates = node.matches('[data-id="startupNoticesUnavailable"]') ? [node] : Array.from(node.querySelectorAll('[data-id="startupNoticesUnavailable"]'))
      for (const notice of candidates) w.qaStartupNoticeRoles.push(notice.getAttribute('role'))
    }
    new MutationObserver(changes => {
      for (const change of changes) {
        if (change.type === 'attributes') capture(change.target)
        else for (const node of change.addedNodes) capture(node)
      }
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['role'] })
  })
  await blockCompilerSources(page); await gotoHome(page)
  await expect(page.locator('[data-id="startupNoticesUnavailable"]')).toHaveCount(0)
  const observed = await page.evaluate(() => (window as any).qaStartupNoticeRoles)
  expect(observed.length).toBeGreaterThan(0)
  expect(observed.every((role: string) => role === 'status')).toBe(true)
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.mode)).toBe('indexeddb-mirror')
})
for (const [locale, choice, edit, warning, banner] of [
  ['zh-CN', '使用旧 LocalStorage 快照', '编辑旧快照', '旧快照可能不包含最新的 IndexedDB 改动。', '正在编辑旧 LocalStorage 快照'],
  ['zh-TW', '使用舊 LocalStorage 快照', '編輯舊快照', '舊快照可能不包含最新的 IndexedDB 變更。', '正在編輯舊 LocalStorage 快照']
]) {
  test(`QA250 recovery uses one previous-snapshot term throughout ${locale}`, { tag: '@gate' }, async ({ page }) => {
    await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
    await page.addScriptTag({ url: '/assets/js/browserfs.min.js' })
    await page.evaluate(() => new Promise<void>((resolve, reject) => {
      const b = (window as any).BrowserFS
      b.getFileSystem({ fs: 'LocalStorage' }, (error: any, root: any) => {
        if (error) return reject(error)
        b.initialize(root); const fs = b.BFSRequire('fs')
        fs.mkdirSync('/.workspaces'); fs.mkdirSync('/.workspaces/qa250-previous-term')
        fs.writeFileSync('/.workspaces/qa250-previous-term/Public.sol', 'contract Public {}')
        resolve()
      })
    }))
    await page.addInitScript(locale => {
      localStorage.setItem('tronide.locale', locale)
      Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined })
    }, locale)
    await blockCompilerSources(page); await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page.locator('[data-id="workspaceRecoveryLegacy"]')).toHaveText(choice)
    await page.locator('[data-id="workspaceRecoveryLegacy"]').click()
    await expect(page.locator('[data-id="workspaceRecoveryLegacyConfirm"]')).toHaveText(edit)
    await expect(page.locator('[data-id="workspaceRecoveryLegacyWarning"]')).toContainText(warning)
    await page.locator('[data-id="workspaceRecoveryLegacyConfirm"]').click()
    await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeAttached({ timeout: 30000 })
    await expect(page.locator('[data-id="workspaceStorageStatusMessage"]')).toContainText(banner)
    expect(await page.evaluate(() => (window as any).remixFileSystem.readFileSync('/.workspaces/qa250-previous-term/Public.sol', 'utf8'))).toBe('contract Public {}')
  })
}

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`QA250 runtime storage notices yield to first-run dialog at ${viewport.width}px`, { tag: '@gate' }, async ({ page }) => {
    await page.setViewportSize(viewport)
    await blockCompilerSources(page); await gotoHome(page)
    // Initial sample creation can replace the info notice with a save notice.
    // Reopen the existing isolated workspace with the introduction unacknowledged.
    await page.evaluate(async () => {
      await (window as any).tronideWorkspaceStorage.whenIdle()
      localStorage.removeItem('usageIntroductionModalOpened')
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    const intro = page.locator('.usage-introduction-modal .btns-wrapper button')
    const notice = page.locator('#tronide-workspace-storage-status[data-state="info"]')
    await expect(intro).toBeVisible()
    await expect(notice).toBeVisible()
    await expect(notice).toContainText('Workspaces are saved in this browser.')
    await intro.click({ timeout: 10000 })
    await expect(intro).toBeHidden()
    // A pass must not be obtained by waiting for the twelve-second expiry.
    await expect(notice).toBeVisible()
    const protect = page.locator('[data-id="workspaceStoragePersist"]')
    await expect(protect).toBeEnabled()
    // Hit-test the real control, without requesting browser permissions.
    await protect.click({ trial: true, timeout: 3000 })
  })
}
