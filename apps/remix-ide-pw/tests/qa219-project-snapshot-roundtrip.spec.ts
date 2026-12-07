import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { deploy } from './fixtures/modular-r5-handoff'
import { ensureFilePanel, ensureSidePanel, expandRunModule } from './helpers'

for (const fromProject of [false, true]) test(`QA219 snapshot producer round trip before first write: ${fromProject ? 'complete project' : 'delete then reimport'}`, { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(120000)
  await deploy(page)
  let instance = page.locator('.instance').first()
  const address = (await instance.getAttribute('id'))!.replace(/^instance/, '')
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.locator('input[title="uint256 v"]').fill('42')
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
  await expandRunModule(page, 'vmSnapshotsCard')
  await page.locator('[data-id="vmSnapshotLabel"]').fill('qa219-real-producer')
  await page.locator('[data-id="vmSnapshotCreate"]').click()
  const row = page.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'qa219-real-producer' })
  await expect(row).toHaveCount(1)
  const pending = page.waitForEvent('download')
  await row.locator('[data-id="vmSnapshotDownload"]').click()
  const original = JSON.parse(await readFile((await (await pending).path())!, 'utf8'))
  let snapshot = original
  if (fromProject) {
    await page.locator('.homeIcon[role="button"]').click()
    const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    const projectDownload = page.waitForEvent('download')
    await page.locator('[data-id="landingProjectBundleExport"]').click()
    await page.locator('[data-id="landingProjectBundleIncludeVmSnapshot"]').check()
    await page.locator('#modal-footer-ok').click()
    const project = JSON.parse(await readFile((await (await projectDownload).path())!, 'utf8'))
    snapshot = project.components.vmSnapshot
    expect(snapshot).toBeTruthy()
    expect(snapshot.contentHash).toBe(original.contentHash)
    await info.attach('project-bundle', { body: JSON.stringify(project), contentType: 'application/json' })
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await expandRunModule(page, 'vmSnapshotsCard')
  }
  page.on('dialog', dialog => dialog.accept())
  await row.locator('[data-id="vmSnapshotDelete"]').click()
  await expect(row).toHaveCount(0)
  await page.locator('[data-id="vmSnapshotImport"]').setInputFiles({ name: 'real-snapshot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(snapshot)) })
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: /VM state restored/ }).first()).toBeVisible()
  await expect(page.locator('.instance')).toHaveCount(0)
  if (fromProject) {
    // Home is not a source tab. Re-select the existing compiled contract;
    // otherwise At Address is intentionally hidden, unrelated to VM restore.
    await ensureFilePanel(page)
    await page.locator('[data-id="treeViewLitreeViewItemR5.sol"]').click()
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption({ label: 'R5 - R5.sol' })
  }
  await page.locator('input.ataddressinput').fill(address)
  await page.locator('#runAndDeployAtAdressButton').click()
  instance = page.locator('.instance').first()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  // No read may repair the restored head before this first transaction.
  await instance.locator('input[title="uint256 v"]').fill('7')
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
  await instance.getByRole('button', { name: 'value', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('7')
})
