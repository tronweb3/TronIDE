import { test, expect, Page } from '@playwright/test'
import { gotoHome } from './helpers'

async function prepare(page: Page) {
  // Entirely local/isolated regression: no model, compiler CDN, wallet or RPC.
  await page.route('**/*', route => {
    const request = new URL(route.request().url())
    const allowed = new URL(process.env.TRONIDE_PW_BASE_URL || 'http://localhost:18080').origin
    return request.origin === allowed ? route.continue() : route.abort()
  })
  await gotoHome(page)
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerCreateWorkspace"]').click()
  await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill('review-source')
  await page.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('trc721-minimal')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue('review-source')
  await expect(page.locator('remix-tab[id$="TRC721Minimal.sol"]')).toBeVisible()
  const review = page.locator('[data-id="aiReviewModeToggle"]')
  if (!await review.isVisible()) {
    const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await settings.getAttribute('aria-expanded') === 'false') await settings.click()
  }
  await review.check()
  await expect(page.locator('[data-id="aiReviewModeStatus"]')).toContainText('Enabled:')
  return review
}

async function source(page: Page, workspace: string) {
  return page.evaluate(name => String((window as any).remixFileSystem.readFileSync(`/.workspaces/${name}/contracts/TRC721Minimal.sol`, 'utf8')), workspace)
}

async function readOnly(page: Page) {
  return page.evaluate(() => {
    const element = document.querySelector('.ace_editor') as any
    return element?.env?.editor?.getReadOnly()
  })
}

test('Review copy preserves original, creates editable bytes, and re-locks on returning', { tag: '@gate' }, async ({ page }) => {
  const review = await prepare(page)
  const before = await source(page, 'review-source')
  expect(await readOnly(page)).toBe(true)
  const dialogs: string[] = []
  page.on('dialog', async dialog => {
    dialogs.push(dialog.message())
    await dialog.accept(dialog.type() === 'prompt' ? 'experiment' : undefined)
  })
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click()
  const select = page.locator('select[data-id="workspacesSelect"]')
  await expect(select).toHaveValue(/^experiment-copy-[a-f0-9]{32}$/, { timeout: 20000 })
  const name = await select.inputValue()
  expect(dialogs).toHaveLength(2)
  expect(dialogs[1]).toContain('No scripts or transactions will run')
  expect(await source(page, name)).toBe(before)
  expect(await source(page, 'review-source')).toBe(before)
  await expect(review).not.toBeChecked()
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/TRC721Minimal.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await expect.poll(() => readOnly(page)).toBe(false)
  await select.selectOption('review-source')
  await expect(review).toBeChecked()
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await expect.poll(() => readOnly(page)).toBe(true)
  await page.locator('.ace_text-input').press('End')
  await page.keyboard.type('MUST_NOT_WRITE')
  expect(await source(page, 'review-source')).toBe(before)
  await page.screenshot({ path: `${test.info().outputDir}/review-return-protected.png` })
})

test('Cancelling the final copy preview creates no destination and keeps Review enabled', { tag: '@gate' }, async ({ page }) => {
  const review = await prepare(page)
  const before = await source(page, 'review-source')
  const names = await page.locator('select[data-id="workspacesSelect"] option').allTextContents()
  page.on('dialog', async dialog => {
    if (dialog.type() === 'prompt') await dialog.accept('cancelled')
    else await dialog.dismiss()
  })
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click()
  await expect(page.getByRole('alert').filter({ hasText: 'Workspace copy cancelled; no files were written.' })).toBeVisible()
  await expect(review).toBeChecked()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue('review-source')
  expect(await page.locator('select[data-id="workspacesSelect"] option').allTextContents()).toEqual(names)
  expect(await source(page, 'review-source')).toBe(before)
})
