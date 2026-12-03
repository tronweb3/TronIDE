import { test, expect } from '@playwright/test'
import { dismissWelcomeModal, ensureFilePanel, ensureSidePanel, readSavedFile } from './helpers'

test('QA250 ordinary incomplete library recording is rejected before replay and kept editable', async ({ page }) => {
  await page.goto('/')
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30000 })
  await ensureFilePanel(page)
  const content = JSON.stringify({
    transactions: [{
      timestamp: 1,
      record: { type: 'constructor', linkReferences: { 'contracts/Math.sol': { Math: [{ start: 0, length: 20 }] } } }
    }],
    linkReferences: { 'contracts/Math.sol:Math': '<address>' }
  })
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'library-address.json', mimeType: 'application/json', buffer: Buffer.from(content) })
  await expect.poll(() => readSavedFile(page, 'library-address.json')).toBe(content)
  await page.locator('[data-id="treeViewLitreeViewItemlibrary-address.json"]').click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  const replay = page.locator('button.runtransaction')
  if (!await replay.isVisible()) {
    await page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' }).locator('i[class*="arrow"]').first().click()
  }
  await expect(replay).toBeEnabled()
  await replay.click()
  const modal = page.locator('.modal-dialog:visible')
  await expect(modal).toContainText('Set the address for library "contracts/Math.sol:Math" before replaying.')
  await expect(page.locator('[data-id="recorderDeployFlowStep"]')).toHaveCount(0)
  await expect(page.locator('.instance')).toHaveCount(0)
  expect(await readSavedFile(page, 'library-address.json')).toBe(content)
  await modal.locator('.modal-ok').click()
  await expect(replay).toBeEnabled()
})
