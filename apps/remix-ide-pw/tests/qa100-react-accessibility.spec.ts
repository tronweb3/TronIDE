import { test, expect } from '@playwright/test'
import { blockCompilerSources, ensureFilePanel, ensureSidePanel, gotoHome } from './helpers'

test('QA100 React file-operation notices are announced and keyboard dismissible', { tag: '@gate' }, async ({ page }, info) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureFilePanel(page)
  for (const [locale, closeName] of [['en', 'Close'], ['zh-CN', '关闭']]) {
    await page.locator('#headerInterfaceLanguage').selectOption(locale)
    const row = page.locator('[data-path="contracts/1_Storage.sol"]')
    await row.click({ button: 'right' })
    await page.locator('#menuitemcopy').click()
    const toast = page.locator('.remixui_tooltip[data-shared="tooltipPopup"]').filter({ hasText: '1_Storage.sol' })
    await expect(toast).toBeVisible()
    await info.attach(`semantics-${locale}`, { body: JSON.stringify(await toast.evaluate(el => ({ role: el.getAttribute('role'), live: el.getAttribute('aria-live'), button: el.querySelector('button')?.outerHTML }))), contentType: 'application/json' })
    await expect.soft(toast).toHaveAttribute('role', 'status', { timeout: 1000 })
    await expect.soft(toast).toHaveAttribute('aria-live', 'polite', { timeout: 1000 })
    const close = toast.locator('[data-id="tooltipCloseButton"]')
    await expect.soft(close).toHaveAccessibleName(closeName, { timeout: 1000 })
    await close.focus()
    await close.press('Enter')
    await expect(toast).toBeHidden()
    await expect(row).toBeVisible()
  }
})

test('QA100 custom compiler URL has an input label and invalid URLs remain rejected', { tag: '@gate' }, async ({ page }, info) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  const before = await page.locator('#versionSelector').inputValue()
  let forbiddenRequests = 0
  page.on('request', request => { if (request.url().startsWith('https://qa100.invalid/')) forbiddenRequests++ })
  await page.getByRole('button', { name: 'Add a custom compiler with URL', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a custom compiler', exact: true })
  const input = dialog.locator('[data-id="modalDialogCustomPromptCompiler"]')
  await info.attach('input-semantics', { body: await input.evaluate(el => el.outerHTML), contentType: 'text/plain' })
  await expect.soft(input).toHaveAccessibleName('URL', { timeout: 1000 })
  await input.fill('https://qa100.invalid/soljson.js')
  await input.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.locator('#versionSelector')).toHaveValue(before)
  await page.getByRole('button', { name: 'Add a custom compiler with URL', exact: true }).click()
  await input.fill('https://qa100.invalid/soljson.js')
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(page.locator('.remixui_tooltip')).toContainText('Custom compiler URL not allowed')
  await expect(page.locator('#versionSelector')).toHaveValue(before)
  expect(forbiddenRequests).toBe(0)
})

test('QA100 identical file notices can reappear after expiry and do not erase newer messages', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureFilePanel(page)
  const toast = page.locator('.remixui_tooltip[data-shared="tooltipPopup"]').filter({ hasText: 'Copied to clipboard contracts/' })
  async function copyFile (name: string) {
    await page.locator(`[data-path="contracts/${name}"]`).click({ button: 'right' })
    await page.locator('#menuitemcopy').click()
    await page.mouse.move(300, 100)
    await expect(toast).toContainText(name)
  }
  await copyFile('1_Storage.sol')
  await expect(toast).toBeHidden({ timeout: 12_000 })
  await copyFile('1_Storage.sol')
  // A new message during the old one's hide animation owns its own timer.
  await expect(toast).toHaveClass(/remixui_animateTop/, { timeout: 10_000 })
  await copyFile('2_Owner.sol')
  await page.waitForTimeout(2000)
  await expect(toast).toBeVisible()
  await expect(toast).toContainText('2_Owner.sol')
})
