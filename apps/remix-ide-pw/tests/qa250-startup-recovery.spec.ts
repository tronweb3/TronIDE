import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, dismissAnalyticsConsent, ensureFilePanel } from './helpers'
import fs from 'node:fs'
const JSZip = require('jszip')
const folder = '/.workspaces/qa250-startup'
const bytes = 'Previous snapshot bytes <img src=x> 测试\n'

async function seed (page: Page, mode: string, locale: string) {
  await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
  await page.addScriptTag({ url: '/assets/js/browserfs.min.js' })
  await page.evaluate(({ folder, bytes, locale }) => new Promise<void>((resolve, reject) => {
    const b = (window as any).BrowserFS
    b.getFileSystem({ fs: 'LocalStorage' }, (error: any, root: any) => {
      if (error) return reject(error)
      b.initialize(root); const files = b.BFSRequire('fs')
      files.mkdirSync('/.workspaces'); files.mkdirSync(folder); files.writeFileSync(folder + '/A.txt', bytes)
      localStorage.setItem('tronide.locale', locale)
      resolve()
    })
  }), { folder, bytes, locale })
  const original = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key === '/' || /^[a-f0-9-]{36}$/.test(key)).sort())
  await page.addInitScript(mode => {
    Object.defineProperty(window, 'indexedDB', mode === 'denied-getter'
      ? { configurable: true, get () { throw new DOMException('Synthetic denied IndexedDB access', 'SecurityError') } }
      : { configurable: true, value: mode === 'missing' ? undefined : {} })
  }, mode)
  await blockCompilerSources(page)
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  return original
}

for (const mode of ['missing', 'missing-open', 'denied-getter']) {
  test(`QA250 #229 ${mode} keeps read-only recovery and ZIP without an impossible fresh action`, async ({ page }, info) => {
    const original = await seed(page, mode, 'zh-CN')
    await expect(page.locator('#tronide-startup-recovery')).toBeVisible()
    await expect(page.locator('[data-id="workspaceRecoveryUnavailable"]')).toHaveText('IndexedDB 不可用。请恢复浏览器存储访问权限，或使用旧快照。')
    await expect(page.locator('[data-id="workspaceRecoveryFresh"]')).toBeDisabled()
    await expect(page.locator('[data-id="workspaceStorageRetry"]')).toBeEnabled()
    await expect(page.locator('[data-id="workspaceRecoveryLegacy"]')).toBeEnabled()
    await page.locator('[data-id="workspaceRecoveryInspect"]').click()
    await expect(page.locator('[data-id="workspaceRecoveryText"]')).toHaveText(bytes)
    expect(await page.locator('#tronide-startup-recovery img').count()).toBe(0)
    const downloading = page.waitForEvent('download')
    await page.locator('[data-id="workspaceRecoveryExport"]').click()
    const downloaded = await downloading; const zipPath = info.outputPath('snapshot.zip'); await downloaded.saveAs(zipPath)
    const zip = await JSZip.loadAsync(fs.readFileSync(zipPath), { checkCRC32: true })
    expect(await zip.file('.workspaces/qa250-startup/A.txt').async('string')).toBe(bytes)
    expect(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key === '/' || /^[a-f0-9-]{36}$/.test(key)).sort())).toEqual(original)
    expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  })
}

for (const width of [1280, 390]) {
  test(`QA250 #230 snapshot warning collapses by mouse and keyboard without losing bytes at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 })
    await seed(page, 'missing', width === 1280 ? 'zh-CN' : 'zh-TW')
    const open = async (first = false) => {
      await page.locator('[data-id="workspaceRecoveryLegacy"]').click()
      await page.locator('[data-id="workspaceRecoveryLegacyConfirm"]').click()
      await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeAttached({ timeout: 30000 })
      await dismissAnalyticsConsent(page)
      const intro = page.locator('.usage-introduction-modal .btns-wrapper button')
      if (first) { await expect(intro).toBeVisible(); await intro.click() }
    }
    await open(true)
    await ensureFilePanel(page)
    const details = page.locator('[data-id="workspaceSnapshotDetails"]')
    const summary = page.locator('[data-id="workspaceSnapshotSummary"]')
    const message = page.locator('[data-id="workspaceStorageStatusMessage"]')
    const notice = page.locator('#tronide-workspace-storage-status')
    await expect(details).toHaveAttribute('open', '')
    await expect(message).toBeVisible()
    const full = await notice.boundingBox(); expect(full).not.toBeNull()
    await page.screenshot({ path: info.outputPath('snapshot-expanded.png'), animations: 'disabled' })
    await summary.click(); await expect(details).not.toHaveAttribute('open', '')
    await expect(message).toBeHidden()
    const small = await notice.boundingBox(); expect(small).not.toBeNull()
    expect(small!.height).toBeLessThan(full!.height); expect(small!.height).toBeLessThanOrEqual(44)
    expect(small!.x + small!.width).toBeLessThanOrEqual(width)
    for (const [locale, label, warning] of [
      ['en', 'Previous snapshot — details', 'Newer IndexedDB changes may be missing.'],
      ['zh-CN', '旧快照：查看详情', '可能缺少较新的 IndexedDB 改动。'],
      ['zh-TW', '舊快照：檢視詳情', '可能缺少較新的 IndexedDB 變更。']
    ]) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      await expect(summary).toHaveText(label); await expect(details).not.toHaveAttribute('open', '')
      await expect(message).toContainText(warning)
    }
    await summary.focus(); await page.keyboard.press('Enter'); await expect(message).toBeVisible()
    await page.keyboard.press('Space'); await expect(message).toBeHidden()
    await page.screenshot({ path: info.outputPath('snapshot-collapsed.png'), animations: 'disabled' })
    expect(await page.evaluate(({ folder }) => {
      const w = window as any
      return { text: w.remixFileSystem.readFileSync(folder + '/A.txt', 'utf8'), mode: w.tronideWorkspaceStorage.mode, snapshot: w.tronideWorkspaceStorage.legacySnapshot }
    }, { folder })).toEqual({ text: bytes, mode: 'legacy-localstorage', snapshot: true })
    await page.reload({ waitUntil: 'domcontentloaded' }); await open()
    await expect(details).toHaveAttribute('open', '')
    expect(await page.evaluate(folder => (window as any).remixFileSystem.readFileSync(folder + '/A.txt', 'utf8'), folder)).toBe(bytes)
  })
}
