import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, expandRunModule, readSavedFile } from './helpers'

test('DApp workbench opens a UI-only preview with an optional payable value', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')

  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await expandRunModule(page, 'dappWorkbenchCard')
  await expect(card).toContainText('The isolated preview shows the UI only')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await card.locator('[data-id="dappContractName"]').fill('ResourceAudit')
  await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([
    { type: 'function', name: 'retrieve', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint256' }] },
    { type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] }
  ]))

  page.on('dialog', dialog => dialog.accept())
  await card.locator('[data-id="dappGenerate"]').click()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files', { timeout: 20_000 })

  // "Check project" must report a user-observable result for the files that
  // were actually written, not just succeed silently in its click handler.
  await card.locator('[data-id="dappInspect"]').click()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Project files checked: 6 files, 2 ABI functions. On-chain contract not checked.', { timeout: 10_000 })

  const popupPromise = page.waitForEvent('popup')
  await card.locator('[data-id="dappOpenPreview"]').click()
  const preview = await popupPromise
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Isolated preview opened in a new tab.', { timeout: 10_000 })
  await expect(preview.locator('iframe[title="TronIDE preview boundary"]')).toHaveCount(1)

  const frame = preview.frameLocator('iframe[title="TronIDE preview boundary"]').frameLocator('iframe[title="TronIDE isolated DApp preview"]')
  await expect(frame.locator('#contract')).toContainText('ResourceAudit', { timeout: 10_000 })
  await expect(frame.locator('#status')).toContainText('Preview only: contract calls and wallet connection are disabled.')
  await expect(frame.locator('[data-call-value]')).toHaveValue('0')
  await expect(frame.getByLabel('Value (TRX)')).toHaveCount(1)
  await expect(frame.locator('#connect')).toBeDisabled()
  await expect(frame.locator('button[data-write="true"]')).toBeDisabled()
  await expect(frame.locator('button[data-write="false"]')).toBeDisabled()
  expect(await preview.frameLocator('iframe[title="TronIDE preview boundary"]').locator('body').evaluate(() => window.origin)).toBe('null')
  await preview.close()

  const generated = await readSavedFile(page, 'tronide-dapp/preview.html')
  for (const replacement of [`<textarea>${generated}</textarea>`, `<template>${generated}</template>`, `<script>window.syntheticMarker = true</script>${generated}`]) {
    await page.evaluate(async content => {
      const w = window as any
      w.remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/preview.html', content, 'utf8')
      await w.tronideWorkspaceStorage.whenIdle()
    }, replacement)
    await card.locator('[data-id="dappInspect"]').click()
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Invalid DApp project')
    await expect(card.locator('[data-id="dappOpenPreview"]')).toBeDisabled()
  }
  await page.evaluate(async () => {
    const w = window as any
    w.remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/preview.html', '<h1>Untrusted replacement</h1>', 'utf8')
    await w.tronideWorkspaceStorage.whenIdle()
  })
  await card.locator('[data-id="dappInspect"]').click()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Invalid DApp project')
  await expect(card.locator('[data-id="dappOpenPreview"]')).toBeDisabled()
})
