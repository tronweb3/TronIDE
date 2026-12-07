import { expect, Page } from '@playwright/test'
import { gotoHome, ensureSidePanel, useBuiltinCompiler } from '../helpers'
import * as fs from 'node:fs'
import JSZip from 'jszip'
const head = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n'
export async function deploy(
  page: Page,
  files: Record<string, string> = {
    'R5.sol': head + 'contract R5 { uint public value; function set(uint v) external {value=v;} }'
  },
  entry = 'R5.sol',
  selected = 'R5'
) {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, (route) => route.abort())
  await gotoHome(page)
  await page
    .locator('[data-id="fileExplorerFileUpload"]')
    .setInputFiles(
      Object.entries(files).map(([name, content]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) }))
    )
  await page.locator(`[data-id="treeViewLitreeViewItem${entry}"]`).click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toBeVisible({ timeout: 30000 })
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page
    .locator('#runTabView select[class^="contractNames"]')
    .selectOption({ label: selected.includes(' - ') ? selected : selected + ' - ' + entry })
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance').first()).toBeVisible({ timeout: 30000 })
}

export async function zipExport(page: Page, info: any) {
  await ensureSidePanel(page, 'udapp', '#runTabView')
  const rec = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
  if (!(await page.locator('[data-id="recorderExportTronbox"]').isVisible()))
    await rec.locator('i[class*="arrow"]').first().click()
  const pending = page.waitForEvent('download', { timeout: 15000 })
  await page.locator('[data-id="recorderExportTronbox"]').click()
  const download = await pending
  const bytes = fs.readFileSync((await download.path())!)
  fs.writeFileSync(info.outputPath('tronbox-project.zip'), bytes)
  const zip = await JSZip.loadAsync(bytes)
  for (const [p, file] of Object.entries(zip.files)) {
    if (!file.dir) {
      const target = info.outputPath('consumer', p)
      fs.mkdirSync(target.slice(0, target.lastIndexOf('/')), { recursive: true })
      fs.writeFileSync(target, await file.async('nodebuffer'))
    }
  }
  return zip
}
