import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { blockCompilerSources, gotoHome, ensureFilePanel, readSavedFile } from './helpers'

test('QA250 #87 legacy project missing messages remain readable across languages and Cancel is read-only', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill('qa250-missing-preview')
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-missing-preview')
  const anchor = '// Original workspace stays untouched by an import preview.'
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Anchor.sol', mimeType: 'text/plain', buffer: Buffer.from(anchor) })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.locator('.homeIcon[role="button"]').click()
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click()
  const downloaded = page.waitForEvent('download')
  await page.locator('[data-id="landingProjectBundleExport"]').click()
  await page.locator('#modal-footer-ok').click()
  const bundle = JSON.parse(await readFile((await (await downloaded).path())!, 'utf8'))
  // Data-only older bundle fixture: current validation must filter its synthetic credential.
  const files = { 'Legacy.sol': '// Public legacy source', 'legacy-settings.js': 'const apiKey = "synthetic-legacy-secret";' }
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
  const entries = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  bundle.source = { manifest: { kind: 'tronide-workspace-bundle', schemaVersion: 1, workspaceName: 'legacy', fileCount: entries.length, totalChars: entries.reduce((sum, [, text]) => sum + text.length, 0), contentHash: hash(entries.map(([path, text]) => `${path}\u0000${text}`).join('\u0001')), files: entries.map(([path, text]) => ({ path, chars: text.length, sha256: hash(text) })) }, files }
  for (const key of ['kind', 'schemaVersion', 'contentHash', 'fileCount', 'totalChars']) bundle.manifest.source[key] = bundle.source.manifest[key]
  bundle.manifest.totalBytes = bundle.source.manifest.totalChars + bundle.manifest.totalArtifactBytes
  const { bundleHash: _hash, ...manifest } = bundle.manifest
  bundle.manifest.bundleHash = hash(JSON.stringify(canonical({ manifest, source: bundle.source, artifacts: bundle.artifacts, components: bundle.components })))
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-id="landingProjectBundleImport"]').click()
  await (await chooser).setFiles({ name: 'legacy-project.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bundle)) })
  const preview = page.locator('[data-id="landingProjectBundlePreview"]')
  await expect(preview).toBeVisible()
  const translations = {
    en: ['Source files excluded by the current privacy policy.', 'Rebuild artifacts and re-export optional components for the filtered sources.'],
    'zh-CN': ['已按当前隐私规则排除部分源文件。', '请基于导入后的源文件重新构建产物并导出可选组件。'],
    'zh-TW': ['已依目前隱私規則排除部分原始檔。', '請依匯入後的原始檔重新建置產物並匯出選用元件。']
  }
  for (const [locale, messages] of Object.entries(translations)) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(preview).not.toContainText('[object Text]')
    for (const message of messages) await expect(preview).toContainText(message)
    await expect(preview).not.toContainText('synthetic-legacy-secret')
  }
  await page.locator('#modal-footer-cancel').click()
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-missing-preview')
  expect(await readSavedFile(page, 'Anchor.sol')).toBe(anchor)
  expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('/.workspaces/qa250-missing-preview/Legacy.sol'))).toBe(false)
})
