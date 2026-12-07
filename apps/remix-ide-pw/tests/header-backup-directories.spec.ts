import { test, expect, Page } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'
import fs from 'node:fs'
const JSZip = require('jszip')

async function emptyWorkspace (page: Page, name: string) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
  expect(await page.evaluate(name => (window as any).remixFileSystem.readdirSync(`/.workspaces/${name}`), name)).toEqual([])
}
async function restore (page: Page, archive: string, workspace: string) {
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerRestoreWorkspace"]').click()
  const plugin = page.frameLocator('#plugin-restorebackupzip')
  await plugin.locator('#file-input').setInputFiles(archive)
  let restoring = true
  const grant = (async () => {
    while (restoring) {
      const remember = page.locator('#remember')
      if (await remember.isVisible() && !await remember.isChecked()) await remember.check()
      const ok = page.locator('#modal-footer-ok')
      if (await ok.isVisible()) await ok.click()
      await page.waitForTimeout(200)
    }
  })()
  try {
    await plugin.locator('.importfile').click()
    await expect(plugin.locator('#restore-status')).toContainText('Restore completed', { timeout: 30000 })
  } finally { restoring = false; await grant }
  await expect(page.locator('#workspacesSelect')).toHaveValue(workspace)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('#workspacesSelect')).toHaveValue(workspace)
}

for (const empty of [false, true]) {
  test(`header ZIP restores ${empty ? 'a completely empty workspace' : 'nested empty Unicode folders alongside text and binary bytes'}`, { tag: '@gate' }, async ({ page }, testInfo) => {
    const name = empty ? 'header-empty' : 'header-folders'
    await emptyWorkspace(page, name)
    const text = '\ufeffUnicode 合同\n'
    const bytes = Buffer.from([0, 255, 128, 254, 65, 10])
    if (!empty) {
      await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles([
        { name: 'text.txt', mimeType: 'text/plain', buffer: Buffer.from(text) },
        { name: 'bytes.bin', mimeType: 'application/octet-stream', buffer: bytes }
      ])
      await expect(page.locator('[data-id="treeViewLitreeViewItembytes.bin"]')).toBeVisible()
      await page.getByRole('button', { name: 'Create New Folder', exact: true }).click()
      const input = page.locator('div.remixui_items[contenteditable="true"]')
      await input.fill('空目录/子目录')
      await input.press('Enter')
      await expect.poll(() => page.evaluate(name => (window as any).remixFileSystem.existsSync(`/.workspaces/${name}/空目录/子目录`), name)).toBe(true)
    }
    await page.locator('[data-id="headerWorkspaceDropdown"]').click()
    const downloading = page.waitForEvent('download')
    await page.locator('[data-id="headerBackupWorkspace"]').click()
    const downloaded = await downloading
    const file = testInfo.outputPath('header-directories.zip')
    await downloaded.saveAs(file)
    const zip = await JSZip.loadAsync(fs.readFileSync(file))
    expect(zip.files[`.workspaces/${name}/`]?.dir).toBe(true)
    if (empty) expect(Object.values(zip.files).filter((entry: any) => !entry.dir)).toHaveLength(0)
    if (!empty) {
      expect(zip.files[`.workspaces/${name}/空目录/子目录/`]?.dir).toBe(true)
      expect(await zip.file(`.workspaces/${name}/text.txt`).async('string')).toBe(text)
      expect(await zip.file(`.workspaces/${name}/bytes.bin`).async('nodebuffer')).toEqual(bytes)
    }
    await restore(page, file, `${name}1`)
    const actual = await page.evaluate(({ name, empty }) => {
      const fs = (window as any).remixFileSystem
      const base = `/.workspaces/${name}1`
      return empty ? { files: fs.readdirSync(base) } : {
        children: fs.readdirSync(`${base}/空目录/子目录`),
        text: String(fs.readFileSync(`${base}/text.txt`, 'utf8')),
        binary: String(fs.readFileSync(`${base}/bytes.bin`, 'utf8'))
      }
    }, { name, empty })
    // The IDE initializes its own .git metadata when the restored workspace
    // becomes active. It must not invent sample/user files in an empty restore.
    if (empty) expect(actual.files.filter((entry: string) => entry !== '.git')).toEqual([])
    else {
      expect(actual.children).toEqual([])
      expect(actual.text).toBe(text)
      expect(Buffer.from(actual.binary.split(';base64,')[1], 'base64')).toEqual(bytes)
    }
  })
}
