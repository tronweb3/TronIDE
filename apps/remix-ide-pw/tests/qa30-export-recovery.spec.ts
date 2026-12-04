/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import fs from 'node:fs'
import JSZip from 'jszip'
import { test, expect, Page } from '@playwright/test'
import { dismissWelcomeModal, ensureFilePanel, ensureSidePanel, expandRunModule, readSavedFile } from './helpers'

import solc from 'solc'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync'
test.setTimeout(150000)
async function deployVM (page:Page, source:string, name = 'Probe') {
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ state: 'attached' })
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: name + '.sol', mimeType: 'text/plain', buffer: Buffer.from('// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n' + source) })
  await page.locator(`[data-id="treeViewLitreeViewItem${name}.sol"]`).click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await expect(page.locator('#versionSelector')).toHaveValue('builtin')
  await expect(page.locator('[aria-label="compiler is loading"]')).toHaveCount(0, { timeout: 60000 })
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText(name, { timeout: 60000 })
  await ensureSidePanel(page, 'udapp', '#runTabView'); await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption(name)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click(); await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
  await page.locator('.instance [data-id="universalDappUiTitleExpander"]').click()
  return page.locator('.instance').first()
}

async function ws (page:Page, name:string) { await ensureFilePanel(page); await page.locator('[data-id="workspaceCreate"]').click(); await page.locator('#workspaceCreateName').fill(name); await page.locator('#wsTemplateSelect').selectOption('empty'); await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click(); await expect(page.locator('#workspacesSelect')).toHaveValue(name) }
async function unpack (download:any) { const stream = await download.createReadStream(); const chunks = []; for await (const c of stream)chunks.push(c); const zip = await JSZip.loadAsync(Buffer.concat(chunks)); const files = {}; for (const [k, v] of Object.entries(zip.files) as any) if (!v.dir)files[k] = await v.async('string'); return files }
test('manual TronBox export rejects a workspace change and recovers', async ({ page }, info) => {
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page); await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ state: 'attached' })
  await ws(page, 'export-b'); await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Beta.sol', mimeType: 'text/plain', buffer: Buffer.from('// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract Beta {function b() external pure returns(uint){return 2;}}') })
  await ws(page, 'export-a'); await deployVM(page, 'contract Probe {function a() external pure returns(uint){return 1;}}')
  await expandRunModule(page, 'recorderCard'); await page.locator('button.savetransaction').click(); await page.locator('#modal-footer-ok').click(); await expect(page.getByRole('textbox', { name: 'Code editor: scenario.json', exact: true })).toBeVisible()
  const scenario = await readSavedFile(page, 'scenario.json'); fs.writeFileSync(info.outputPath('producer-scenario.json'), scenario); expect(JSON.parse(scenario).transactions).toHaveLength(1)
  const normalD = page.waitForEvent('download'); await page.locator('[data-id="recorderExportTronbox"]').click(); const normal = await unpack(await normalD); expect(normal['contracts/Probe.sol']).toContain('contract Probe'); expect(normal['migrations/2_deploy_contracts.js']).toContain("artifacts.require('Probe')"); fs.writeFileSync(info.outputPath('normal-files.json'), JSON.stringify(normal, null, 2))
  await page.reload({ waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page); await ensureFilePanel(page); await page.locator('[data-id="treeViewLitreeViewItemscenario.json"]').click(); await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'recorderCard')
  let release:()=>void; let held = 0; const gate = new Promise<void>(resolve => { release = resolve }); await page.route(/\/tronbox-export[^/]*\.js/, async route => { held++; await gate; await route.continue() })
  const downloads:any[] = []; page.on('download', d => downloads.push(d)); await page.locator('[data-id="recorderExportTronbox"]').click(); await expect.poll(() => held).toBe(1)
  await ensureFilePanel(page); await page.locator('#workspacesSelect').selectOption('export-b'); await expect(page.locator('#workspacesSelect')).toHaveValue('export-b'); release!()
  await expect(page.locator('#modal-body-id')).toContainText('The workspace changed during export'); expect(downloads).toHaveLength(0)
  await page.locator('#modal-footer-ok').click(); await ensureFilePanel(page); await page.locator('#workspacesSelect').selectOption('export-a'); await page.locator('[data-id="treeViewLitreeViewItemscenario.json"]').click(); await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'recorderCard')
  const retryDownload = page.waitForEvent('download'); await page.locator('[data-id="recorderExportTronbox"]').click(); const artifact = await retryDownload; await artifact.saveAs(info.outputPath('recovered-tronbox-project.zip')); const files = await unpack(artifact); fs.writeFileSync(info.outputPath('actual-files.json'), JSON.stringify(files, null, 2)); await page.screenshot({ path: info.outputPath('observed.png') })
  expect(files['contracts/Probe.sol']).toContain('contract Probe'); expect(files['contracts/Beta.sol']).toBeUndefined()
  const input = { language: 'Solidity', sources: Object.fromEntries(Object.entries(files).filter(([name]) => name.endsWith('.sol')).map(([name, content]) => [name, { content }])), settings: { outputSelection: { '*': { '*': ['abi'] } } } }
  const compiled = JSON.parse(solc.compile(JSON.stringify(input))); expect((compiled.errors || []).filter(e => e.severity === 'error')).toEqual([]); expect(compiled.contracts['contracts/Probe.sol'].Probe.abi.some(item => item.name === 'a')).toBe(true)
})

test('encrypted backup retries a failed chunk without reloading and produces a decryptable download', async ({ page }, info) => {
  let blocked = true; let attempts = 0
  await page.route(/\/tron-encrypted-sync[^/]*\.js/, async route => { attempts++; if (blocked) await route.abort('failed'); else await route.continue() })
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page); await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ state: 'attached' }); await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  await expect(page.locator('[data-id="encryptedSyncStatus"]')).toContainText('Backup tools could not load')
  await page.locator('[data-id="encryptedSyncPassphrase"]').fill('qa-owned-synthetic-passphrase'); await page.locator('[data-id="encryptedSyncUnlock"]').click(); await expect(page.locator('[data-id="encryptedSyncStatus"]')).toContainText('Loading chunk')
  blocked = false; await page.locator('[data-id="encryptedSyncUnlock"]').click(); await expect(page.locator('[data-id="encryptedSyncStatus"]')).toContainText('Unlocked for this tab'); expect(attempts).toBeGreaterThan(1)
  await page.locator('[data-id="encryptedSyncQueue"]').click(); await expect(page.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
  const download = page.waitForEvent('download'); await page.locator('[data-id="encryptedSyncDownload"]').click(); const artifact = await download; await artifact.saveAs(info.outputPath('recovered-encrypted-outbox.json')); const [entry] = JSON.parse(fs.readFileSync((await artifact.path())!, 'utf8'))
  const bundle = await decryptSyncPayload(entry.envelope, { passphrase: 'qa-owned-synthetic-passphrase' }); expect(bundle.files['contracts/1_Storage.sol']).toContain('contract Storage'); expect(await page.locator('[data-id="encryptedSyncPassphrase"]').inputValue()).toBe('')
  fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify({ attempts, decryptedWorkspace: bundle.manifest.workspaceName, files: Object.keys(bundle.files) })); await page.screenshot({ path: info.outputPath('observed.png') })
})
