import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { blockCompilerSources, gotoHome, ensureFilePanel, expandRunModule } from './helpers'

test.setTimeout(120000)
const phrase = 'synthetic-qa221-preview-phrase'

async function workspace (page: Page, name: string) {
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerCreateWorkspace"]').click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
}

async function tools (page: Page) {
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}

async function source (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await workspace(page, '导入来源')
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles([
    { name: 'existing.txt', mimeType: 'text/plain', buffer: Buffer.from('SOURCE REPLACEMENT') },
    { name: '新文件.txt', mimeType: 'text/plain', buffer: Buffer.from('SOURCE 中文\n') }
  ])
  await expect(page.locator('[data-id="treeViewLitreeViewItem新文件.txt"]')).toBeVisible()
}

async function target (page: Page, count: number, depth: number) {
  await workspace(page, 'qa221-target')
  // Large/deep synthetic fixtures live only in this test's empty workspace.
  await page.evaluate(async ({ count, depth }) => {
    const w = window as any
    const fs = w.remixFileSystem
    const root = '/.workspaces/qa221-target/'
    fs.writeFileSync(root + 'existing.txt', 'KEEP EXISTING')
    for (let i = 1; i < count; i++) fs.writeFileSync(root + `keep-${i}.txt`, `UNCHANGED ${i}`)
    let dir = root.replace(/\/$/, '')
    for (let i = 0; i < depth; i++) { dir += '/deep'; fs.mkdirSync(dir) }
    if (depth) fs.writeFileSync(dir + '/untouched.txt', 'DEEP CONTENT')
    await w.tronideWorkspaceStorage.whenIdle()
  }, { count, depth })
}

async function snapshot (page: Page, name: string) {
  return page.evaluate(async name => {
    const fs = (window as any).remixFileSystem
    const root = '/.workspaces/' + name + '/'
    // After reload an inactive workspace is intentionally cold. This oracle
    // reads it through the asynchronous provider facade, without selecting it
    // or changing the import/reload operation under test.
    await new Promise<void>((resolve, reject) => fs.readdir(root, error => error ? reject(error) : resolve()))
    const result: Record<string, string> = {}
    const visit = (dir: string) => {
      for (const child of fs.readdirSync(dir)) {
        const path = dir + '/' + child
        if (fs.statSync(path).isDirectory()) visit(path)
        else result[path.slice(root.length)] = String(fs.readFileSync(path, 'utf8'))
      }
    }
    visit(root.replace(/\/$/, ''))
    return result
  }, name)
}

async function exportFromHome (page: Page, project = false) {
  await tools(page)
  const download = page.waitForEvent('download')
  await page.locator(`[data-id="${project ? 'landingProjectBundleExport' : 'landingWorkspaceBundleExport'}"]`).click()
  if (project) await page.locator('#modal-footer-ok').click()
  return readFile((await (await download).path())!, 'utf8')
}

async function selectImport (page: Page, bundle: string, project = false) {
  await tools(page)
  const choose = page.waitForEvent('filechooser')
  await page.locator(`[data-id="${project ? 'landingProjectBundleImport' : 'landingWorkspaceBundleImport'}"]`).click()
  await (await choose).setFiles({ name: 'real-export.json', mimeType: 'application/json', buffer: Buffer.from(bundle) })
  await expect(page.locator(`[data-id="${project ? 'landingProjectBundlePreview' : 'landingWorkspaceBundlePreview'}"]`)).toBeVisible()
}

for (const [count, depth] of [[255, 0], [256, 0], [257, 0], [2, 14]]) {
  test(`QA221 #13 @gate: portable preview with ${count} target files and depth ${depth} preserves unrelated bytes`, async ({ page }) => {
    await source(page)
    const bundle = await exportFromHome(page)
    expect(JSON.parse(bundle).files).toEqual({ 'existing.txt': 'SOURCE REPLACEMENT', '新文件.txt': 'SOURCE 中文\n' })
    await target(page, count, depth)
    const before = await snapshot(page, 'qa221-target')
    await selectImport(page, bundle)
    await expect(page.locator('[data-id="landingWorkspaceBundlePreview"]')).toContainText('1 addition(s), 1 replacement(s)')
    await page.locator('#modal-footer-cancel').click()
    expect(await snapshot(page, 'qa221-target')).toEqual(before)
    await selectImport(page, bundle)
    await page.locator('[data-id="landingWorkspaceBundleConflict"]').selectOption('skip')
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('[data-id="landingWorkspaceBundlePreview"]')).toHaveCount(0)
    await expect.poll(() => snapshot(page, 'qa221-target')).toEqual({ ...before, '新文件.txt': 'SOURCE 中文\n' })
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#workspacesSelect')).toHaveValue('qa221-target')
    expect(await snapshot(page, 'qa221-target')).toEqual({ ...before, '新文件.txt': 'SOURCE 中文\n' })
  })
}

for (const requested of ['导入测试', '']) {
  test(`QA221 #13/#15 @gate: complete project imports from a large target into ${requested || 'a source-derived Chinese name'}`, async ({ page }) => {
    await source(page)
    const bundle = await exportFromHome(page, true)
    await target(page, 257, 14)
    const before = await snapshot(page, 'qa221-target')
    await selectImport(page, bundle, true)
    await expect(page.locator('[data-id="landingProjectBundleDestination"]')).toHaveValue('new-workspace')
    if (requested) await page.locator('[data-id="landingProjectBundleWorkspaceName"]').fill(requested)
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('#workspacesSelect')).toHaveValue(requested || /^导入来源-import-[0-9a-f]{12}$/)
    const actual = await page.locator('#workspacesSelect').inputValue()
    expect(await snapshot(page, actual)).toEqual({ 'existing.txt': 'SOURCE REPLACEMENT', '新文件.txt': 'SOURCE 中文\n' })
    expect(await snapshot(page, 'qa221-target')).toEqual(before)
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#workspacesSelect')).toHaveValue(actual)
    expect(await snapshot(page, actual)).toEqual({ 'existing.txt': 'SOURCE REPLACEMENT', '新文件.txt': 'SOURCE 中文\n' })
    expect(await snapshot(page, 'qa221-target')).toEqual(before)
  })
}

async function encryptedCard (page: Page) {
  const card = page.locator('[data-id="encryptedSyncCard"]')
  if (!await card.isVisible()) await page.locator('#icon-panel div[plugin="udapp"]').click()
  await expandRunModule(page, 'encryptedSyncCard')
  return card
}

test('QA221 #13 @gate: real encrypted download previews and restores into a large deep workspace', async ({ page }) => {
  await source(page)
  const card = await encryptedCard(page)
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill(phrase)
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled()
  await card.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
  const download = page.waitForEvent('download')
  await card.locator('[data-id="encryptedSyncDownload"]').click()
  const backupPath = (await (await download).path())!
  await card.locator('[data-id="encryptedSyncClose"]').click()
  await target(page, 257, 14)
  const before = await snapshot(page, 'qa221-target')
  const targetCard = await encryptedCard(page)
  const choose = page.waitForEvent('filechooser')
  await targetCard.locator('[data-id="encryptedSyncRestore"]').click()
  await (await choose).setFiles(backupPath)
  await page.locator('[data-id="encryptedRestorePassphrase"]').fill(phrase)
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="encryptedRestorePreview"]')).toBeVisible()
  await page.locator('#modal-footer-ok').click()
  await expect(targetCard.locator('[data-id="encryptedSyncStatus"]')).toContainText('Restored')
  expect(await snapshot(page, 'qa221-target')).toEqual({ ...before, '新文件.txt': 'SOURCE 中文\n' })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa221-target')
  expect(await snapshot(page, 'qa221-target')).toEqual({ ...before, '新文件.txt': 'SOURCE 中文\n' })
})
