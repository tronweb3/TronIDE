import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, blockCompilerSources, ensureFilePanel, ensureSidePanel, expandRunModule, readSavedFile } from './helpers'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

const safe: Record<string, string> = {
  ...Object.fromEntries(['Please enter your password', 'Password:', 'Contraseña', '请输入私钥', 'Mnemonic phrase'].map((value, i) => [`labels-${i}.json`, JSON.stringify({ password: value })])),
  'Commit.sol': `contract Commit { bytes32 constant PRIVATE_KEY_HASH = 0x${'ab'.repeat(32)}; bytes32 constant apiKeyHash = 0x${'cd'.repeat(32)}; }`,
  'README.md': 'apiKey=replace_with_your_api_key\nAPI_KEY=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  'dynamic.ts': 'const apiKey = token; const password = process.env.PASSWORD;'
}
const privateFiles: Record<string, string> = {
  'deploy.env.txt': 'PASSWORD=secret',
  'template.ts': 'const environment = `\nETHERSCAN_API_KEY=' + 'Q'.repeat(34) + '\n`;',
  'template.py': 'environment = """\nPASSWORD=qamarkerHunter2\n"""',
  'setter.js': 'setPassword("Please enter your password")',
  'settings.js': 'const apiKey = "synthetic-real-looking-token";',
  'short-hash.js': 'const apiKeyHash = "0x' + 'a'.repeat(63) + '";'
}
async function setup (page: Page, name: string) {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(Object.entries({ ...safe, ...privateFiles }).map(([name, content]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })))
  for (const [path, content] of Object.entries({ ...safe, ...privateFiles })) await expect.poll(() => readSavedFile(page, path)).toBe(content)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
}
async function jsonDownload (page: Page, action: () => Promise<unknown>) {
  const download = page.waitForEvent('download')
  await action()
  return JSON.parse(await readFile((await (await download).path())!, 'utf8'))
}
async function originals (page: Page) {
  for (const [path, content] of Object.entries(privateFiles)) expect(await readSavedFile(page, path)).toBe(content)
}

test('QA250 #54-57 portable export preserves public labels and commitments but excludes embedded env credentials', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(90000)
  await setup(page, 'qa250-values-portable')
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const bundle = await jsonDownload(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  expect(bundle.files).toEqual(safe)
  await expect(page.locator('body')).toContainText('credential-shaped content')
  await originals(page)
  await info.attach('privacy-export-boundary', { body: JSON.stringify({ included: Object.keys(bundle.files), excluded: Object.keys(privateFiles) }), contentType: 'application/json' })
})

test('QA250 #54-57 encrypted backup uses the same public and private literal boundary without deleting originals', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  await setup(page, 'qa250-values-encrypted')
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  const card = page.locator('[data-id="encryptedSyncCard"]'); const passphrase = 'synthetic-qa250-backup-passphrase'
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill(passphrase)
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled()
  await card.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Excluded 6 item(s)')
  await expect(card.locator('[data-id="encryptedSyncOmissions"]')).toContainText('credential-shaped content')
  const queue = await jsonDownload(page, () => card.locator('[data-id="encryptedSyncDownload"]').click())
  const payload = await decryptSyncPayload(queue[0].envelope, { passphrase })
  expect(payload.files).toEqual(safe)
  await originals(page)
})
