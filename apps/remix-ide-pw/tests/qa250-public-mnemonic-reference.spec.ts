import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { wordlists } from 'ethers'
import { blockCompilerSources, gotoHome, ensureFilePanel, readSavedFile } from './helpers'

test('QA250 #85 public wordlist and Ganache reference export without leaking private tails', async ({ page }) => {
  // Complete public dictionary and deterministic development fixture, not user secrets.
  const dictionary = Array.from({ length: 2048 }, (_, i) => wordlists.en.getWord(i)).join('\n') + '\n'
  const development = 'myth like bonus scare over problem client lizard pioneer submit female collect'
  const privateExample = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
  const publicFiles = {
    'english.txt': dictionary,
    'README.md': 'Ganache development reference:\n' + development,
    'public.txt': 'Public project documentation.'
  }
  const protectedFiles = {
    'private-notes.txt': privateExample,
    'reference-with-tail.txt': dictionary + '\napiKey="synthetic-credential";',
    'readme-with-tail.md': development + '\n' + privateExample.split(' ').join(', ')
  }
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill('qa250-public-reference')
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-public-reference')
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
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-public-reference')
})
