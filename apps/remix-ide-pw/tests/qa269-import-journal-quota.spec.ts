import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, readSavedFile } from './helpers'
import { readFileSync } from 'node:fs'

const journal = 'tronide.workspace-operation-journal.v1'
const message: Record<string, string> = { en: 'Browser storage is full. The import could not start.', 'zh-CN': '浏览器存储空间已满，无法开始导入。', 'zh-TW': '瀏覽器儲存空間已滿，無法開始匯入。' }
const laterMessage: Record<string, string> = { en: 'The recovery journal could not be saved.', 'zh-CN': '无法保存恢复日志。', 'zh-TW': '無法儲存復原日誌。' }
async function quotaInjection (page: Page) {
  await page.addInitScript(key => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (name: string, value: string) {
      if (this === localStorage && name === key && sessionStorage.getItem('qa269-full') === 'yes') {
        const phase = sessionStorage.getItem('qa269-phase') || 'begin'
        const event = JSON.parse(value).at(-1)?.history.at(-1)
        if (phase === 'begin' || phase === 'blocked' || event?.stage === phase || (phase === 'second file' && event?.stage === 'writing' && event.count === 2)) {
          sessionStorage.setItem('qa269-phase', 'blocked')
          throw new DOMException('synthetic quota error', 'QuotaExceededError')
        }
      }
      return set.call(this, name, value)
    }
  }, journal)
}
async function enableTools (page: Page) {
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
}
for (const { phase, locale } of ['begin', 'second file', 'completed'].flatMap(phase => ['en', 'zh-CN', 'zh-TW'].map(locale => ({ phase, locale })))) {
  test(`QA269 ${locale} ${phase} Gist journal quota leaves existing files intact and allows retry @gate`, async ({ page }) => {
    const id = 'ab112233445566778899aabbccddeeff0'; const path = 'gist-' + id + '/A.txt'
    let content = 'before quota'
    await quotaInjection(page); await blockCompilerSources(page)
    await page.route('https://api.github.com/gists/' + id, route => route.fulfill({ json: { files: { 'A.txt': { content, truncated: false }, 'B.txt': { content: content + ' B', truncated: false } } } }))
    await gotoHome(page); await page.locator('[data-id=headerInterfaceLanguage]').selectOption(locale)
    await page.goto('/#gist=' + id, { waitUntil: 'domcontentloaded' }); await expect.poll(() => readSavedFile(page, path)).toBe('before quota')
    content = 'after retry'; await gotoHome(page)
    await page.evaluate(phase => { sessionStorage.setItem('qa269-full', 'yes'); sessionStorage.setItem('qa269-phase', phase) }, phase)
    await page.goto('/#gist=' + id, { waitUntil: 'domcontentloaded' })
    const confirm = page.locator('[data-id="modalDialogContainer"]'); await expect(confirm).toBeVisible(); await confirm.locator('#modal-footer-ok').click()
    const failure = page.locator('[data-id="modalDialogContainer"]'); await expect(failure).toContainText((phase === 'begin' ? message : laterMessage)[locale]); await expect(failure).not.toContainText('synthetic quota')
    expect(await readSavedFile(page, path)).toBe('before quota')
    expect(await readSavedFile(page, 'gist-' + id + '/B.txt')).toBe('before quota B')
    await failure.locator('#modal-footer-ok').click(); await page.evaluate(() => sessionStorage.removeItem('qa269-full'))
    await gotoHome(page); await page.goto('/#gist=' + id, { waitUntil: 'domcontentloaded' })
    await page.locator('[data-id="modalDialogContainer"] #modal-footer-ok').click()
    await expect.poll(() => readSavedFile(page, path)).toBe('after retry')
  })
  for (const project of [false, true]) {
    test(`QA269 ${locale} ${phase} ${project ? 'project' : 'workspace'} bundle journal quota preserves files and retries @gate`, async ({ page }) => {
      await quotaInjection(page); await blockCompilerSources(page); await gotoHome(page); await enableTools(page)
      const downloaded = page.waitForEvent('download')
      await page.locator(`[data-id="${project ? 'landingProjectBundleExport' : 'landingWorkspaceBundleExport'}"]`).click()
      if (project) await page.locator('#modal-footer-ok').click()
      const bytes = readFileSync((await (await downloaded).path())!); const bundle = JSON.parse(bytes.toString())
      const files = project ? bundle.source.files : bundle.files
      const file = Object.keys(files).find(path => path.endsWith('.sol'))!; expect(file).toBeTruthy()
      const workspace = await page.locator('#workspacesSelect').inputValue(); const later = '// QA269 later content\n'
      await page.evaluate(async ({ workspace, file, later }) => { const w = window as any; w.remixFileSystem.writeFileSync(`/.workspaces/${workspace}/${file}`, later); await w.tronideWorkspaceStorage.whenIdle() }, { workspace, file, later })
      await page.locator('[data-id=headerInterfaceLanguage]').selectOption(locale)
      const upload = async () => {
        const chooser = page.waitForEvent('filechooser')
        await page.locator(`[data-id="${project ? 'landingProjectBundleImport' : 'landingWorkspaceBundleImport'}"]`).click()
        await (await chooser).setFiles({ name: 'qa269.json', mimeType: 'application/json', buffer: bytes })
        await expect(page.locator(`[data-id="${project ? 'landingProjectBundlePreview' : 'landingWorkspaceBundlePreview'}"]`)).toBeVisible()
        if (project) await page.locator('[data-id="landingProjectBundleDestination"]').selectOption('active')
        await page.locator(`[data-id="${project ? 'landingProjectBundleConflict' : 'landingWorkspaceBundleConflict'}"]`).selectOption('replace')
      }
      await upload(); await page.evaluate(phase => { sessionStorage.setItem('qa269-full', 'yes'); sessionStorage.setItem('qa269-phase', phase) }, phase); await page.locator('#modal-footer-ok').click()
      const failure = page.locator('[data-id="modalDialogContainer"]'); await expect(failure).toContainText((phase === 'begin' ? message : laterMessage)[locale]); await expect(failure).not.toContainText('synthetic quota')
      if (phase !== 'begin') {
        const summary = project
          ? (phase === 'completed'
            ? { en: 'Project import journal failed; all accepted source and layer changes were rolled back.', 'zh-CN': '项目导入日志保存失败，所有已接受的源码及项目层更改均已回滚。', 'zh-TW': '專案匯入日誌儲存失敗，所有已接受的原始碼及專案層變更均已還原。' }
            : { en: 'Project import failed; all accepted source and layer changes were rolled back.', 'zh-CN': '项目导入失败，所有已接受的源码及项目层更改均已回滚。', 'zh-TW': '專案匯入失敗，所有已接受的原始碼及專案層變更均已還原。' })
          : { en: 'Workspace import failed; all accepted file changes were rolled back.', 'zh-CN': '工作区导入失败，所有已接受的文件更改均已回滚。', 'zh-TW': '工作區匯入失敗，所有已接受的檔案變更均已還原。' }
        await expect(failure).toContainText(summary[locale])
      }
      for (const path of Object.keys(files)) expect(await readSavedFile(page, path)).toBe(path === file ? later : files[path])
      await failure.locator('#modal-footer-ok').click(); await page.evaluate(() => sessionStorage.removeItem('qa269-full'))
      await upload(); await page.locator('#modal-footer-ok').click(); await expect.poll(() => readSavedFile(page, file)).toBe(files[file])
    })
  }
}

test('QA269 real Chromium localStorage quota gives actionable Gist feedback and recovers after freeing only the test filler @gate', async ({ page }) => {
  test.setTimeout(120000)
  const id = 'ac112233445566778899aabbccddeeff0'; const path = 'gist-' + id + '/A.txt'
  let content = 'before real quota'
  await blockCompilerSources(page)
  await page.route('https://api.github.com/gists/' + id, route => route.fulfill({ json: { files: { 'A.txt': { content, truncated: false } } } }))
  await gotoHome(page); await page.goto('/#gist=' + id, { waitUntil: 'domcontentloaded' }); await expect.poll(() => readSavedFile(page, path)).toBe(content)
  content = 'after real quota'; await gotoHome(page)
  await page.goto('/#gist=' + id, { waitUntil: 'domcontentloaded' })
  const confirm = page.locator('[data-id="modalDialogContainer"]'); await expect(confirm).toBeVisible()
  // A completed journal from the first import can be larger than the next
  // pending entry. Replacing it may succeed even at quota. Remove only our
  // own completed fixture record, then fill storage for a growing journal.
  await page.evaluate(key => {
    const records = JSON.parse(localStorage.getItem(key) || '[]')
    if (records.some((record: any) => record.state !== 'completed')) throw new Error('Unexpected recovery evidence in isolated test')
    localStorage.removeItem(key)
  }, journal)
  const filled = await page.evaluate(() => {
    const key = 'qa269-isolated-fill'; let low = 0; let high = 16 * 1024 * 1024
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      try { localStorage.setItem(key, 'x'.repeat(mid)); low = mid } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error
        high = mid - 1
      }
    }
    return low
  })
  expect(filled).toBeGreaterThan(0)
  await confirm.locator('#modal-footer-ok').click()
  const failure = page.locator('[data-id="modalDialogContainer"]'); await expect(failure).toContainText(message.en); await expect(failure).not.toContainText('QuotaExceededError')
  expect(await readSavedFile(page, path)).toBe('before real quota')
  await failure.locator('#modal-footer-ok').click(); await page.evaluate(() => localStorage.removeItem('qa269-isolated-fill'))
  await gotoHome(page); await page.goto('/#gist=' + id, { waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="modalDialogContainer"] #modal-footer-ok').click(); await expect.poll(() => readSavedFile(page, path)).toBe('after real quota')
})

for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA250 #232 ${locale} repeated new-project quota failures create no empty workspaces`, { tag: '@gate' }, async ({ page }) => {
    await quotaInjection(page); await blockCompilerSources(page); await gotoHome(page); await enableTools(page)
    const original = await page.locator('#workspacesSelect').inputValue()
    const names = () => page.locator('#workspacesSelect option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).sort())
    const before = await names()
    const pending = page.waitForEvent('download')
    await page.locator('[data-id="landingProjectBundleExport"]').click(); await page.locator('#modal-footer-ok').click()
    const bytes = readFileSync((await (await pending).path())!)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const upload = async (name: string) => {
      const chooser = page.waitForEvent('filechooser')
      await page.locator('[data-id="landingProjectBundleImport"]').click()
      await (await chooser).setFiles({ name: 'qa232-new-project.json', mimeType: 'application/json', buffer: bytes })
      await page.locator('[data-id="landingProjectBundleWorkspaceName"]').fill(name)
    }
    await page.evaluate(() => sessionStorage.setItem('qa269-full', 'yes'))
    for (const name of ['qa232-failed-one', 'qa232-failed-two']) {
      await upload(name); await page.locator('#modal-footer-ok').click()
      const failure = page.locator('[data-id="modalDialogContainer"]')
      await expect(failure).toContainText(message[locale]); await failure.locator('#modal-footer-ok').click()
      await expect(page.locator('#workspacesSelect')).toHaveValue(original)
      expect(await names()).toEqual(before)
    }
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#workspacesSelect')).toHaveValue(original)
    expect(await names()).toEqual(before)
    await enableTools(page); await page.evaluate(() => sessionStorage.removeItem('qa269-full'))
    await upload('qa232-recovered'); await page.locator('#modal-footer-ok').click()
    await expect(page.locator('#workspacesSelect')).toHaveValue('qa232-recovered')
    // Selecting the new destination precedes the asynchronous file writes.
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '[]').find((entry: any) => entry.workspace === 'qa232-recovered')?.state, journal)).toBe('completed')
    const imported = JSON.parse(bytes.toString()).source.files
    for (const path of Object.keys(imported)) expect(await readSavedFile(page, path)).toBe(imported[path])
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#workspacesSelect')).toHaveValue('qa232-recovered')
    for (const path of Object.keys(imported)) expect(await readSavedFile(page, path)).toBe(imported[path])
  })
}
