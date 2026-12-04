/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { TronWeb } from 'tronweb'
import { deploy } from './fixtures/modular-r5-handoff'
import { ensureSidePanel } from './helpers'

test('R5-13: ABI attachment confirmation localizes and displays the TRON address', async ({ page }, info) => {
  await deploy(page)
  const instanceId = (await page.locator('.instance').first().getAttribute('id'))!.replace(/^instance/, '')
  const address = TronWeb.address.fromHex('41' + instanceId.replace(/^0x|^41/, ''))
  await ensureSidePanel(page, 'filePanel', '[data-id="filePanelFileExplorerTree"]')
  await page
    .locator('[data-id="fileExplorerFileUpload"]')
    .setInputFiles({
      name: 'R5.abi',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify([
          { name: 'value', inputs: [], outputs: [{ type: 'uint256' }], type: 'function', stateMutability: 'view' }
        ])
      )
    })
  await page.locator('[data-id="treeViewLitreeViewItemR5.abi"]').click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#headerInterfaceLanguage').selectOption('zh-CN')
  await page.locator('input.ataddressinput').fill(address)
  await page.locator('#runAndDeployAtAdressButton').click()
  const dialog = page.getByRole('dialog', { name: '按地址加载', exact: true })
  await expect(dialog).toContainText('是否使用当前 ABI')
  await expect(dialog).toContainText(address)
  await dialog.screenshot({ path: info.outputPath('abi-confirmation.png') })
  await dialog.getByRole('button', { name: '确定', exact: true }).click()
  const attached = page.locator('.instance').filter({ hasText: /<at address>/i })
  await expect(attached).toHaveCount(1)
  await attached.locator('[data-id="universalDappUiTitleExpander"]').click()
  await attached.getByRole('button', { name: 'value', exact: true }).click()
  await expect(attached).toContainText('uint256: 0')
})
