import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { blockCompilerSources, gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, readSavedFile } from './helpers'

test('QA250 #53 quote-heavy public files export while a later credential stays excluded', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(90000)
  const files = {
    'single.txt': String.raw`\\'`.repeat(21846).slice(0, 65536),
    'double.txt': String.raw`\\"`.repeat(21846).slice(0, 65536),
    // The UI export limit is 400,000 characters per file; the 1 MB scanner
    // boundary is checked separately in the isolated source process.
    'glob.txt': 'build/*'.repeat(50000)
  }
  const protectedContent = files['single.txt'] + '\napiKey = process.env.KEY || "synthetic-token";'
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill('qa250-scan')
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-scan')
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(Object.entries({ ...files, 'fallback.js': protectedContent }).map(([name, content]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })))
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const download = page.waitForEvent('download', { timeout: 15000 })
  await page.locator('[data-id="landingWorkspaceBundleExport"]').click()
  const bundle = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
  expect(bundle.files).toEqual(files)
  await expect(page.locator('body')).toContainText('fallback.js: credential-shaped content')
  expect(await readSavedFile(page, 'fallback.js')).toBe(protectedContent)
  await info.attach('portable-export', { body: JSON.stringify({ lengths: Object.fromEntries(Object.entries(bundle.files).map(([name, value]) => [name, String(value).length])), excluded: ['fallback.js'] }), contentType: 'application/json' })
})

test('QA250 #58 DApp Check distinguishes identifiers, ambiguous hex and literal credentials', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await card.locator('[data-id="dappContractName"]').fill('Counter')
  await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }]))
  page.on('dialog', dialog => dialog.accept())
  await card.locator('[data-id="dappGenerate"]').click()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const original = await readSavedFile(page, 'tronide-dapp/app.js')
  const inspect = async (extra: string) => {
    await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/app.js', content, 'utf8'), original + '\n' + extra)
    await card.locator('[data-id="dappInspect"]').click()
  }
  for (const extra of ['apiKey = token', 'apiKey = token;']) {
    await inspect(extra)
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Project files checked: 6 files')
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).not.toContainText('unprefixed 32-byte value')
    await expect(card.locator('[data-id="dappOpenPreview"]')).toBeEnabled()
  }
  await inspect('const hash = "' + 'ab'.repeat(32) + '";')
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('unprefixed 32-byte value')
  await inspect('const apiKey = "synthetic-token";')
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Invalid DApp project')
  await expect(card.locator('[data-id="dappOpenPreview"]')).toBeDisabled()
  await inspect('apiKey = token')
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Project files checked: 6 files')
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).not.toContainText('unprefixed 32-byte value')
  await expect(card.locator('[data-id="dappOpenPreview"]')).toBeEnabled()
})
