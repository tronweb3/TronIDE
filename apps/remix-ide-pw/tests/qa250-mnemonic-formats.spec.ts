import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { blockCompilerSources, gotoHome, ensureFilePanel, readSavedFile } from './helpers'

test('QA250 #84 structured mnemonic files are excluded without changing the original workspace', async ({ page }) => {
  // Published BIP39 test data, never a real wallet.
  const words = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ')
  const protectedFiles = {
    'numbered.txt': words.map((word, i) => `${i + 1}. ${word}`).join('\n'),
    'parentheses.txt': words.map((word, i) => `(${i + 1}) ${word}`).join('\n'),
    'commas.txt': words.join(', '),
    'chinese-commas.txt': words.join('，'),
    'array.json': JSON.stringify(words),
    'quoted.txt': words.map(word => `'${word}'`).join(' '),
    'smart-quotes.txt': words.map(word => `“${word}”`).join(' '),
    'table.md': words.map((word, i) => `| ${i + 1} | ${word} |`).join('\n')
  }
  const publicFiles = { 'README.md': 'Public project documentation.', 'invalid-checksum.txt': Array(12).fill('zoo').join(', ') }
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill('qa250-layout')
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-layout')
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
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-layout')
})
