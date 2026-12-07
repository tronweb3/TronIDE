/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'

test('QA251 #63 cold Traditional Chinese notification survives English switch and reload @gate', async ({ page }, info) => {
  // Seed only absent storage. Reapplying zh-TW on reload would invalidate the
  // very English-persistence property this scenario is intended to check.
  await page.addInitScript(() => { if (localStorage.getItem('tronide.locale') === null) localStorage.setItem('tronide.locale', 'zh-TW') })
  await blockCompilerSources(page); await gotoHome(page)
  const language = page.locator('[data-id="headerInterfaceLanguage"]')
  await expect(language).toHaveValue('zh-TW'); await expect(page.locator('html')).toHaveAttribute('lang', 'zh-TW')
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
  await page.locator('[data-id="landingLayoutToggleTerminal"]').click()
  const bell = page.locator('[data-id="headerNotificationsButton"]'); const panel = page.locator('[data-id="headerNotificationsPanel"]')
  await bell.click(); await expect(panel).toContainText('已切換終端。'); await expect(panel).toContainText('版面配置')
  const record = () => page.evaluate(() => JSON.parse(localStorage.getItem('tronide.home.notifications') || '[]').filter((item: any) => item.messageKey === '{panel} toggled.'))
  const before = await record(); expect(before).toHaveLength(1)
  expect(before[0].message).toBe('Terminal toggled.'); expect(before[0].messageDescriptors.panel.messageKey).toBe('Terminal')
  await language.selectOption('en'); await expect(panel).toContainText('Terminal toggled.'); await expect(panel).toContainText('Layout'); await expect(panel).not.toContainText('已切換終端。')
  await page.reload({ waitUntil: 'domcontentloaded' }); await expect(language).toHaveValue('en'); await bell.click()
  await expect(panel).toContainText('Terminal toggled.'); await expect(panel).not.toContainText('已切換終端。')
  expect(await record()).toEqual(before)
  await info.attach('cold-locale-persisted-notification', { body: JSON.stringify(before), contentType: 'application/json' })
})
