import { test, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { dismissWelcomeModal, readSavedFile } from './helpers'

test.describe('Portable workspace hand-off', () => {
  test('exports a versioned bundle and previews an explicit conflict policy before import', { tag: '@gate' }, async ({ page }) => {
    await page.addInitScript(() => window.localStorage.removeItem('tronide.home.advancedToolsOpen'))
    await page.goto('/')
    await dismissWelcomeModal(page)
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })

    const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
    await expect(page.locator('[data-id="landingGitWorkflowPanel"]')).toBeVisible()
    await expect(page.locator('[data-id="landingWorkspaceBundleExport"]')).toBeVisible()
    await expect(page.locator('[data-id="landingWorkspaceBundleImport"]')).toBeVisible()

    const downloadPromise = page.waitForEvent('download')
    await page.locator('[data-id="landingWorkspaceBundleExport"]').click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/^tronide-workspace-.+\.json$/)
    const bundlePath = await download.path()
    expect(bundlePath).toBeTruthy()
    const bundle = JSON.parse(require('fs').readFileSync(bundlePath!, 'utf8'))
    expect(bundle.manifest.kind).toBe('tronide-workspace-bundle')
    expect(bundle.manifest.schemaVersion).toBe(1)
    expect(bundle.manifest.fileCount).toBeGreaterThan(0)

    await page.locator('[data-id="landingWorkspaceBundleImport"]').click()
    const input = page.locator('[data-id="landingWorkspaceBundleFileInput"]')
    await expect(input).toHaveCount(1)
    await input.setInputFiles({
      name: 'tronide-workspace-test.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(bundle))
    })

    await expect(page.locator('[data-id="landingWorkspaceBundlePreview"]')).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('[data-id="landingWorkspaceBundleConflict"]')).toHaveValue('skip')
    await page.locator('[data-id="landingWorkspaceBundleConflict"]').selectOption('skip')
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('[data-id="modalDialogContainer"]')).toHaveCount(0)
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: /Nothing to import|Imported/ }).first()).toBeVisible({ timeout: 10_000 })
  })
})

test('bundle confirmation cannot overwrite files edited after the preview', { tag: '@gate' }, async ({ page }) => {
  const origin = new URL(process.env.TRONIDE_PW_BASE_URL || 'http://localhost:18080').origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const downloadPromise = page.waitForEvent('download')
  await page.locator('[data-id="landingWorkspaceBundleExport"]').click()
  const download = await downloadPromise
  const bundle = JSON.parse(require('fs').readFileSync((await download.path())!, 'utf8'))
  const path = Object.keys(bundle.files).find(path => path.endsWith('.sol'))!
  expect(path).toBeTruthy()
  await page.locator('[data-id="landingWorkspaceBundleImport"]').click()
  await page.locator('[data-id="landingWorkspaceBundleFileInput"]').setInputFiles({ name: 'handoff.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bundle)) })
  await expect(page.locator('[data-id="landingWorkspaceBundlePreview"]')).toBeVisible()
  await page.locator('[data-id="landingWorkspaceBundleConflict"]').selectOption('replace')
  // Controlled local mutation after the actual preview, before approval. This
  // models another editor/plugin changing the same owned fixture file.
  const later = bundle.files[path] + '\n// Later edit that import must preserve\n'
  await page.evaluate(({ workspace, path, later }) => {
    (window as any).remixFileSystem.writeFileSync(`/.workspaces/${workspace}/${path}`, later, 'utf8')
  }, { workspace: bundle.manifest.workspaceName, path, later })
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText('Import target changed after preview:')
  const actual = await page.evaluate(({ workspace, path }) => String((window as any).remixFileSystem.readFileSync(`/.workspaces/${workspace}/${path}`, 'utf8')), { workspace: bundle.manifest.workspaceName, path })
  expect(actual).toBe(later)
})

test('QA250: legacy portable import excludes credentials only after verifying original integrity', { tag: '@gate' }, async ({ page }) => {
  const safe = { 'Legacy.sol': '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract Legacy {}', 'README.md': 'Transaction: ' + 'ab'.repeat(32) }
  const files = { ...safe, '.env': 'API_KEY=synthetic-legacy-secret', 'legacy-settings.js': "const apiKey = 'synthetic-legacy-secret';" }
  const digest = (text: string) => createHash('sha256').update(text).digest('hex')
  const entries = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  // Independent legacy-format producer: current export correctly refuses
  // these credential files, so it cannot construct the migration fixture.
  const bundle = { manifest: {
    kind: 'tronide-workspace-bundle', schemaVersion: 1, workspaceName: 'legacy',
    fileCount: entries.length, totalChars: entries.reduce((sum, [, text]) => sum + text.length, 0),
    contentHash: digest(entries.map(([path, text]) => `${path}\u0000${text}`).join('\u0001')),
    files: entries.map(([path, text]) => ({ path, chars: text.length, sha256: digest(text) }))
  }, files }
  await page.goto('/')
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const upload = async (value: unknown) => {
    await page.locator('[data-id="landingWorkspaceBundleImport"]').click()
    await page.locator('[data-id="landingWorkspaceBundleFileInput"]').setInputFiles({ name: 'legacy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) })
  }
  await upload(bundle)
  const preview = page.locator('[data-id="landingWorkspaceBundlePreview"]')
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('Excluded .env: sensitive or generated path')
  await expect(preview).toContainText('Excluded legacy-settings.js: credential-shaped content')
  await expect(preview).not.toContainText('synthetic-legacy-secret')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await expect(preview).toContainText('已排除 .env：敏感或生成内容路径')
  await expect(preview).toContainText('已排除 legacy-settings.js：疑似凭据内容')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="modalDialogContainer"]')).toHaveCount(0)
  for (const [path, text] of Object.entries(safe)) expect(await readSavedFile(page, path)).toBe(text)
  expect(await page.evaluate(() => ['.env', 'legacy-settings.js'].map(path => (window as any).remixFileSystem.existsSync('/.workspaces/default_workspace/' + path)))).toEqual([false, false])
  await page.reload()
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
  for (const [path, text] of Object.entries(safe)) expect(await readSavedFile(page, path)).toBe(text)
  // Even an excluded file must pass the old package's original hash checks.
  await upload({ ...bundle, files: { ...files, '.env': 'tampered-after-export' } })
  await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText('Bundle content hash does not match')
  await expect(preview).toHaveCount(0)
  for (const [path, text] of Object.entries(safe)) expect(await readSavedFile(page, path)).toBe(text)
})
