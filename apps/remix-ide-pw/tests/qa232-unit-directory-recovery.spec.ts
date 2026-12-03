/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, blockCompilerSources } from './helpers'
import fs from 'node:fs/promises'
import path from 'node:path'
// Real authenticated loopback helper. Do not retain its ephemeral token in traces.
test.use({ trace: 'off', video: 'off' })
test('QA232 II-7 @manual: real remixd directory rejection clears the old test scope and recovers', async ({ page, context, baseURL }, info) => {
  const fixture = process.env.TRONIDE_UNIT_DIRECTORY_FIXTURE
  test.skip(!fixture, 'Requires this task-owned symlink fixture and matching authenticated helper')
  test.setTimeout(120000)
  expect(await fs.readFile(path.join(fixture!, 'OWNED-QA232.txt'), 'utf8')).toBe('Dedicated QA232 unit-directory fixture\n')
  expect((await fs.lstat(path.join(fixture!, 'tests'))).isSymbolicLink()).toBe(true)
  await context.grantPermissions(['local-network-access'], { origin: new URL(baseURL!).origin })
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]')
  await page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]').click()
  await ensureSidePanel(page, 'solidityUnitTesting', '#utPath')
  const create = page.locator('[data-id="testTabGenerateTestFolder"]')
  const generate = page.locator('[data-id="testTabGenerateTestFile"]')
  if (await create.isEnabled()) await create.click()
  await expect(generate).toBeEnabled()
  const files = page.locator('#testView input.singleTest')
  if (!await files.count()) await generate.click()
  await expect.poll(() => files.count()).toBeGreaterThan(0)
  const oldId = await files.first().getAttribute('id')
  await expect(page.locator('#runTestsTabRunAction')).toBeEnabled()
  await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentActivateButtonremixd"]')
  await page.locator('[data-id="pluginManagerComponentActivateButtonremixd"]').click()
  await page.locator('[data-id="modalDialogContainer"] #modal-footer-ok').click()
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(' - connect to localhost - ', { timeout: 30000 })
  await ensureSidePanel(page, 'solidityUnitTesting', '#utPath')
  await expect(page.locator('#utPath')).toHaveValue('tests')
  await fs.writeFile(info.outputPath('rejected-directory.json'), JSON.stringify({ oldId, currentIds: await files.evaluateAll(nodes => nodes.map(n => n.id)), directoryMessage: await page.locator('#testDirectoryError').innerText(), runDisabled: await page.locator('#runTestsTabRunAction').isDisabled(), createDisabled: await create.isDisabled(), generateDisabled: await generate.isDisabled() }, null, 2))
  await expect(files).toHaveCount(0)
  await expect(page.locator('#testDirectoryError')).toContainText('Could not read this directory')
  await expect(page.locator('#runTestsTabRunAction')).toBeDisabled()
  await expect(create).toBeDisabled()
  await expect(generate).toBeDisabled()
  await page.screenshot({ path: info.outputPath('directory-error.png') })
  // Only task-owned fixture paths are touched. Preserve the rejected symlink
  // instead of deleting it, then repair the shared test directory on disk.
  await fs.rename(path.join(fixture!, 'tests'), path.join(fixture!, 'tests-rejected-link'))
  await fs.mkdir(path.join(fixture!, 'tests'))
  await fs.copyFile(path.join(fixture!, 'recovered-tests/Recovered_test.sol'), path.join(fixture!, 'tests/Recovered_test.sol'))
  await page.locator('#utPath').press('Enter')
  await expect(files).toHaveCount(1)
  await expect(files.first()).toHaveAttribute('id', /Recovered_test.sol$/)
  await expect(page.locator('#testDirectoryError')).toBeEmpty()
  await expect(generate).toBeEnabled()
  await expect(page.locator('#runTestsTabRunAction')).toBeEnabled()
  await fs.writeFile(info.outputPath('observations.json'), JSON.stringify({ origin: new URL(baseURL!).origin, actualAuthenticatedRemixd: true, sourceFilesystem: fixture, oldId, recoveredIds: await files.evaluateAll(nodes => nodes.map(n => n.id)), unchangedTarget: await fs.readFile(path.join(fixture!, 'recovered-tests/Recovered_test.sol'), 'utf8'), recoveredFile: await fs.readFile(path.join(fixture!, 'tests/Recovered_test.sol'), 'utf8') }, null, 2))
})
