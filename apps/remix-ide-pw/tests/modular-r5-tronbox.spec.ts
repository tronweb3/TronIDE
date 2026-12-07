/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { deploy, zipExport } from './fixtures/modular-r5-handoff'
import { ensureSidePanel, readSavedFile } from './helpers'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n'
const root = path.resolve(__dirname, '../../..')
async function showRecorder(page) {
  if (!(await page.locator('[data-id="recorderExportTronbox"]').isVisible())) {
    await page
      .locator('div[class*="cardContainer"]')
      .filter({ hasText: 'Transactions recorded' })
      .locator('i[class*="arrow"]')
      .first()
      .click()
  }
}
async function saveRecording(page) {
  await showRecorder(page)
  await page.locator('button.savetransaction').click()
  await page.locator('#modal-footer-ok').click()
  await expect(page.getByRole('textbox', { name: 'Code editor: scenario.json', exact: true })).toBeVisible()
  return readSavedFile(page, 'scenario.json')
}

test('R5-01: duplicate artifact names cannot produce an ambiguous TronBox ZIP', async ({ page }, info) => {
  await deploy(
    page,
    {
      'R5A.sol': header + 'contract Twin {function first() external pure returns(uint){return 1;}}',
      'R5B.sol': header + 'contract Twin {function second() external pure returns(uint){return 2;}}',
      'R5Entry.sol':
        header + 'import {Twin as A} from "./R5A.sol"; import {Twin as B} from "./R5B.sol"; contract Entry {}'
    },
    'R5Entry.sol',
    'Twin - R5A.sol'
  )
  await showRecorder(page)
  const downloads: string[] = []
  page.on('download', (download) => downloads.push(download.suggestedFilename()))
  await page.locator('[data-id="recorderExportTronbox"]').click()
  const dialog = page.locator('[data-id="modalDialogContainer"]')
  await expect(dialog).toContainText('Duplicate contract name "Twin"')
  await expect(dialog).toContainText('R5A.sol')
  await expect(dialog).toContainText('R5B.sol')
  await dialog.screenshot({ path: info.outputPath('ambiguous-export.png') })
  expect(downloads).toEqual([])
})

test('R5-02: exported source includes the current unsaved editor buffer', async ({ page }, info) => {
  await deploy(page)
  const changed =
    header + 'contract R5 { uint public value; function set(uint v) external {value=v;} }\n// R5_LAST_UNSAVED_EDIT\n'
  await page.evaluate((text) => (document.querySelector('#input') as any).editor.session.setValue(text), changed)
  const zip = await zipExport(page, info)
  expect(await zip.file('contracts/R5.sol')!.async('string')).toBe(changed)
})

test('R5-03: workspace remappings survive a real TronBox compilation', async ({ page }, info) => {
  test.skip(
    !process.env.TRONBOX_BIN,
    'Set TRONBOX_BIN to the installed official TronBox CLI for the actual consumer boundary'
  )
  await deploy(page, {
    'R5.sol':
      header +
      'import {Lib} from "r5/R5Lib.sol"; contract R5 {function value() external pure returns(uint){return Lib.value();}}',
    'R5Lib.sol': header + 'library Lib {function value() internal pure returns(uint){return 5;}}',
    'remappings.txt': 'r5/=./\n'
  })
  await zipExport(page, info)
  const result = spawnSync(process.env.TRONBOX_BIN!, ['compile', '--all'], {
    cwd: info.outputPath('consumer'),
    encoding: 'utf8',
    timeout: 60000
  })
  fs.writeFileSync(info.outputPath('tronbox-compile.log'), result.stdout + result.stderr)
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(0)
  const artifact = JSON.parse(fs.readFileSync(info.outputPath('consumer/build/contracts/R5.json'), 'utf8'))
  expect(artifact.abi.some((item) => item.name === 'value')).toBe(true)
})

test('R5-05: uppercase saved JSON exports through the same panel path as lowercase', async ({ page }, info) => {
  await deploy(page)
  const raw = await saveRecording(page)
  await ensureSidePanel(page, 'filePanel', '[data-id="filePanelFileExplorerTree"]')
  await page
    .locator('[data-id="fileExplorerFileUpload"]')
    .setInputFiles({ name: 'SCENARIO.JSON', mimeType: 'application/json', buffer: Buffer.from(raw) })
  await page.locator('[data-id="treeViewLitreeViewItemSCENARIO.JSON"]').click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('[data-id="deployAndRunClearInstances"]').click()
  await expect(page.locator('.instance')).toHaveCount(0)
  const zip = await zipExport(page, info)
  expect(await zip.file('migrations/2_deploy_contracts.js')!.async('string')).toContain('deployer.deploy')
})

test('R5-06: default resource sharing remains unchanged in every TronBox network', async ({ page }, info) => {
  test.skip(!process.env.TRONBOX_BIN, 'Requires the installed official TronBox SDK; signing and broadcast are disabled')
  await deploy(page)
  const raw = await saveRecording(page)
  const expected = JSON.parse(raw).transactions[0].record.userFeePercentage
  await zipExport(page, info)
  const result = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/validate-tronbox-resource-sharing.cjs'), info.outputPath('consumer'), String(expected)],
    { cwd: root, encoding: 'utf8', timeout: 30000 }
  )
  fs.writeFileSync(info.outputPath('resource-consumer.log'), result.stdout + result.stderr)
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(0)
})
