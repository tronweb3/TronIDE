import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { blockCompilerSources, gotoHome, ensureFilePanel, readSavedFile } from './helpers'

test('QA250 #86 period-terminated private hex stays excluded from portable exports', async ({ page }) => {
  // Synthetic public test marker, never used for wallet operations.
  const marker = 'ab'.repeat(32)
  const publicFiles = {
    'README.md': `Public transaction: 0x${marker}.`,
    'roles.sol': `contract Roles { bytes32 constant ROLE = 0x${marker}; }`,
    'hashes.txt': `Use privateKeyHash: 0x${marker}.`
  }
  const protectedFiles = {
    'private-readme.md': `Use privateKey: 0x${marker}. Then run tronbox migrate.`,
    'private-guide.txt': `Set PRIVATE_KEY=0x${marker}.`,
    'notes.txt': `PRIVATE_KEY = 0x${marker}.`
  }
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill('qa250-hex-boundaries')
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-hex-boundaries')
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(Object.entries({ ...publicFiles, ...protectedFiles }).map(([name, content]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })))
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 10000 }),
    page.locator('[data-id="landingWorkspaceBundleExport"]').click()
  ])
  const bundle = JSON.parse(await readFile((await download.path())!, 'utf8'))
  expect(bundle.files).toEqual(publicFiles)
  for (const [name, content] of Object.entries(protectedFiles)) {
    await expect(page.locator('body')).toContainText(name + ': credential-shaped content')
    expect(await readSavedFile(page, name)).toBe(content)
  }
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-hex-boundaries')
})
