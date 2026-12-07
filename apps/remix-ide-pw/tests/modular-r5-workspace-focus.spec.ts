import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources, readSavedFile } from './helpers'
test('upload after a workspace switch targets the current workspace root, not the previous folder', async ({
  page
}, info) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill('r5-upload-b')
  await page.locator('[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue('r5-upload-b')
  await page.locator('[data-id="workspacesSelect"]').selectOption('default_workspace')
  await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await page.locator('[data-id="workspacesSelect"]').selectOption('r5-upload-b')
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toHaveText('r5-upload-b')
  await page
    .locator('[data-id="fileExplorerFileUpload"]')
    .setInputFiles({ name: 'current.txt', mimeType: 'text/plain', buffer: Buffer.from('R5 CURRENT ROOT') })
  await expect(page.locator('[data-id="treeViewLitreeViewItemcurrent.txt"]')).toBeVisible({ timeout: 6000 })
  expect(await readSavedFile(page, 'current.txt')).toBe('R5 CURRENT ROOT')
  await page
    .locator('[data-id="filePanelFileExplorerTree"]')
    .screenshot({ path: info.outputPath('current-workspace.png') })
})
