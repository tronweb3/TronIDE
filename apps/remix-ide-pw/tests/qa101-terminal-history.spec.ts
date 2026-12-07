import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'

test('@gate terminal history restores the complete typed draft', async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  const toggle = page.locator('[data-id="terminalToggleIcon"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  const input = page.locator('#terminalCliInput')
  await input.fill('1 + 1')
  await input.press('Enter')
  await expect(page.locator('#journal').getByText('2', { exact: true })).toBeVisible()

  for (const draft of ['draft-42', 'x', '']) {
    await input.fill('')
    if (draft) await input.pressSequentially(draft)
    // Preserve typed draft bytes. An empty contenteditable may expose its
    // placeholder <br> as a newline, which is not user-entered content.
    const original = await input.innerText()
    await input.press('ArrowDown')
    expect((await input.innerText()).trim()).toBe(draft)
    await input.press('ArrowUp')
    await expect(input).toHaveText('1 + 1')
    await input.press('ArrowDown')
    if (draft) expect(await input.innerText()).toBe(original)
    else expect((await input.innerText()).trim()).toBe('')
  }

  await input.fill('2 + 2')
  await input.press('Enter')
  await expect(page.locator('#journal').getByText('4', { exact: true })).toBeVisible()
  await input.press('ArrowUp')
  await expect(input).toHaveText('2 + 2')
  await input.press('ArrowUp')
  await expect(input).toHaveText('1 + 1')
})
