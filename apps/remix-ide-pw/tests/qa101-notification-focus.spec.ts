import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel, treeItem } from './helpers'

async function notification (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  // A real Home action owns the notification producer and persistence.
  await page.locator('[data-id="landingOpenGlobalSearchButton"]').click()
}

async function openFromKeyboard (page: Page) {
  const bell = page.locator('[data-id="headerNotificationsButton"]')
  await bell.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-id="headerNotificationsPanel"]')).toBeVisible()
}

test('QA101-UI-03: notification Escape and Clear return internal keyboard focus to the bell', async ({ page }) => {
  await notification(page)
  const bell = page.locator('[data-id="headerNotificationsButton"]')
  const panel = page.locator('[data-id="headerNotificationsPanel"]')
  const clear = page.locator('[data-id="headerNotificationsClear"]')
  await openFromKeyboard(page)
  await expect(panel).toContainText('Global search')
  await page.keyboard.press('Tab')
  await expect(clear).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(bell).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(panel).toContainText('Global search')
  await page.keyboard.press('Tab')
  await expect(clear).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(panel).toContainText('No notifications yet.')
  await expect(bell).toBeFocused()
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tronide.home.notifications') || '[]'))).toEqual([])
})

test('QA101-UI-03: closing notifications never steals editor focus or changes outside-click behavior', async ({ page }) => {
  await notification(page)
  await ensureFilePanel(page)
  const file = page.locator(treeItem('contracts/1_Storage.sol'))
  if (!await file.isVisible()) await page.locator(treeItem('contracts')).click()
  await file.click()
  const editor = page.locator('#input textarea')
  const panel = page.locator('[data-id="headerNotificationsPanel"]')
  await openFromKeyboard(page)
  // Move focus without a pointer-down: the open panel must not reclaim it on Escape.
  await editor.focus()
  await expect(panel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(editor).toBeFocused()
  await openFromKeyboard(page)
  // An actual outside click keeps the existing dismissal behavior and Ace focus.
  await page.locator('#input').click({ position: { x: 80, y: 20 } })
  await expect(panel).toBeHidden()
  await expect(editor).toBeFocused()
})
