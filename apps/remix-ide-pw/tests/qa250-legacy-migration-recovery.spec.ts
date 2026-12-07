import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, dismissWelcomeModal } from './helpers'

async function legacyHome (page: Page, partial = false) {
  await blockCompilerSources(page)
  await page.addInitScript(({ partial }) => {
    localStorage.removeItem('remix_browserFS_migration:status')
    localStorage.removeItem('tron_migrate_success')
    localStorage.removeItem('tron_legacy_migration_fingerprint')
    if (partial) localStorage.setItem('sol:a.txt', 'ORIGINAL A')
    localStorage.setItem('sol:z.txt', 'ORIGINAL Z')
  }, { partial })
  await page.goto('/')
  const notice = page.getByRole('dialog', { name: 'Alert', exact: true })
  await expect(notice).toContainText('Workspaces have not been created on your system.')
  await notice.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(notice).toBeHidden()
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click()
  await page.evaluate(({ partial }) => {
    const fs = (window as any).remixFileSystem
    const write = fs.writeFileSync
    let writes = 0
    fs.writeFileSync = function (path: string, ...args: any[]) {
      if (/^\/?\.workspaces\/workspace_migrated_[^/]+\/[^/]+\.txt$/.test(path) && ++writes > (partial ? 1 : 0)) throw new Error('QA250 synthetic migration write failure')
      return write.call(this, path, ...args)
    }
  }, { partial })
}
async function migrate (page: Page) {
  await page.locator('[data-id="landingMigrateWorkspace"]').click()
  await page.getByRole('button', { name: 'Migrate without backup', exact: true }).click()
  const notice = page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'QA250 synthetic migration write failure' }).last()
  await expect(notice).toBeVisible()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  return notice
}
async function state (page: Page) {
  return page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const names = fs.existsSync('.workspaces') ? fs.readdirSync('.workspaces').filter((name: string) => name.startsWith('workspace_migrated_')) : []
    return { names, files: Object.fromEntries(names.map((name: string) => [name, fs.readdirSync('.workspaces/' + name)])), original: fs.readFileSync('z.txt', 'utf8'), fingerprint: localStorage.getItem('tron_legacy_migration_fingerprint'), selected: (document.querySelector('#workspacesSelect') as HTMLSelectElement)?.value }
  })
}
test('QA250 #93 failed migration retries do not accumulate empty workspaces and retain backup guidance', async ({ page }) => {
  await legacyHome(page)
  const before = await state(page)
  let notice = await migrate(page)
  notice = await migrate(page)
  const after = await state(page)
  await test.info().attach('migration-state', { body: JSON.stringify({ before, after }), contentType: 'application/json' })
  expect(after.names).toEqual(before.names)
  expect(after.original).toBe('ORIGINAL Z')
  expect(after.fingerprint).toBe(before.fingerprint)
  expect(after.selected).toBe(before.selected)
  for (const [locale, text] of [['en', 'Use Download all files'], ['zh-CN', '下载全部文件'], ['zh-TW', '下載全部檔案'], ['en', 'Use Download all files']]) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(notice).toContainText(text)
    await expect(notice).toContainText('QA250 synthetic migration write failure')
  }
})
test('QA250 #93 partial migration preserves copied files and names the recovery workspace', async ({ page }) => {
  await legacyHome(page, true)
  const notice = await migrate(page)
  const after = await state(page)
  expect(after.names).toHaveLength(1)
  expect(after.files[after.names[0]]).toHaveLength(1)
  const copied = after.files[after.names[0]][0]
  expect(['a.txt', 'z.txt']).toContain(copied)
  expect(after.original).toBe('ORIGINAL Z')
  expect(after.fingerprint).toBeNull()
  expect(await page.evaluate(({ name, copied }) => (window as any).remixFileSystem.readFileSync('.workspaces/' + name + '/' + copied, 'utf8'), { name: after.names[0], copied })).toBe(copied === 'a.txt' ? 'ORIGINAL A' : 'ORIGINAL Z')
  await expect(notice).toContainText(after.names[0])
  await expect(notice).toContainText('retained for recovery')
  await expect(notice).toContainText('Download all files')
})
