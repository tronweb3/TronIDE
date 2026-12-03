import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, readSavedFile } from './helpers'
const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle')
const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle')
const { createSyncEnvelope } = require('../../../libs/remix-code-reader/src/services/tron-encrypted-sync')
const content = '// Synthetic preview recovery content; no transaction or remote source.'
const bundle = createWorkspaceBundle({ workspaceName: 'qa254-source', files: { 'QA254.sol': content } })
async function advanced (page: Page) {
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}
async function upload (page: Page, kind: string, refusal = false) {
  const chooser = page.waitForEvent('filechooser')
  await page.locator(`[data-id="landing${kind}BundleImport"]`).click()
  await (await chooser).setFiles({ name: 'qa254.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(kind === 'Project' ? createTronProjectBundle({ workspace: refusal ? createWorkspaceBundle({ workspaceName: 'qa254-source', files: { 'localhost/QA254.sol': content } }) : bundle }) : bundle)) })
}
for (const kind of ['Workspace', 'Project']) {
  for (const [locale, contextMessage, browserMessage] of [
    ['en', 'The workspace changed while preparing the import preview.', 'Safe bundle imports require a browser workspace.'],
    ['zh-CN', '准备导入预览时工作区已更改。请重新预览。', '安全导入备份需要使用浏览器工作区。'],
    ['zh-TW', '準備匯入預覽時工作區已變更。請重新預覽。', '安全匯入備份需要使用瀏覽器工作區。']
  ]) {
    test(`QA250254 ${kind} ${locale} public preview refusal preserves files and allows fresh import @gate`, async ({ page }, info) => {
      await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
      const original = await page.locator('#workspacesSelect').inputValue()
      await page.locator('[data-id="workspaceCreate"]').click()
      await page.locator('#workspaceCreateName').fill('qa254-second')
      await page.locator('#wsTemplateSelect').selectOption('empty')
      await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
      await expect(page.locator('#workspacesSelect')).toHaveValue('qa254-second')
      await page.locator('#workspacesSelect').selectOption(original)
      await expect(page.locator('#workspacesSelect')).toHaveValue(original)
      await gotoHome(page); await advanced(page)
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      let held = false; let release!: () => void
      const wait = new Promise<void>(resolve => { release = resolve })
      // Production splitChunks assigns the validation module a numeric filename.
      // Delay the original response by its exported capability, never replace its source.
      if (kind === 'Workspace') {
        await page.route('**/*.js*', async route => {
          if (!/\/\d+\.[a-f0-9]+\.js(?:\?|$)/.test(route.request().url())) return route.continue()
          const response = await route.fetch(); const body = await response.body()
          if (body.includes(Buffer.from('previewWorkspaceBundleImport'))) { held = true; await wait }
          await route.fulfill({ response, body })
        })
      }
      try {
        if (kind === 'Workspace') {
          await upload(page, kind, true)
          await expect.poll(() => held).toBe(true)
          await page.locator('#workspacesSelect').selectOption('qa254-second')
          await expect(page.locator('#workspacesSelect')).toHaveValue('qa254-second')
          release()
        } else {
        // The project service preloads validation before capturing its context.
        // Use a valid provider-qualified path to reach the actual browser-only
        // guard without a daemon, injected Error, or patched product method.
          await page.locator('#workspacesSelect').selectOption('qa254-second')
          await upload(page, kind, true)
        }
        const dialog = page.locator('[data-id="modalDialogContainer"]')
        await expect(dialog).toBeVisible()
        const error = await dialog.textContent()
        expect(await page.evaluate(({ original }) => [original, 'qa254-second'].flatMap(name => ['QA254.sol', 'localhost/QA254.sol'].map(p => (window as any).remixFileSystem.existsSync(`/.workspaces/${name}/${p}`))), { original })).toEqual([false, false, false, false])
        await expect(page.locator(`[data-id="landing${kind}BundlePreview"]`)).toHaveCount(0)
        await dialog.locator('#modal-footer-ok').click()
        await gotoHome(page); await advanced(page); await upload(page, kind)
        await expect(page.locator(`[data-id="landing${kind}BundlePreview"]`)).toBeVisible()
        if (kind === 'Project') await page.locator('[data-id="landingProjectBundleDestination"]').selectOption('active')
        await page.locator('#modal-footer-ok').click()
        await expect(page.locator('[data-id="modalDialogContainer"]')).toHaveCount(0)
        expect(await readSavedFile(page, 'QA254.sol')).toBe(content)
        await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page)
        expect(await readSavedFile(page, 'QA254.sol')).toBe(content)
        await info.attach('preview-refusal', { body: JSON.stringify({ kind, locale, original, destination: 'qa254-second', error, restoredBytes: content }), contentType: 'application/json' })
        expect(error).toContain(kind === 'Workspace' ? contextMessage : browserMessage)
      } finally { release() }
    })
  }
}

test('QA250254 actual encrypted restore preserves the unlocked key after preview refusal and permits recovery @gate', async ({ page }, info) => {
  const phrase = 'qa254-disposable-local-backup'
  const salt = Buffer.alloc(16, 54).toString('base64')
  const outbox = 'tronide.encrypted-sync.outbox.v1'
  const envelope = async (file: string) => createSyncEnvelope(createWorkspaceBundle({ workspaceName: 'qa254-encrypted', files: { [file]: content } }), { passphrase: phrase, salt })
  const refused = await envelope('localhost/QA254.sol'); const good = await envelope('QA254.sol')
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  const current = await page.locator('#workspacesSelect').inputValue()
  const before = await page.evaluate(key => localStorage.getItem(key), outbox)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  await page.locator('[data-id="encryptedSyncAdvanced"] summary').click()
  await page.locator('[data-id="encryptedSyncSalt"]').fill(salt)
  await page.locator('[data-id="encryptedSyncPassphrase"]').fill(phrase)
  await page.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(page.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled()
  const restore = async (value: object) => {
    const chooser = page.waitForEvent('filechooser'); await page.locator('[data-id="encryptedSyncRestore"]').click()
    await (await chooser).setFiles({ name: 'qa254-encrypted.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([{ envelope: value }])) })
  }
  await restore(refused)
  const status = page.locator('[data-id="encryptedSyncStatus"]')
  await expect(status).toHaveText('Safe bundle imports require a browser workspace.')
  await expect(page.locator('[data-id="encryptedRestorePreview"]')).toHaveCount(0)
  await expect(page.locator('[data-id="encryptedRestorePassphrase"]')).toHaveCount(0)
  expect(await page.evaluate(current => ['QA254.sol', 'localhost/QA254.sol'].map(p => (window as any).remixFileSystem.existsSync(`/.workspaces/${current}/${p}`)), current)).toEqual([false, false])
  const copies: Record<string, string | null> = {}
  for (const locale of ['zh-CN', 'zh-TW', 'en']) { await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale); copies[locale] = await status.textContent() }
  await expect(page.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled()
  expect(await page.evaluate(key => localStorage.getItem(key), outbox)).toBe(before)
  await restore(good)
  await expect(page.locator('[data-id="encryptedRestorePreview"]')).toBeVisible()
  await expect(page.locator('[data-id="encryptedRestorePassphrase"]')).toHaveCount(0)
  await page.locator('#modal-footer-ok').click()
  await expect(status).toHaveText('Restored 1 file(s); skipped 0 existing file(s).')
  expect(await readSavedFile(page, 'QA254.sol')).toBe(content)
  expect(await page.evaluate(key => localStorage.getItem(key), outbox)).toBe(before)
  await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page)
  expect(await readSavedFile(page, 'QA254.sol')).toBe(content)
  await info.attach('encrypted-preview-refusal', { body: JSON.stringify({ copies, sameKeyRecovery: true, bytes: content, outboxUnchanged: true }), contentType: 'application/json' })
  expect(copies).toEqual({ en: 'Safe bundle imports require a browser workspace.', 'zh-CN': '安全导入备份需要使用浏览器工作区。', 'zh-TW': '安全匯入備份需要使用瀏覽器工作區。' })
})
