import { test, expect } from '@playwright/test'
import { gotoHome, setEditorText, useBuiltinCompiler } from './helpers'

test.use({ video: 'off' })
test('unavailable catalog and incompatible pragma keep diagnostics usable and recover on compatible source', async ({ page, baseURL }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(String(error)))
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort())
  await gotoHome(page)
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await page.locator('#icon-panel div[plugin="solidity"]').click()
  await useBuiltinCompiler(page)
  await setEditorText(page, '// SPDX-License-Identifier: MIT\npragma solidity 0.8.6;\ncontract ExactVersion {}')
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('#compileTabView')).toContainText('Source file requires different compiler version', { timeout: 30000 })
  expect(errors).toEqual([])
  await expect(page.locator('#webpack-dev-server-client-overlay')).toHaveCount(0)
  await setEditorText(page, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Recovered {}')
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Recovered', { timeout: 30000 })
  expect(errors).toEqual([])
})
