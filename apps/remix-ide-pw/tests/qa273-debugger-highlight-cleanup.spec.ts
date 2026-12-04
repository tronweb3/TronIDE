/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { deploy } from './fixtures/modular-r5-handoff'
import { ensureSidePanel } from './helpers'

test('QA273 Stop clears the stepped highlight and reopening does not resurrect it', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(120000)
  await deploy(page)
  const instance = page.locator('.instance').first()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.locator('input[title="uint256 v"]').fill('42')
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
  await page.locator('[data-shared="txLoggerDebugButton"]').last().click()
  await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:')
  for (let i = 0; i < 5; i++) await page.locator('[data-id="buttonNavigatorIntoForward"]').click()
  const markers = page.locator('.ace_marker-layer [class*="highlightcode"]')
  await expect(markers.first()).toBeVisible()
  await page.screenshot({ path: info.outputPath('before-stop.png') })
  await page.getByRole('button', { name: 'Stop debugging', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Start debugging', exact: true })).toBeVisible()
  await expect(markers).toHaveCount(0)
  await ensureSidePanel(page, 'filePanel', '[data-id="fileExplorerNewFilecreateNewFile"]')
  await page.locator('[data-id="treeViewLitreeViewItemR5.sol"]').click()
  await ensureSidePanel(page, 'debugger', '[data-id="debugGeneratedSourcesLabel"]')
  await expect(markers).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('after-reopen.png') })
  await page.locator('[data-shared="txLoggerDebugButton"]').last().click()
  await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:')
  await page.locator('[data-id="buttonNavigatorIntoForward"]').click()
  await expect(markers.first()).toBeVisible()
  await page.getByRole('button', { name: 'Stop debugging', exact: true }).click()
  await expect(markers).toHaveCount(0)
})
