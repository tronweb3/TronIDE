import { expect, test } from '@playwright/test'
import { blockCompilerSources, ensureSidePanel, gotoHome } from './helpers'

test('QA250 modal editable arrows after body focus preserve cursor and footer selection @gate', async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#remixRunSignMsg').click()
  const prompt = page.getByRole('dialog', { name: 'Sign a message', exact: true })
  const input = prompt.getByRole('textbox')
  const message = 'QA250 input cursor — not signed'
  await input.fill(message)
  await prompt.locator('#modal-body-id').click({ position: { x: 4, y: 4 } })
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()
  await input.press('End')
  await input.press('ArrowLeft')
  expect(await input.evaluate((node: HTMLTextAreaElement) => node.selectionStart)).toBe(message.length - 1)
  await input.press('ArrowRight')
  expect(await input.evaluate((node: HTMLTextAreaElement) => node.selectionStart)).toBe(message.length)
  await expect(prompt.locator('#modal-footer-ok')).toHaveClass(/btn-dark/)
  // The signing prompt is multiline: Enter must retain its newline behavior.
  await input.press('Enter')
  await expect(input).toHaveValue(message + '\n')
  await prompt.locator('#modal-footer-ok').click()
  const confirmation = page.getByRole('dialog', { name: 'Confirm message signature', exact: true })
  await expect(confirmation).toBeVisible()
  // Only navigate/cancel; do not create any signature or invoke a wallet.
  await page.keyboard.press('Escape')
  await expect(confirmation).toHaveCount(0)
})

test('QA250 double click cannot confirm the following dialog @gate', async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#remixRunSignMsg').click()
  const prompt = page.getByRole('dialog', { name: 'Sign a message', exact: true })
  await prompt.getByRole('textbox').fill('QA250 double-click guard — not signed')
  await prompt.locator('#modal-footer-ok').dblclick()
  const confirmation = page.getByRole('dialog', { name: 'Confirm message signature', exact: true })
  await expect(confirmation).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(confirmation).toHaveCount(0)
})
