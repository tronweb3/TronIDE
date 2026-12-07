import { test, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readSavedFile, blockCompilerSources, gotoHome } from './helpers'

test('complete project import creates a new workspace and localizes its name placeholder', { tag: '@gate' }, async ({ page }) => {
  const workspaceName = 'qa-project-import-e2e'
  await gotoHome(page)

  const advancedTools = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advancedTools.getAttribute('aria-expanded') === 'false') await advancedTools.click()
  await expect(page.locator('[data-id="landingProjectBundleExport"]')).toBeVisible()

  const downloadPromise = page.waitForEvent('download')
  await page.locator('[data-id="landingProjectBundleExport"]').click()
  await expect(page.locator('[data-id="landingProjectBundleExportOptions"]')).toBeVisible()
  await page.locator('#modal-footer-ok').click()
  const download = await downloadPromise
  const bundlePath = await download.path()
  expect(bundlePath).toBeTruthy()
  const bundle = JSON.parse(require('node:fs').readFileSync(bundlePath!, 'utf8'))
  expect(bundle.manifest.kind).toBe('tronide-project-bundle')

  const fileChooserPromise = page.waitForEvent('filechooser')
  await page.locator('[data-id="landingProjectBundleImport"]').click()
  const fileChooser = await fileChooserPromise
  await fileChooser.setFiles({
    name: 'tronide-project-test.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(bundle))
  })
  await expect(page.locator('[data-id="landingProjectBundlePreview"]')).toBeVisible({ timeout: 15_000 })

  const nameInput = page.locator('[data-id="landingProjectBundleWorkspaceName"]')
  await expect(nameInput).toHaveAttribute('placeholder', 'Optional workspace name')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await expect(nameInput).toHaveAttribute('placeholder', '可选工作区名称')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
  await nameInput.fill(workspaceName)
  await page.locator('#modal-footer-ok').click()

  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(workspaceName, { timeout: 20_000 })
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: /Imported/ }).first()).toBeVisible({ timeout: 10_000 })
})

test('QA250 legacy project previews exclusions after integrity checks and imports an incomplete safe layer', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click()
  const downloaded = page.waitForEvent('download')
  await page.locator('[data-id="landingProjectBundleExport"]').click()
  await page.locator('#modal-footer-ok').click()
  const bundle = JSON.parse(require('node:fs').readFileSync((await (await downloaded).path())!, 'utf8'))
  const safe = { 'Legacy.sol': '// Legacy source with private deployment config excluded.' }
  const files = { ...safe, 'mnemonic.md': 'synthetic legacy private file', 'legacy-settings.js': 'const apiKey = "synthetic-legacy-secret";' }
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
  const entries = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  bundle.source = { manifest: { kind: 'tronide-workspace-bundle', schemaVersion: 1, workspaceName: 'legacy', fileCount: entries.length, totalChars: entries.reduce((sum, [, text]) => sum + text.length, 0), contentHash: hash(entries.map(([path, text]) => `${path}\u0000${text}`).join('\u0001')), files: entries.map(([path, text]) => ({ path, chars: text.length, sha256: hash(text) })) }, files }
  for (const key of ['kind', 'schemaVersion', 'contentHash', 'fileCount', 'totalChars']) bundle.manifest.source[key] = bundle.source.manifest[key]
  bundle.manifest.totalBytes = bundle.source.manifest.totalChars + bundle.manifest.totalArtifactBytes
  const { bundleHash: _hash, ...manifest } = bundle.manifest
  bundle.manifest.bundleHash = hash(JSON.stringify(canonical({ manifest, source: bundle.source, artifacts: bundle.artifacts, components: bundle.components })))
  const upload = async (value: unknown) => {
    const chooser = page.waitForEvent('filechooser')
    await page.locator('[data-id="landingProjectBundleImport"]').click()
    await (await chooser).setFiles({ name: 'legacy-project.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) })
  }
  const original = JSON.stringify(bundle)
  const tampered = JSON.parse(original); tampered.source.files['mnemonic.md'] += 'changed'
  await upload(tampered)
  await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText('integrity')
  await expect(page.locator('[data-id="landingProjectBundlePreview"]')).toHaveCount(0)
  await page.locator('#modal-footer-ok').click()
  await upload(bundle)
  const preview = page.locator('[data-id="landingProjectBundlePreview"]')
  await expect(preview).toContainText('incomplete')
  await expect(preview).toContainText('Excluded mnemonic.md')
  await expect(preview).toContainText('Excluded legacy-settings.js')
  await expect(preview).not.toContainText('synthetic-legacy-secret')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await expect(preview).toContainText('原构建产物和可选组件不会恢复')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
  await page.locator('[data-id="landingProjectBundleWorkspaceName"]').fill('qa250-safe-legacy')
  await page.locator('[data-id="landingProjectBundleRestoreArtifacts"]').check()
  await page.locator('[data-id="landingProjectBundleRestoreComponents"]').check()
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText('qa250-safe-legacy')
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'Imported 1 source file(s) and persisted 3 safe project layer file(s)' }).first()).toBeVisible()
  await expect.poll(() => readSavedFile(page, 'Legacy.sol')).toBe(safe['Legacy.sol'])
  const stored = await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const root = '/.workspaces/qa250-safe-legacy/'
    const paths: string[] = []
    const visit = (path: string) => { for (const name of fs.readdirSync(path)) { const next = path + '/' + name; if (fs.statSync(next).isDirectory()) visit(next); else paths.push(next) } }
    visit(root.replace(/\/$/, ''))
    return Object.fromEntries(paths.map(path => [path.slice(root.length), fs.readFileSync(path, 'utf8')]))
  })
  expect(stored['mnemonic.md']).toBeUndefined(); expect(stored['legacy-settings.js']).toBeUndefined()
  expect(JSON.stringify(stored)).not.toContain('synthetic-legacy-secret')
  const sourceLayer = Object.entries(stored).find(([path]) => path.endsWith('/source.json'))!
  expect(JSON.parse(sourceLayer[1] as string).files).toEqual(safe)
  await page.reload()
  await expect.poll(() => readSavedFile(page, 'Legacy.sol')).toBe(safe['Legacy.sol'])
})
