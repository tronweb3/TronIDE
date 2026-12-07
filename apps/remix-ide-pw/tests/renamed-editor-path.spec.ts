import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, treeItem, blockCompilerSources, setEditorText, readSavedFile } from './helpers'

for (const folder of [true, false]) test(`B02: ${folder ? 'folder' : 'file'} rename retains one relative editor path and saves it`, { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureFilePanel(page)
  const file = page.locator(treeItem('contracts/1_Storage.sol'))
  if (!await file.isVisible()) await page.getByText('contracts', { exact: true }).click()
  await file.click()
  await page.getByText(folder ? 'contracts' : '1_Storage.sol', { exact: true }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
  const name = page.getByRole('textbox', { name: folder ? 'Folder name' : 'File name', exact: true })
  await name.fill(folder ? 'renamed' : 'Renamed.sol')
  await name.press('Enter')
  const path = folder ? 'renamed/1_Storage.sol' : 'contracts/Renamed.sol'
  await expect(page.locator('remix-tab')).toHaveCount(2)
  // The file tab's canonical ID and Ace's label must refer to the same file.
  await expect(page.locator(`remix-tab[id="default_workspace/${path}"]`)).toHaveCount(1)
  await expect(page.locator('.ace_text-input')).toHaveAttribute('aria-label', `Code editor: ${path}`)
  const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract RenameRegression {}\n'
  await setEditorText(page, source)
  await page.keyboard.press('Control+S')
  await expect.poll(() => readSavedFile(page, path)).toBe(source)
  await page.locator(`remix-tab[id="default_workspace/${path}"] .close`).click()
  await expect(page.locator('remix-tab')).toHaveCount(1)
  if (folder && !await page.locator(treeItem(path)).isVisible()) await page.getByText('renamed', { exact: true }).click()
  await page.locator(treeItem(path)).click()
  await expect(page.locator('.ace_text-input')).toHaveAttribute('aria-label', `Code editor: ${path}`)
  await expect.poll(() => readSavedFile(page, path)).toBe(source)
})
