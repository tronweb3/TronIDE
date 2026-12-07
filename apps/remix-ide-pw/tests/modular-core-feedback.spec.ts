import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, treeItem, blockCompilerSources, expandRunModule, dismissWelcomeModal, useBuiltinCompiler } from './helpers'

test('B03: unreadable transaction history reports an error, refresh recovers the preserved record', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(() => {
    const key = 'tronide.tron.transaction-history.v1'
    localStorage.setItem(key, JSON.stringify([{ id: 'qa-preserved-history', provider: 'vm', networkId: 'vm', sessionId: 'previous', workspace: 'default_workspace', status: 'success', lifecycleStatus: 'success', contractName: 'Preserved transaction', createdAt: 1790784000000, events: [] }]))
    ;(window as any).qaBlockHistoryRead = true
    const get = Storage.prototype.getItem
    Storage.prototype.getItem = function (k) {
      if (k === key && (window as any).qaBlockHistoryRead) throw new DOMException('QA denied read', 'SecurityError')
      return get.call(this, k)
    }
  })
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await expandRunModule(page, 'transactionHistoryCard')
  await expect(page.locator('[data-id="transactionHistoryError"]')).toContainText('Refresh to try again')
  await expect(page.locator('[data-id="transactionHistoryCount"]')).toBeEmpty()
  await expect(page.locator('[data-id="transactionHistoryList"]')).not.toContainText('No transactions')
  await page.evaluate(() => { (window as any).qaBlockHistoryRead = false })
  await page.locator('[data-id="transactionHistoryRefresh"]').click()
  await expect(page.locator('[data-id="transactionHistoryError"]')).toHaveCount(0)
  await expect(page.locator('[data-id="transactionHistoryCount"]')).toContainText('Showing 1')
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1')!).length)).toBe(1)
})

test('B04/B06: toolbar is keyboard reachable and restored compiler targets the active source', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  await ensureFilePanel(page)
  await expect(page.locator('[data-id="tabProxyCompileCurrent"]')).toBeDisabled()
  const file = page.locator(treeItem('contracts/1_Storage.sol'))
  if (!await file.isVisible()) await page.locator(treeItem('contracts')).click()
  await file.click()
  const compile = page.locator('[data-id="tabProxyCompileCurrent"]')
  await expect(compile).toBeEnabled()
  await expect(compile).toHaveAccessibleName('Compile contracts/1_Storage.sol')
  await compile.focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Zoom out', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true })
  await expect(zoomIn).toBeFocused()
  const font = () => page.locator('#input').evaluate(e => parseFloat(getComputedStyle(e).fontSize))
  const size = await font()
  await page.keyboard.press('Enter')
  await expect.poll(font).toBe(size + 1)
  await page.getByRole('button', { name: 'Zoom out', exact: true }).press('Space')
  await expect.poll(font).toBe(size)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await expect(page.locator('.ace_text-input')).toHaveAttribute('aria-label', 'Code editor: contracts/1_Storage.sol')
  await page.locator('#icon-panel div[plugin="solidity"]').click()
  await useBuiltinCompiler(page)
  await expect(page.locator('[data-id="compilerContainerCompileBtn"]')).toContainText('1_Storage.sol')
  await compile.press('Enter')
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 30_000 })
  // The shortcut follows the active tab, not a stale source behind Home.
  await page.locator('remix-tab[id="home"] .title').click()
  await expect(compile).toBeDisabled()
  await expect(compile).toHaveAccessibleName('Open a .sol or .yul tab to compile')
  await page.locator('remix-tab[id$="/contracts/1_Storage.sol"] .title').click()
  await expect(compile).toBeEnabled()
  await expect(compile).toHaveAccessibleName('Compile contracts/1_Storage.sol')
})

for (const [locale, message] of [['zh-CN', '请输入完整的'], ['zh-TW', '請輸入完整的']]) test(`B07: owned Git URL feedback follows ${locale} without creating a workspace`, { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  const workspace = await page.locator('[data-id="workspacesSelect"]').inputValue()
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
  await page.locator('#icon-panel div[plugin="gitPanel"]').click()
  await page.locator('[data-id="gitCloneUrl"]').fill('not-a-url')
  await page.locator('[data-id="gitClone"]').click()
  await expect(page.locator('[data-id="gitStatus"]')).toContainText(message)
  await ensureFilePanel(page)
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(workspace)
})
