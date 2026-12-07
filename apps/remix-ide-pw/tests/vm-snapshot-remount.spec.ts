import { test, expect } from '@playwright/test'
import { gotoHome, dismissWelcomeModal, ensureSidePanel, expandRunModule, useBuiltinCompiler } from './helpers'

test('VM snapshot restores contract storage after browser remount and instance reattach', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(120_000)
  await gotoHome(page)

  const storageFile = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await storageFile.isVisible()) {
    await ensureSidePanel(page, 'filePanel', '[data-id="filePanelFileExplorerTree"]')
    await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  }
  await storageFile.click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 30_000 })

  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('Storage')
  await page.locator('button[data-id="Deploy - transact (not payable)"]', { hasText: 'Deploy' }).click()
  const deployed = page.locator('.instance').first()
  await expect(deployed).toBeVisible({ timeout: 30_000 })
  const address = (await deployed.getAttribute('id'))!.replace(/^instance/, '')
  await deployed.locator('[data-id="universalDappUiTitleExpander"]').click()

  await page.locator('#runTabView input[title="uint256 num"]').fill('42')
  await deployed.getByRole('button', { name: 'store', exact: true }).click()
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('2', { timeout: 15_000 })

  const snapshots = page.locator('[data-id="vmSnapshotsCard"]')
  await expandRunModule(page, 'vmSnapshotsCard')
  await snapshots.locator('[data-id="vmSnapshotLabel"]').fill('remount-state')
  await snapshots.locator('[data-id="vmSnapshotCreate"]').click()
  const saved = snapshots.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'remount-state' })
  await expect(saved).toHaveCount(1)

  // Change the live VM after the saved point. A successful recovery must
  // bring back 42 rather than merely restore the snapshot-list metadata.
  await page.locator('#runTabView input[title="uint256 num"]').fill('99')
  await deployed.getByRole('button', { name: 'store', exact: true }).click()
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('3', { timeout: 15_000 })

  await page.reload({ waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  // Restored editor tabs may hide Home; wait for the workspace, not its landing page.
  await expect(page.locator('#workspacesSelect')).toHaveValue('default_workspace', { timeout: 30_000 })
  // A full reload restores workspace files, but not the in-memory compiler
  // selection. Reopen the source before compiling the ABI used to reattach.
  const remountedStorageFile = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await remountedStorageFile.isVisible()) {
    await ensureSidePanel(page, 'filePanel', '[data-id="filePanelFileExplorerTree"]')
    await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  }
  await remountedStorageFile.click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await expandRunModule(page, 'vmSnapshotsCard')
  await snapshots.locator('[data-id="vmSnapshotRefresh"]').click()
  const restoredSnapshot = snapshots.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'remount-state' })
  await expect(restoredSnapshot).toHaveCount(1)
  page.once('dialog', dialog => dialog.accept())
  await restoredSnapshot.locator('[data-id="vmSnapshotRestore"]').click()
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: /restored/i }).first()).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('.instance')).toHaveCount(0)

  // Rebuild the ABI/UI instance without deploying again, then read from the
  // restored VM state to prove the contract and storage survived the remount.
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 30_000 })
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('Storage')
  await page.locator('input.ataddressinput').fill(address)
  await page.locator('#runAndDeployAtAdressButton').click()

  const reattached = page.locator('.instance').first()
  await expect(reattached).toBeVisible({ timeout: 15_000 })
  await reattached.locator('[data-id="universalDappUiTitleExpander"]').click()
  await reattached.getByRole('button', { name: 'retrieve', exact: true }).click()
  await expect(reattached.locator('[data-contract-call-result="read"]')).toContainText('42', { timeout: 15_000 })
})
