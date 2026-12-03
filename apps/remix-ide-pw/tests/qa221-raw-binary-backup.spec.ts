import { test, expect, Page, TestInfo } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel } from './helpers'
import fs from 'node:fs'
const JSZip = require('jszip')
const vectors = {
  'raw.bin': [0, 127, 128, 255],
  'all-bytes.bin': Array.from({ length: 256 }, (_, i) => i),
  'bom.txt': Array.from(Buffer.from('\ufeff中文😀\ufffd\r\n')),
  'literal.txt': Array.from(Buffer.from('data:text/plain;base64,T1JJR0lOQUw=')),
  'empty.txt': [],
  'uploaded.bin': [0, 255, 1]
}
async function download (page: Page, info: TestInfo, entry: string, name: string) {
  const pending = page.waitForEvent('download')
  if (entry === 'header') {
    const menu = page.locator('[data-id="headerWorkspaceDropdown"]')
    if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click()
    await page.locator('[data-id="headerBackupWorkspace"]').click()
  } else {
    if (!await page.locator('[data-id="landingWorkspaceStatus"]').isVisible()) await page.locator('.homeIcon[role="button"]').click()
    const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
    await page.locator('[data-id="landingGitPrepare"]').click()
  }
  const downloaded = await pending
  const file = info.outputPath(name + '.zip')
  await downloaded.saveAs(file)
  return { path: file, zip: await JSZip.loadAsync(fs.readFileSync(file), { checkCRC32: true }) }
}
async function assertArchive (zip: any) {
  for (const [name, bytes] of Object.entries(vectors)) {
    expect(Array.from(await zip.file('.workspaces/qa221-raw-zip/' + name).async('uint8array')), name).toEqual(bytes)
  }
}
for (const entry of ['header', 'home']) {
  test(`QA221 raw binary @gate: ${entry} ZIP and fresh Restore retain bytes from actual IndexedDB files`, async ({ page, browser }, info) => {
    test.setTimeout(150000)
    await blockCompilerSources(page)
    await gotoHome(page)
    await page.locator('[data-id="headerWorkspaceDropdown"]').click()
    await page.locator('[data-id="headerCreateWorkspace"]').click()
    await page.locator('#workspaceCreateName').fill('qa221-raw-zip')
    await page.locator('#wsTemplateSelect').selectOption('empty')
    await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
    await expect(page.locator('#workspacesSelect')).toHaveValue('qa221-raw-zip')
    await page.evaluate(async vectors => {
      const w = window as any
      const Buffer = w.BrowserFS.BFSRequire('buffer').Buffer
      for (const [name, bytes] of Object.entries(vectors)) {
        const content = name === 'uploaded.bin' ? 'data:application/octet-stream;base64,AP8B' : Buffer.from(bytes)
        w.remixFileSystem.writeFileSync('/.workspaces/qa221-raw-zip/' + name, content)
      }
      await w.tronideWorkspaceStorage.whenIdle()
    }, vectors)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor({ timeout: 30000 })
    if (entry === 'header') {
      await ensureFilePanel(page)
      await page.locator('[data-id="treeViewLitreeViewItemraw.bin"]').click()
    }
    const archive = await download(page, info, entry, 'raw-producer-' + entry)
    await assertArchive(archive.zip)
    expect(await page.evaluate(() => Array.from((window as any).remixFileSystem.readFileSync('/.workspaces/qa221-raw-zip/raw.bin')))).toEqual(vectors['raw.bin'])
    const context = await browser.newContext({ baseURL: info.project.use.baseURL })
    try {
      const consumer = await context.newPage()
      await blockCompilerSources(consumer)
      await gotoHome(consumer)
      await consumer.locator('[data-id="headerWorkspaceDropdown"]').click()
      await consumer.locator('[data-id="headerRestoreWorkspace"]').click()
      const restore = consumer.frameLocator('#plugin-restorebackupzip')
      await restore.locator('#file-input').setInputFiles(archive.path)
      const restoreState = { active: true }
      const permission = (async () => {
        while (restoreState.active) {
          const remember = consumer.locator('#remember')
          if (await remember.isVisible() && !await remember.isChecked()) await remember.check()
          const allow = consumer.locator('#modal-footer-ok')
          if (await allow.isVisible()) await allow.click()
          await consumer.waitForTimeout(200)
        }
      })()
      try {
        await restore.locator('.importfile').click()
        await expect(restore.locator('#restore-status')).toContainText('Restore completed', { timeout: 30000 })
      } finally { restoreState.active = false; await permission }
      await expect(consumer.locator('#workspacesSelect')).toHaveValue('qa221-raw-zip')
      await consumer.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
      await consumer.reload({ waitUntil: 'domcontentloaded' })
      await consumer.locator('[data-id="headerWorkspaceDropdown"]').waitFor({ timeout: 30000 })
      // Restore intentionally wraps non-UTF8 content for the editor. A second
      // real ZIP validates logical bytes, not one preferred storage encoding.
      await assertArchive((await download(consumer, info, 'header', 'restored-' + entry)).zip)
    } finally { await context.close() }
  })
}
