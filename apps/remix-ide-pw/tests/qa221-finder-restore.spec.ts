import { test, expect, Page, FrameLocator } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'
const JSZip = require('jszip')

test.setTimeout(120000)

async function openRestore (page: Page, buffer: Buffer) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerRestoreWorkspace"]').click()
  const frame = page.frameLocator('#plugin-restorebackupzip')
  await frame.locator('#file-input').setInputFiles({ name: 'Finder.zip', mimeType: 'application/zip', buffer })
  return frame
}

async function importArchive (page: Page, frame: FrameLocator) {
  const state = { active: true }
  const grants = (async () => {
    while (state.active) {
      const remember = page.locator('#remember')
      if (await remember.isVisible() && !await remember.isChecked()) await remember.check()
      const allow = page.locator('#modal-footer-ok')
      if (await allow.isVisible()) await allow.click()
      await page.waitForTimeout(150)
    }
  })()
  try {
    await frame.locator('.importfile').click()
    await expect(frame.locator('#restore-status')).toContainText('Restore completed', { timeout: 30000 })
  } finally { state.active = false; await grants }
}

for (const layout of ['canonical', 'finder', 'wrapped']) {
  test(`QA221 #14 @gate: ${layout} ZIP restores exact Unicode and binary content through the public UI`, async ({ page }) => {
    const name = 'qa221-恢复-' + layout
    const prefix = layout === 'wrapped' ? 'Finder Export/' : ''
    const root = `${prefix}.workspaces/${name}/`
    const text = '\ufeffRESTORE 中文\n'
    const bytes = Buffer.from([0, 255, 128, 65, 10])
    const zip = new JSZip()
    zip.file(root + 'note.txt', text)
    zip.file(root + 'bytes.bin', bytes)
    zip.file(root + 'contracts/__MACOSX/keep.txt', 'USER FILE')
    zip.folder(root + '空目录')
    if (layout !== 'canonical') {
      zip.file(prefix + '__MACOSX/._note.txt', 'FINDER METADATA')
      zip.file(root + '.DS_Store', 'FINDER INDEX')
    }
    const frame = await openRestore(page, await zip.generateAsync({ type: 'nodebuffer' }))
    await expect(frame.locator('#restore-status')).toContainText('workspace(s) ready')
    if (layout !== 'canonical') await expect(frame.locator('#log-entry')).toContainText('Skipped Finder metadata:')
    await importArchive(page, frame)
    if (layout !== 'canonical') await expect(frame.locator('#log-entry')).toContainText(prefix + '__MACOSX/._note.txt')
    await expect(page.locator('#workspacesSelect')).toHaveValue(name)
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#workspacesSelect')).toHaveValue(name)
    const actual = await page.evaluate(name => {
      const fs = (window as any).remixFileSystem
      const root = `/.workspaces/${name}/`
      return {
        text: String(fs.readFileSync(root + 'note.txt', 'utf8')),
        binary: String(fs.readFileSync(root + 'bytes.bin', 'utf8')),
        userFile: String(fs.readFileSync(root + 'contracts/__MACOSX/keep.txt', 'utf8')),
        empty: fs.readdirSync(root + '空目录'),
        metadata: fs.existsSync(root + '.DS_Store'),
        wrapperWorkspace: fs.existsSync('/.workspaces/.workspaces')
      }
    }, name)
    expect(actual.text).toBe(text)
    expect(Buffer.from(actual.binary.split(';base64,')[1], 'base64')).toEqual(bytes)
    expect(actual.userFile).toBe('USER FILE')
    expect(actual.empty).toEqual([])
    expect(actual.metadata).toBe(false)
    expect(actual.wrapperWorkspace).toBe(false)
  })
}

test('QA221 #14 @gate: unsafe metadata rejects the archive before any import, then a valid file can be selected', async ({ page }) => {
  const invalid = new JSZip()
  invalid.file('.workspaces/qa221-rejected/keep.txt', 'SHOULD NOT WRITE')
  invalid.file('__MACOSX/../escape.txt', 'UNSAFE')
  const frame = await openRestore(page, await invalid.generateAsync({ type: 'nodebuffer' }))
  await expect(frame.locator('#restore-status')).toContainText('Cannot read backup zip:')
  await expect(frame.locator('.importfile')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('/.workspaces/qa221-rejected'))).toBe(false)
  const valid = new JSZip()
  valid.file('.workspaces/qa221-retry/ok.txt', 'RECOVERED')
  await frame.locator('#file-input').setInputFiles({ name: 'valid.zip', mimeType: 'application/zip', buffer: await valid.generateAsync({ type: 'nodebuffer' }) })
  await expect(frame.locator('#restore-status')).toContainText('workspace(s) ready')
  await importArchive(page, frame)
  expect(await page.evaluate(() => String((window as any).remixFileSystem.readFileSync('/.workspaces/qa221-retry/ok.txt', 'utf8')))).toBe('RECOVERED')
})
