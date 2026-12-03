import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, blockCompilerSources } from './helpers'

const copy = {
  en: ['Workspace backup exceeds the 256-file limit. No backup was created.', 'Workspace backup exceeds the maximum directory depth (12). No backup was created.'],
  'zh-CN': ['工作区超过 256 个文件的备份上限，未生成备份。', '目录深度超过 12 层，未生成备份。'],
  'zh-TW': ['工作區超過 256 個檔案的備份上限，未產生備份。', '目錄深度超過 12 層，未產生備份。']
}
const fileContent = 'contract Public {}'
type Kind = 'files' | 'depth'
async function prepare (page: Page, locale: string, kind: Kind, count: number) {
  await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
  await blockCompilerSources(page); await gotoHome(page)
  const name = `limit-${locale}-${kind}-${count}`
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
  // Only seed a new test workspace through real BrowserFS. Do not replace
  // service functions, errors or UI handlers with test implementations.
  const expected = await page.evaluate(({ name, kind, count, fileContent }) => {
    const fs = (window as any).remixFileSystem
    const base = '/.workspaces/' + name
    const files: Record<string, string> = {}
    if (kind === 'files') {
      for (let i = 0; i < count; i++) files[`f${String(i).padStart(3, '0')}.sol`] = fileContent
    } else {
      const parts: string[] = []
      for (let i = 0; i < count; i++) {
        parts.push('d' + i)
        fs.mkdirSync(base + '/' + parts.join('/'))
      }
      files[parts.concat('public.sol').join('/')] = fileContent
    }
    for (const [path, content] of Object.entries(files)) fs.writeFileSync(base + '/' + path, content)
    return files
  }, { name, kind, count, fileContent })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  return { name, expected }
}
async function sourceUnchanged (page: Page, name: string, expected: Record<string, string>) {
  const actual = await page.evaluate(({ name, paths }) => {
    const fs = (window as any).remixFileSystem
    return Object.fromEntries(paths.map(path => [path, String(fs.readFileSync('/.workspaces/' + name + '/' + path, 'utf8'))]))
  }, { name, paths: Object.keys(expected) })
  expect(actual).toEqual(expected)
}
for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
  for (const kind of ['files', 'depth'] as const) {
    const limit = kind === 'files' ? 256 : 12
    for (const entry of ['portable', 'project'] as const) {
      test(`QA250 export limit copy ${locale} ${kind} rejects ${entry} overflow without download`, { tag: '@gate' }, async ({ page }) => {
        const { name, expected } = await prepare(page, locale, kind, limit + 1)
        let downloads = 0
        page.on('download', () => downloads++)
        if (entry === 'portable') await page.locator('[data-id="landingWorkspaceBundleExport"]').click()
        else {
          await page.locator('[data-id="landingProjectBundleExport"]').click()
          await expect(page.locator('[data-id="landingProjectBundleExportOptions"]')).toBeVisible()
          await page.locator('#modal-footer-ok').click()
        }
        await expect(page.locator('[data-shared="tooltipPopup"]').last()).toContainText(copy[locale][kind === 'files' ? 0 : 1])
        expect(downloads).toBe(0)
        await sourceUnchanged(page, name, expected)
      })
    }
    test(`QA250 export limit copy ${locale} ${kind} accepts exact boundary with complete source`, { tag: '@gate' }, async ({ page }) => {
      const { name, expected } = await prepare(page, locale, kind, limit)
      const downloading = page.waitForEvent('download')
      await page.locator('[data-id="landingWorkspaceBundleExport"]').click()
      const download = await downloading
      expect(download.suggestedFilename()).toMatch(/^tronide-workspace-.+\.json$/)
      const bundle = JSON.parse(await readFile((await download.path())!, 'utf8'))
      expect(bundle.manifest.kind).toBe('tronide-workspace-bundle')
      expect(bundle.manifest.fileCount).toBe(kind === 'files' ? limit : 1)
      expect(bundle.files).toEqual(expected)
      await sourceUnchanged(page, name, expected)
    })
  }
}
