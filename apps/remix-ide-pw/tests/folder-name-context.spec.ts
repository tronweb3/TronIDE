import { test, expect, Page } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'

async function parentFolder (page: Page, name: string) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.getByRole('button', { name: 'Create New Folder', exact: true }).click()
  const input = page.locator('div.remixui_items[contenteditable="true"]')
  await input.fill(name)
  await input.press('Enter')
  await expect(page.locator(`[data-path="${name}"]`)).toBeVisible()
}
async function newChild (page: Page, parent: string, cancel = false) {
  await page.locator(`[data-path="${parent}"]`).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'New Folder', exact: true }).click()
  const input = page.locator('div.remixui_items[contenteditable="true"]')
  await expect(input).toBeFocused()
  await input.fill('inside')
  await input.press(cancel ? 'Escape' : 'Enter')
}
async function children (page: Page, parent: string) {
  return page.evaluate(parent => {
    const fs = (window as any).remixFileSystem
    return {
      correct: fs.existsSync(`/.workspaces/default_workspace/${parent}/inside`) && fs.statSync(`/.workspaces/default_workspace/${parent}/inside`).isDirectory(),
      wrongRoot: fs.existsSync('/.workspaces/default_workspace/inside')
    }
  }, parent)
}
for (const parent of ['library', 'library.sol', 'library.js', 'library.json']) {
  test(`New Folder uses the actual ${parent} directory and survives reload`, { tag: '@gate' }, async ({ page }) => {
    await parentFolder(page, parent)
    await newChild(page, parent)
    await expect.poll(() => children(page, parent)).toEqual({ correct: true, wrongRoot: false })
    await expect(page.locator(`[data-path="${parent}/inside"]`)).toBeVisible()
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('#workspacesSelect').waitFor()
    expect(await children(page, parent)).toEqual({ correct: true, wrongRoot: false })
    await page.locator(`[data-path="${parent}"]`).click()
    await expect(page.locator(`[data-path="${parent}/inside"]`)).toBeVisible()
  })
}

test('cancelling New Folder inside a source-looking directory leaves no sibling or child', { tag: '@gate' }, async ({ page }) => {
  await parentFolder(page, 'cancel.sol')
  await newChild(page, 'cancel.sol', true)
  expect(await children(page, 'cancel.sol')).toEqual({ correct: false, wrongRoot: false })
  await expect(page.locator('div.remixui_items[contenteditable="true"]')).toHaveCount(0)
  await newChild(page, 'cancel.sol')
  await expect.poll(() => children(page, 'cancel.sol')).toEqual({ correct: true, wrongRoot: false })
})
