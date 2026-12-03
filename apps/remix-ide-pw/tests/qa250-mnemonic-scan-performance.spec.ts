import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { blockCompilerSources, gotoHome, ensureFilePanel, readSavedFile } from './helpers'

for (const size of [100000, 300000]) {
  test(`QA250 #83 export ${size} bytes of repeated dictionary prose without blocking recovery checks`, async ({ page }, info) => {
    const publicText = 'zoo '.repeat(size / 4)
    const protectedText = publicText + '\nlegal winner thank year wave sausage worth useful legal winner thank yellow'
    await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id="workspaceCreate"]').click()
    await page.locator('#workspaceCreateName').fill('qa250-mnemonic')
    await page.locator('#wsTemplateSelect').selectOption('empty')
    await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
    await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-mnemonic')
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles([
      { name: 'README.md', mimeType: 'text/plain', buffer: Buffer.from(publicText) },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from(protectedText) }
    ])
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.locator('.homeIcon[role="button"]').click()
    const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    const started = Date.now()
    // A generous browser guard, not a promised production latency SLO.
    const [result] = await Promise.all([
      page.waitForEvent('download', { timeout: 5000 }),
      page.locator('[data-id="landingWorkspaceBundleExport"]').click()
    ])
    const elapsedMs = Date.now() - started
    const bundle = JSON.parse(await readFile((await result.path())!, 'utf8'))
    expect(bundle.files).toEqual({ 'README.md': publicText })
    await expect(page.locator('body')).toContainText('notes.txt: credential-shaped content')
    expect(await readSavedFile(page, 'notes.txt')).toBe(protectedText)
    await ensureFilePanel(page)
    await expect(page.locator('[data-id="fileExplorerFileUpload"]')).toBeAttached()
    await info.attach('export-timing-and-content', { body: JSON.stringify({ size, elapsedMs, keptBytes: publicText.length, excluded: ['notes.txt'] }), contentType: 'application/json' })
  })
}
