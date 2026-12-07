/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page } from '@playwright/test'
import { gotoHome, blockCompilerSources, readSavedFile } from './helpers'
import fs from 'node:fs'

async function advanced(page: Page) {
  await page.locator('#header-panel').getByRole('button', { name: 'Home', exact: true }).click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
}
async function roundTripPreview(page: Page) {
  await advanced(page)
  const pending = page.waitForEvent('download')
  await page.locator('[data-id="landingProjectBundleExport"]').click()
  await page.locator('#modal-footer-ok').click()
  const bytes = fs.readFileSync((await (await pending).path())!)
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-id="landingProjectBundleImport"]').click()
  await (await chooser).setFiles({ name: 'project.json', mimeType: 'application/json', buffer: bytes })
  await expect(page.locator('[data-id="landingProjectBundlePreview"]')).toBeVisible()
}
test.beforeEach(async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
})

test('R5-10: import labels focus and accessibly name their controls', async ({ page }, info) => {
  await roundTripPreview(page)
  for (const [id, label] of [
    ['landingProjectBundleWorkspaceName', 'Workspace name (optional)'],
    ['landingProjectBundleConflict', 'Conflict policy for active workspace']
  ]) {
    await page.locator(`label[for="${id}"]`).click()
    await expect(page.getByLabel(label, { exact: true })).toBeFocused()
  }
  await page
    .locator('[data-id="landingProjectBundlePreview"]')
    .screenshot({ path: info.outputPath('import-labels.png') })
})

test('R5-11: a valid 80-character workspace reimports using the default destination', async ({ page }, info) => {
  const name = 'r5-' + 'a'.repeat(77)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill(name)
  await page.locator('[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(name)
  await page
    .locator('[data-id="fileExplorerFileUpload"]')
    .setInputFiles({ name: 'README.md', mimeType: 'text/plain', buffer: Buffer.from('R5 long-name source') })
  await roundTripPreview(page)
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: /Imported/ })).toBeVisible()
  const imported = await page.locator('[data-id="workspacesSelect"]').inputValue()
  expect(imported).not.toBe(name)
  expect(imported.length).toBeLessThanOrEqual(80)
  expect(await readSavedFile(page, 'README.md')).toBe('R5 long-name source')
  await page.locator('[data-id="headerWorkspaceDropdown"]').screenshot({ path: info.outputPath('imported-name.png') })
})
