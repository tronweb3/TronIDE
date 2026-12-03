import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources, readSavedFile } from './helpers'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const JSZip = require('jszip')

for (const version of [false, true]) {
  for (const full of [false, true]) {
    test(`QA264 Restore ZIP settles explicit permission with native quota full=${full}, version=${version}`, { tag: '@gate' }, async ({ page }, info) => {
      test.setTimeout(60000)
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await blockCompilerSources(page); await gotoHome(page)
      await page.locator('[data-id="headerWorkspaceDropdown"]').click()
      await page.locator('[data-id="headerRestoreWorkspace"]').click()
      const frame = page.frameLocator('#plugin-restorebackupzip')
      const zip = new JSZip(); zip.file('.workspaces/qa264-restored/Proof.txt', 'QA264 restored exact bytes\r\n')
      await frame.locator('#file-input').setInputFiles({ name: 'qa264.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) })
      await expect(frame.locator('.importfile')).toBeEnabled()
      const quota = await page.evaluate(({ version, full }) => {
        localStorage.removeItem('plugins/permissions')
        if (version) localStorage.setItem('permissionVersion', '1')
        else localStorage.removeItem('permissionVersion')
        if (!full) return { full: false }
        let value = ''; let errorName = ''
        for (let size = 262144; size >= 1; size = Math.floor(size / 2)) {
          while (true) {
            try { localStorage.setItem('qa264-owned-capacity', value + 'x'.repeat(size)); value += 'x'.repeat(size) } catch (error) { errorName = (error as Error).name; break }
          }
        }
        let rejected = false
        try { localStorage.setItem('qa264-owned-probe', 'x') } catch (error) { rejected = (error as Error).name === 'QuotaExceededError' }
        return { full: true, filled: value.length, errorName, rejected }
      }, { version, full })
      if (full) { expect(quota.rejected).toBe(true); expect(quota.errorName).toBe('QuotaExceededError') }
      await frame.locator('.importfile').click()
      let approvals = 0
      const notices = new Set<string>()
      try {
        await expect.poll(async () => {
          for (const text of await page.locator('[data-shared="tooltipPopup"]').allTextContents()) notices.add(text)
          if (await page.locator('[data-id="permissionHandlerMessage"]').isVisible()) {
            await page.locator('#remember').check()
            await page.locator('#modal-footer-ok').click(); approvals++
          }
          return await frame.locator('#restore-status').textContent()
        }, { timeout: 15000, intervals: [150] }).toContain('Restore completed into qa264-restored: 1 entries imported.')
        expect(approvals).toBeGreaterThan(0)
        if (full) expect([...notices].join('\n')).toMatch(/Permission decision could not be saved/)
        expect(await readSavedFile(page, 'Proof.txt')).toBe('QA264 restored exact bytes\r\n')
        await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
        expect(await page.evaluate(() => String((window as any).remixFileSystem.readFileSync('/.workspaces/qa264-restored/Proof.txt', 'utf8')))).toBe('QA264 restored exact bytes\r\n')
      } finally {
        await info.attach('native-quota-permission', { body: JSON.stringify({ quota, version, approvals, notices: [...notices], errors }), contentType: 'application/json' })
      }
    })
  }
}
