import { test, expect, Page } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'

async function search (page: Page, include: string) {
  await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  await page.locator('[data-id="globalSearchInclude"]').fill(include)
  await page.locator('[data-id="globalSearchInput"]').fill('QACOUNT')
}
const badge = (page: Page) => page.locator('#icon-panel [plugin="globalSearch"] i[title]')

for (const count of [999, 1000, 1001]) {
  test(`search ${count} hits keeps the actual count in the sidebar and replacement safety`, { tag: '@gate' }, async ({ page }) => {
    await blockCompilerSources(page)
    await gotoHome(page)
    const original = Array(count).fill('QACOUNT').join('\n')
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'count.txt', mimeType: 'text/plain', buffer: Buffer.from(original) })
    await expect(page.locator('[data-id="treeViewLitreeViewItemcount.txt"]')).toBeVisible()
    await search(page, 'count.txt')
    const label = `${Math.min(count, 1000)}${count > 1000 ? '+' : ''}`
    await expect(page.locator('[data-id="globalSearchMeta"]')).toContainText(`${label} results in 1`)
    await expect(badge(page)).toHaveText(label)
    await expect(badge(page)).toHaveAttribute('title', `${label} search results`)
    await page.locator('[data-id="globalSearchToggleReplace"]').click()
    await page.locator('[data-id="globalSearchReplaceInput"]').fill('CHANGED')
    await expect(page.locator('[data-id="globalSearchReplaceMeta"]')).toContainText(`Replace preview: ${Math.min(count, 1000)} matches`)
    if (count > 1000) {
      await expect(page.locator('[data-id="globalSearchApplyReplace"]')).toBeDisabled()
      await expect(page.locator('[data-id="globalSearchReplaceIncomplete"]')).toBeVisible()
    } else await expect(page.locator('[data-id="globalSearchApplyReplace"]')).toBeEnabled()
    expect(await page.evaluate(() => String((window as any).remixFileSystem.readFileSync('/.workspaces/default_workspace/count.txt', 'utf8')))).toBe(original)
  })
}

test('exactly 200 matching files is a complete 200-result count, not 200+', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(120000)
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(Array.from({ length: 200 }, (_, i) => ({
    name: `part-${String(i).padStart(3, '0')}.txt`, mimeType: 'text/plain', buffer: Buffer.from('QACOUNT')
  })))
  await expect(page.locator('[data-id="treeViewLitreeViewItempart-199.txt"]')).toBeVisible({ timeout: 60000 })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await search(page, 'part-*.txt')
  await expect(page.locator('[data-id="globalSearchMeta"]')).toContainText('200 results in 200 files')
  await expect(badge(page)).toHaveText('200')
  await expect(badge(page)).toHaveAttribute('title', '200 search results')
})
