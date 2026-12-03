import { test, expect, Page, TestInfo } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'
import fs from 'node:fs'
const JSZip = require('jszip')

test.setTimeout(120000)

async function createBackup (page: Page, info: TestInfo, name: string, files: Record<string, Buffer>) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(Object.entries(files).map(([name, buffer]) => ({ name, mimeType: 'application/octet-stream', buffer })))
  await expect.poll(() => page.evaluate(name => (window as any).remixFileSystem.readdirSync(`/.workspaces/${name}`).length, name)).toBe(Object.keys(files).length)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  const downloading = page.waitForEvent('download')
  await page.locator('[data-id="headerBackupWorkspace"]').click()
  const downloaded = await downloading
  const path = info.outputPath('actual-header-backup.zip')
  await downloaded.saveAs(path)
  return { path, bytes: fs.readFileSync(path) }
}

async function restoreBackup (page: Page, path: string) {
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerRestoreWorkspace"]').click()
  const frame = page.frameLocator('#plugin-restorebackupzip')
  await frame.locator('#file-input').setInputFiles(path)
  await expect(frame.locator('#restore-status')).toContainText('workspace(s) ready')
  // This isolated context contains only synthetic files. Exercise the public
  // plugin bridge rather than calling a private restore helper directly.
  let restoring = true
  const grant = (async () => {
    while (restoring) {
      const remember = page.locator('#remember')
      if (await remember.isVisible() && !await remember.isChecked()) await remember.check()
      const allow = page.locator('#modal-footer-ok')
      if (await allow.isVisible()) await allow.click()
      await page.waitForTimeout(100)
    }
  })()
  try {
    await frame.locator('.importfile').click()
    await expect(frame.locator('#restore-status')).toContainText(/Restore completed|Restore incomplete|Restore failed/, { timeout: 30000 })
  } finally { restoring = false; await grant }
  return frame
}

test('CORE-08 @gate: text data URLs survive actual ZIP download, restore and reload alongside binary bytes', async ({ page }, info) => {
  const name = 'literal-backup'
  const literals = {
    'plain.txt': 'data:text/plain;base64,T1JJR0lOQUw=',
    'octet.txt': 'data:application/octet-stream;base64,VGV4dCBmaWxl',
    'invalid.txt': 'data:text/plain;base64,not base64!'
  }
  const binary = Buffer.from([0, 255, 128, 254, 65])
  const files = Object.fromEntries(Object.entries(literals).map(([path, text]) => [path, Buffer.from(text)]))
  const archive = await createBackup(page, info, name, { ...files, 'binary.bin': binary })
  const zip = await JSZip.loadAsync(archive.bytes, { checkCRC32: true })
  for (const [path, text] of Object.entries(literals)) expect(await zip.file(`.workspaces/${name}/${path}`).async('string')).toBe(text)
  expect(await zip.file(`.workspaces/${name}/binary.bin`).async('nodebuffer')).toEqual(binary)
  const frame = await restoreBackup(page, archive.path)
  await expect(frame.locator('#restore-status')).toContainText('Restore completed')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('#workspacesSelect')).toHaveValue(`${name}1`)
  const restored = await page.evaluate(({ name, paths }) => {
    const fs = (window as any).remixFileSystem
    return Object.fromEntries(paths.map(path => [path, String(fs.readFileSync(`/.workspaces/${name}1/${path}`, 'utf8'))]))
  }, { name, paths: [...Object.keys(literals), 'binary.bin'] })
  for (const [path, text] of Object.entries(literals)) expect(restored[path]).toBe(text)
  expect(Buffer.from(restored['binary.bin'].split(';base64,')[1], 'base64')).toEqual(binary)
})

test('CORE-09 @gate: a damaged ZIP entry is reported and never written, while intact files remain recoverable', async ({ page }, info) => {
  const name = 'crc-backup'
  const original = 'CRC_SENTINEL_ABCDEFGH'
  const archive = await createBackup(page, info, name, {
    'damaged.txt': Buffer.from(original), 'normal.txt': Buffer.from('NORMAL_CONTROL')
  })
  const bytes = Buffer.from(archive.bytes)
  const offset = bytes.indexOf(Buffer.from(original))
  expect(offset).toBeGreaterThan(-1)
  bytes[offset + 13] = 'Z'.charCodeAt(0)
  const damaged = info.outputPath('damaged-entry.zip')
  fs.writeFileSync(damaged, bytes)
  // Independent checksum oracle: the test changes only stored file bytes,
  // leaving the producer's CRC intact (as with a corrupted backup/download).
  await expect(JSZip.loadAsync(bytes, { checkCRC32: true })).rejects.toThrow(/CRC32/)
  const frame = await restoreBackup(page, damaged)
  await expect(frame.locator('#restore-status')).toContainText('Restore incomplete')
  await expect(frame.locator('#restore-status')).toContainText('1 failed')
  await expect(frame.locator('#log-entry')).toContainText('damaged.txt')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('#workspacesSelect')).toHaveValue(`${name}1`)
  const actual = await page.evaluate(async name => {
    const fs = (window as any).remixFileSystem
    const original = await new Promise<string>((resolve, reject) => fs.readFile(`/.workspaces/${name}/damaged.txt`, 'utf8', (error: Error | null, value: string) => error ? reject(error) : resolve(value)))
    return {
      original,
      damagedExists: fs.existsSync(`/.workspaces/${name}1/damaged.txt`),
      normal: String(fs.readFileSync(`/.workspaces/${name}1/normal.txt`, 'utf8'))
    }
  }, name)
  expect(actual).toEqual({ original, damagedExists: false, normal: 'NORMAL_CONTROL' })
})

test('CORE-09 @gate: CRC verification also accepts an intact DEFLATE archive', async ({ page }, info) => {
  const name = 'deflate-backup'
  const content = 'DEFLATE_NORMAL_CONTROL\n'.repeat(100)
  const archive = await createBackup(page, info, name, { 'normal.txt': Buffer.from(content) })
  const zip = await JSZip.loadAsync(archive.bytes, { checkCRC32: true })
  // Repack the actual downloaded producer output with the other common ZIP
  // compression method; the browser reader/permission bridge remain real.
  const compressed = info.outputPath('deflate.zip')
  fs.writeFileSync(compressed, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
  const frame = await restoreBackup(page, compressed)
  await expect(frame.locator('#restore-status')).toContainText('Restore completed')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('#workspacesSelect')).toHaveValue(`${name}1`)
  expect(await page.evaluate(name => String((window as any).remixFileSystem.readFileSync(`/.workspaces/${name}1/normal.txt`, 'utf8')), name)).toBe(content)
})
