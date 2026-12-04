import { test, expect, Page } from '@playwright/test'
import { dismissWelcomeModal } from './helpers'
import * as path from 'path'
import * as fs from 'fs'
import * as crypto from 'crypto'
const JSZip = require('jszip')

// TC-WS-003 / TC-WS-004: workspace backup must preserve unicode/space file names
// (no mojibake, no lost files) and binary file bytes (not text-mangled).

const tmpDir = path.resolve(__dirname, '../../../tmp')

async function createWorkspace (page: Page, name: string) {
  await page.goto('/')
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
  await page.locator('[data-id="workspaceCreate"]').click()
  const input = page.locator('input[data-id="modalDialogCustomPromptTextCreate"]')
  await input.waitFor({ state: 'visible', timeout: 5000 })
  await input.fill(name)
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue(name, { timeout: 15_000 })
}

async function uploadFile (page: Page, filePath: string) {
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(filePath)
  // Accept any "overwrite?" confirmation if one appears.
  const ok = page.locator('#modal-footer-ok')
  if (await ok.isVisible().catch(() => false)) await ok.click()
}

async function exportBackupZip (page: Page, destPath: string) {
  // No editor tab is open after upload, so the Home landing (which hosts the
  // backup action) is visible.
  await page.locator('[data-id="landingAdvancedToolsToggle"]').click()
  await page.locator('[data-id="landingGitWorkflowPanel"]').waitFor({ state: 'visible', timeout: 5000 })
  const downloadPromise = page.waitForEvent('download')
  await page.locator('[data-id="landingGitPrepare"]').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/^tronideBackup-.+-\d{8}T\d{9}Z\.zip$/)
  await download.saveAs(destPath)
  expect(fs.existsSync(destPath)).toBe(true)
}

async function openRestoreArchive (page: Page, zipPath: string) {
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  const search = page.locator('[data-id="pluginManagerComponentSearchInput"]')
  await search.waitFor({ state: 'visible', timeout: 5000 })
  await search.fill('restorebackupzip')
  const activate = page.locator('[data-id="pluginManagerComponentActivateButtonrestorebackupzip"]')
  await activate.waitFor({ state: 'visible', timeout: 5000 })
  await activate.click()

  const iframeEl = page.locator('iframe#plugin-restorebackupzip')
  await iframeEl.waitFor({ state: 'visible', timeout: 10_000 })
  const iframe = page.frameLocator('iframe#plugin-restorebackupzip')
  await iframe.locator('#file-input').setInputFiles(zipPath)
  const importBtn = iframe.locator('.importfile')
  await importBtn.waitFor({ state: 'visible', timeout: 10_000 })
  return { iframe, importBtn }
}

async function acceptPermissionsUntil (page: Page, method: string) {
  const message = page.locator('[data-id="permissionHandlerMessage"]')
  for (let attempt = 0; attempt < 10; attempt++) {
    await message.waitFor({ state: 'visible', timeout: 10_000 })
    const text = await message.textContent() || ''
    if (text.includes(`"${method}"`)) return

    const remember = page.locator('#remember')
    if (await remember.isVisible() && !await remember.isChecked()) await remember.check()
    await page.locator('#modal-footer-ok').click()
    await page.waitForFunction((previous) => {
      const current = document.querySelector('[data-id="permissionHandlerMessage"]')
      return !current || current.textContent !== previous
    }, text, { timeout: 10_000 })
  }
  throw new Error(`Permission prompt for ${method} did not appear`)
}

async function restoreBackupZip (page: Page, zipPath: string, expectInLog: string, maxWriteFilePrompts = Infinity) {
  const { iframe, importBtn } = await openRestoreArchive(page, zipPath)

  // Accept permission/confirm modals in the parent while importing.
  let importing = true
  let writeFilePermissionAccepts = 0
  const clicker = (async () => {
    while (true) {
      if (!importing) break
      try {
        const remember = page.locator('#remember')
        const permissionVisible = await remember.isVisible()
        let isWriteFilePermission = false
        if (permissionVisible) {
          const message = await page.locator('[data-id="permissionHandlerMessage"]').textContent()
          isWriteFilePermission = Boolean(message && message.includes('"writeFile"'))
          // For the regression test, leave any unexpected second writeFile
          // prompt unanswered. The second import can finish only when the
          // remembered first decision is actually reused.
          if (isWriteFilePermission && writeFilePermissionAccepts >= maxWriteFilePrompts) {
            await page.waitForTimeout(300)
            continue
          }
          if (!await remember.isChecked()) await remember.click()
        }
        const ok = page.locator('#modal-footer-ok')
        if (await ok.isVisible()) {
          if (isWriteFilePermission) writeFilePermissionAccepts++
          await ok.click()
        }
      } catch (e) { /* ignore */ }
      await page.waitForTimeout(300)
    }
  })()
  await importBtn.click()
  try {
    await expect(iframe.locator('#log-entry')).toContainText(expectInLog, { timeout: 25_000 })
    await expect(iframe.locator('#restore-status')).toContainText('Restore completed', { timeout: 25_000 })
  } finally {
    importing = false
    await clicker
  }
  return writeFilePermissionAccepts
}

test.beforeAll(() => fs.mkdirSync(tmpDir, { recursive: true }))

test.describe('Workspace backup integrity', () => {
  test('TRONIDE-138: remembered writeFile permission is reused for the whole restore', async ({ page }) => {
    const zipPath = path.join(tmpDir, 'restore_permission_once.zip')
    const archive = new JSZip()
    archive.file('.workspaces/PermissionE2E/first.txt', 'FIRST')
    archive.file('.workspaces/PermissionE2E/second.txt', 'SECOND')
    fs.writeFileSync(zipPath, await archive.generateAsync({ type: 'nodebuffer' }))

    try {
      await page.goto('/')
      await dismissWelcomeModal(page)
      await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })

      const writeFilePermissionAccepts = await restoreBackupZip(page, zipPath, 'imported second.txt', 1)
      expect(writeFilePermissionAccepts, 'remembered writeFile permission is requested only once for both files').toBe(1)
    } finally {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath)
    }
  })

  test('remembered writeFile decline blocks every later write without another prompt @gate', async ({ page }) => {
    const zipPath = path.join(tmpDir, 'restore_permission_decline.zip')
    const archive = new JSZip()
    archive.file('.workspaces/PermissionDenyE2E/first.txt', 'FIRST')
    archive.file('.workspaces/PermissionDenyE2E/second.txt', 'SECOND')
    fs.writeFileSync(zipPath, await archive.generateAsync({ type: 'nodebuffer' }))

    try {
      await page.goto('/')
      await dismissWelcomeModal(page)
      await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
      const { iframe, importBtn } = await openRestoreArchive(page, zipPath)
      await importBtn.click()

      // The restore plugin first needs FilePanel discovery/workspace grants.
      // Accept and remember those prerequisites before testing write denial.
      await acceptPermissionsUntil(page, 'writeFile')

      const remember = page.locator('#remember')
      await remember.waitFor({ state: 'visible', timeout: 10_000 })
      await remember.check()
      await page.locator('#modal-footer-cancel').click()

      await expect(iframe.locator('#log-entry li.text-danger')).toHaveCount(2, { timeout: 20_000 })
      await expect(iframe.locator('#log-entry')).not.toContainText('imported first.txt')
      await expect(iframe.locator('#log-entry')).not.toContainText('imported second.txt')
      await expect(page.locator('#modal-dialog')).toHaveCount(0)
      const storedFiles = await page.evaluate(() => {
        const fsApi = (window as any).remixFileSystem
        const read = (path: string) => {
          try { return fsApi.readFileSync(path, 'utf8') } catch (e) { return null }
        }
        return [
          read('.workspaces/PermissionDenyE2E/first.txt'),
          read('.workspaces/PermissionDenyE2E/second.txt')
        ]
      })
      expect(storedFiles).toEqual([null, null])
    } finally {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath)
    }
  })

  test('resetting permissions cannot resurrect a stale remembered grant @gate', async ({ page }) => {
    const zipPath = path.join(tmpDir, 'restore_permission_reset.zip')
    const archive = new JSZip()
    archive.file('.workspaces/PermissionResetE2E/first.txt', 'FIRST')
    archive.file('.workspaces/PermissionResetE2E/second.txt', 'SECOND')
    fs.writeFileSync(zipPath, await archive.generateAsync({ type: 'nodebuffer' }))

    try {
      await page.addInitScript(() => {
        localStorage.setItem('permissionVersion', '1')
        localStorage.setItem('plugins/permissions', JSON.stringify({
          fileManager: {
            writeFile: {
              restorebackupzip: { allow: true, hash: 'stale-plugin-hash' }
            }
          }
        }))
      })
      await page.goto('/')
      await dismissWelcomeModal(page)
      await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
      const { iframe, importBtn } = await openRestoreArchive(page, zipPath)
      await importBtn.click()

      await acceptPermissionsUntil(page, 'writeFile')

      const remembered = page.locator('[data-id="permissionHandlerRememberChecked"]')
      await expect(remembered).toBeVisible({ timeout: 10_000 })
      await expect(remembered).toBeChecked()
      await expect(page.locator('[data-id="permissionHandlerMessage"]')).toContainText('has changed')
      await page.getByRole('button', { name: 'Reset all Permissions' }).click()
      await expect(remembered).not.toBeChecked()
      await page.locator('#modal-footer-ok').click()

      const secondPrompt = page.locator('[data-id="permissionHandlerRememberUnchecked"]')
      await expect(secondPrompt).toBeVisible({ timeout: 10_000 })
      await expect(secondPrompt).not.toBeChecked()
      await page.locator('#modal-footer-ok').click()
      await expect(iframe.locator('#log-entry')).toContainText('imported second.txt', { timeout: 20_000 })

      const savedPermissions = await page.evaluate(() => JSON.parse(localStorage.getItem('plugins/permissions') || '{}'))
      expect(savedPermissions?.fileManager?.writeFile?.restorebackupzip).toBeUndefined()
    } finally {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath)
    }
  })

  test('TC-WS-003: unicode / spaced file names survive backup without mojibake', async ({ page }) => {
    const unicodeName = '测试 合约 😀.sol'
    const marker = 'UNICODE_CONTENT_验证_42'
    const srcPath = path.join(tmpDir, unicodeName)
    fs.writeFileSync(srcPath, `// ${marker}\npragma solidity >=0.8.0;\ncontract C {}\n`, 'utf8')
    const zipPath = path.join(tmpDir, 'backup_unicode.zip')

    try {
      await createWorkspace(page, 'ws-unicode')
      await uploadFile(page, srcPath)
      await expect(page.locator(`[data-id="treeViewLitreeViewItem${unicodeName}"]`)).toBeVisible({ timeout: 15_000 })

      await exportBackupZip(page, zipPath)

      const zip = await JSZip.loadAsync(fs.readFileSync(zipPath))
      const entryName = Object.keys(zip.files).find((n) => n.includes(unicodeName))
      expect(entryName, 'unicode/spaced file name preserved in the backup zip').toBeTruthy()
      const content = await zip.files[entryName].async('string')
      expect(content).toContain(marker)
    } finally {
      for (const p of [srcPath, zipPath]) if (fs.existsSync(p)) fs.unlinkSync(p)
    }
  })

  // WS-BIN-1 fix: uploads are read as ArrayBuffer; binary (non-UTF-8) files are
  // stored as base64 data URLs and the backup writes their real bytes, so they
  // round-trip byte-for-byte instead of being corrupted by text re-encoding.
  test('TC-WS-004: binary files survive backup byte-for-byte (no text mangling)', async ({ page }) => {
    // Bytes that a text round-trip would corrupt: full 0x00..0xFF plus high bytes.
    const binBuf = Buffer.concat([
      Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
      Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc0, 0xe2, 0x28, 0xa1])
    ])
    const expectedSha = crypto.createHash('sha256').update(binBuf).digest('hex')
    const srcPath = path.join(tmpDir, 'asset.bin')
    fs.writeFileSync(srcPath, binBuf)
    const zipPath = path.join(tmpDir, 'backup_binary.zip')

    try {
      await createWorkspace(page, 'ws-binary')
      await uploadFile(page, srcPath)
      await expect(page.locator('[data-id="treeViewLitreeViewItemasset.bin"]')).toBeVisible({ timeout: 15_000 })

      await exportBackupZip(page, zipPath)

      const zip = await JSZip.loadAsync(fs.readFileSync(zipPath))
      const entryName = Object.keys(zip.files).find((n) => n.endsWith('asset.bin'))
      expect(entryName, 'binary file present in the backup zip').toBeTruthy()
      const bytes = await zip.files[entryName].async('nodebuffer')
      const actualSha = crypto.createHash('sha256').update(bytes).digest('hex')
      expect(actualSha).toBe(expectedSha)
    } finally {
      for (const p of [srcPath, zipPath]) if (fs.existsSync(p)) fs.unlinkSync(p)
    }
  })

  // Read the NEW workspace, not the untouched original: otherwise this test
  // passes even when restore silently imports nothing.
  test('TC-WS-004b: binary survives the backup -> restore round-trip', async ({ page }) => {
    page.on('dialog', (d) => d.accept().catch(() => {}))
    const binBuf = Buffer.concat([
      Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
      Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc0, 0xe2, 0x28, 0xa1])
    ])
    const expectedSha = crypto.createHash('sha256').update(binBuf).digest('hex')
    const srcPath = path.join(tmpDir, 'asset.bin')
    fs.writeFileSync(srcPath, binBuf)
    const zip1 = path.join(tmpDir, 'backup_rt_1.zip')

    try {
      await createWorkspace(page, 'ws-bin-rt')
      await uploadFile(page, srcPath)
      await expect(page.locator('[data-id="treeViewLitreeViewItemasset.bin"]')).toBeVisible({ timeout: 15_000 })
      await exportBackupZip(page, zip1)

      // Restore into a non-clashing workspace; the original must be preserved.
      await restoreBackupZip(page, zip1, 'ws-bin-rt/asset.bin')

      // Open the restored file and confirm its stored content is the
      // base64 data URL whose payload decodes back to the original bytes.
      await page.locator('#icon-panel div[plugin="filePanel"]').click()
      const select = page.locator('select[data-id="workspacesSelect"]')
      await select.waitFor({ state: 'visible', timeout: 10_000 })
      await expect(select).toHaveValue('ws-bin-rt1', { timeout: 10_000 })
      await expect(select.locator('option[value="ws-bin-rt"]')).toHaveCount(1)
      const fileItem = page.locator('[data-id="treeViewLitreeViewItemasset.bin"]')
      await expect(fileItem).toBeVisible({ timeout: 15_000 })
      await fileItem.click()
      await page.waitForTimeout(1000)

      const stored = await page.evaluate(() => {
        const el = document.getElementById('input') as any
        return el && el.editor ? el.editor.session.getValue() : ''
      })
      expect(stored.startsWith('data:'), 'restored binary stored as data URL').toBeTruthy()
      const b64 = stored.slice(stored.indexOf(';base64,') + 8)
      expect(crypto.createHash('sha256').update(Buffer.from(b64, 'base64')).digest('hex')).toBe(expectedSha)
    } finally {
      for (const p of [srcPath, zip1]) if (fs.existsSync(p)) fs.unlinkSync(p)
    }
  })

  test('CF-005: header backup restores text and binary into a new workspace', async ({ page }) => {
    const zipPath = path.join(tmpDir, 'header-roundtrip.zip')
    const textName = '审计 sample.sol'
    const text = '// UTF-8 备份\npragma solidity ^0.8.0;\ncontract Audit {}\n'
    const bytes = Buffer.from([0, 255, 128, 254, 65, 10])
    try {
      await createWorkspace(page, 'header-backup')
      await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles([
        { name: textName, mimeType: 'text/plain', buffer: Buffer.from(text) },
        { name: 'asset.bin', mimeType: 'application/octet-stream', buffer: bytes }
      ])
      await expect(page.locator(`[data-id="treeViewLitreeViewItem${textName}"]`)).toBeVisible()
      await page.locator('[data-id="headerWorkspaceDropdown"]').click()
      const downloadPromise = page.waitForEvent('download')
      await page.locator('[data-id="headerBackupWorkspace"]').click()
      await (await downloadPromise).saveAs(zipPath)
      const zip = await JSZip.loadAsync(fs.readFileSync(zipPath))
      expect(await zip.file(`.workspaces/header-backup/${textName}`).async('string')).toBe(text)
      expect(await zip.file('.workspaces/header-backup/asset.bin').async('nodebuffer')).toEqual(bytes)

      await restoreBackupZip(page, zipPath, 'imported asset.bin')
      await page.locator('#icon-panel div[plugin="filePanel"]').click()
      const select = page.locator('select[data-id="workspacesSelect"]')
      await expect(select).toHaveValue('header-backup1')
      const read = async (name: string) => {
        await page.locator(`[data-id="treeViewLitreeViewItem${name}"]`).click()
        return page.locator('#input').evaluate((el: any) => el.editor.session.getValue())
      }
      expect(await read(textName)).toBe(text)
      const binary = await read('asset.bin')
      expect(Buffer.from(binary.split(';base64,')[1], 'base64')).toEqual(bytes)
      await select.selectOption('header-backup')
      expect(await read(textName)).toBe(text)
    } finally {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath)
    }
  })

  test('CF-005: a legacy flat header archive restores files, and invalid uploads explain failure', async ({ page }) => {
    const zipPath = path.join(tmpDir, 'tronideBackup-legacy-20260911T031234567Z.zip')
    const archive = new JSZip()
    archive.file('tronideBackupAudit.sol', 'LEGACY_CONTENT')
    fs.writeFileSync(zipPath, await archive.generateAsync({ type: 'nodebuffer' }))
    try {
      await page.goto('/')
      await dismissWelcomeModal(page)
      await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
      await restoreBackupZip(page, zipPath, 'imported Audit.sol into legacy')
      const iframe = page.frameLocator('iframe#plugin-restorebackupzip')
      await iframe.locator('#file-input').setInputFiles({ name: 'broken.zip', mimeType: 'application/zip', buffer: Buffer.from('not a ZIP') })
      await expect(iframe.locator('#restore-status')).toContainText('Cannot read backup zip:')
      await expect(iframe.locator('.importfile')).toHaveCount(0)
      await page.locator('#icon-panel div[plugin="filePanel"]').click()
      await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue('legacy')
      await page.locator('[data-id="treeViewLitreeViewItemAudit.sol"]').click()
      await expect.poll(() => page.locator('#input').evaluate((el: any) => el.editor.session.getValue())).toBe('LEGACY_CONTENT')
    } finally {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath)
    }
  })
})

test('UTF-8 BOM survives upload, actual ZIP export, restore and reload', async ({ page, browser }, testInfo) => {
  const { blockCompilerSources, readSavedFile } = await import('./helpers')
  await blockCompilerSources(page)
  await createWorkspace(page, 'bom-roundtrip')
  const original = Buffer.from('\uFEFF中文 BOM sentinel\r\n', 'utf8')
  const zipPath = testInfo.outputPath('actual-bom-backup.zip')
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'bom.txt', mimeType: 'text/plain', buffer: original })
  await expect.poll(() => readSavedFile(page, 'bom.txt')).toBe(original.toString('utf8'))
  await exportBackupZip(page, zipPath)
  const archive = await JSZip.loadAsync(fs.readFileSync(zipPath))
  expect(await archive.file('.workspaces/bom-roundtrip/bom.txt').async('nodebuffer')).toEqual(original)
  const consumer = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const target = await consumer.newPage()
    await blockCompilerSources(target)
    await createWorkspace(target, 'bom-roundtrip')
    await restoreBackupZip(target, zipPath, 'imported bom.txt')
    await expect.poll(() => readSavedFile(target, 'bom.txt')).toBe(original.toString('utf8'))
    await target.reload({ waitUntil: 'domcontentloaded' })
    await target.locator('#workspacesSelect').waitFor({ timeout: 30_000 })
    await expect.poll(() => readSavedFile(target, 'bom.txt')).toBe(original.toString('utf8'))
  } finally { await consumer.close() }
})
