/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { deploy } from './fixtures/modular-r5-handoff'
import { blockCompilerSources, gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, useBuiltinCompiler } from './helpers'
const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract R5 { uint public value; function set(uint v) external {value=v;} function boom() external {value=999; revert("qa272");} }'
async function panel (page: Page) {
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'vmSnapshotsCard')
}

test('QA272 lazy snapshot capture failure keeps history unchanged and retries without reload', { tag: '@gate' }, async ({ page }) => {
  let blocked = true; let requests = 0
  await page.route('**/vm-snapshot-capture*.js', route => { requests++; return blocked ? route.abort() : route.continue() })
  await blockCompilerSources(page); await gotoHome(page); await panel(page)
  await page.locator('[data-id="vmSnapshotLabel"]').fill('qa272-after-network-recovery')
  for (const [locale, message] of [['zh-CN', '无法加载 VM 快照工具'], ['zh-TW', '無法載入 VM 快照工具']]) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const before = requests
    await page.locator('[data-id="vmSnapshotCreate"]').click()
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: message }).first()).toBeVisible()
    expect(requests).toBeGreaterThan(before)
    await expect(page.locator('[data-id="vmSnapshotRow"]')).toHaveCount(0)
  }
  blocked = false
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
  await page.locator('[data-id="vmSnapshotCreate"]').click()
  await expect(page.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'qa272-after-network-recovery' })).toContainText('vm+localStorage')
})
async function advanced (page: Page) {
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
}
async function compile (page: Page) {
  await ensureFilePanel(page)
  await page.locator('[data-id="treeViewLitreeViewItemR5.sol"]').click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toBeVisible({ timeout: 30000 })
  await panel(page)
  await page.locator('#runTabView select[class^="contractNames"]').selectOption({ label: 'R5 - R5.sol' })
}
for (const { failed, route } of [false, true].flatMap(failed => ['reload', 'snapshot', 'project'].map(route => ({ failed, route })))) {
  test(`QA272 portable storage after ${failed ? 'revert' : 'success'} via ${route}`, { tag: '@gate' }, async ({ page, browser }, info) => {
    test.setTimeout(180000)
    await deploy(page, { 'R5.sol': source })
    let instance = page.locator('.instance').first()
    const address = (await instance.getAttribute('id'))!.replace(/^instance/, '')
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.locator('input[title="uint256 v"]').fill('42')
    await instance.getByRole('button', { name: 'set', exact: true }).click()
    await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
    if (failed) {
      const count = await page.locator('[data-id="transactionAttemptGroup"]').count()
      await instance.getByRole('button', { name: 'boom', exact: true }).click()
      await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(count + 1)
      await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'error')
    }
    // Do not call value(): a read before capture used to repair the stale trie.
    await panel(page)
    await page.locator('[data-id="vmSnapshotLabel"]').fill('qa272-portable')
    await page.locator('[data-id="vmSnapshotCreate"]').click()
    const row = page.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'qa272-portable' })
    await expect(row).toContainText('vm+localStorage')
    const pending = page.waitForEvent('download')
    await row.locator('[data-id="vmSnapshotDownload"]').click()
    const bytes = await readFile((await (await pending).path())!)
    const snapshot = JSON.parse(bytes.toString())
    const account = snapshot.accounts.find((entry: any) => entry.address.toLowerCase() === address.toLowerCase())
    expect(account.storage).toHaveLength(1)
    expect(BigInt(account.storage[0].value)).toBe(42n)
    expect(snapshot.coverage.warning).toBeNull()
    await info.attach('snapshot', { body: bytes, contentType: 'application/json' })
    let projectBytes: Buffer | undefined
    if (route === 'project') {
      await advanced(page)
      const download = page.waitForEvent('download')
      await page.locator('[data-id="landingProjectBundleExport"]').click()
      await page.locator('[data-id="landingProjectBundleIncludeVmSnapshot"]').check()
      await page.locator('#modal-footer-ok').click()
      projectBytes = await readFile((await (await download).path())!)
      expect(JSON.parse(projectBytes.toString()).components.vmSnapshot.contentHash).toBe(snapshot.contentHash)
    }
    const fresh = route === 'reload' ? null : await browser.newContext({ baseURL: new URL(page.url()).origin })
    const target = fresh ? await fresh.newPage() : page
    try {
      target.on('dialog', dialog => dialog.accept())
      let portable = bytes
      if (route === 'reload') {
        await page.reload({ waitUntil: 'domcontentloaded' }); await panel(page)
        await expect(row).toContainText('localStorage')
        await row.locator('[data-id="vmSnapshotRestore"]').click()
      } else {
        // This fresh context must compile for At Address. Block only remote
        // catalogs, not the pinned same-origin compiler needed by the test.
        await target.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
        await gotoHome(target)
        if (route === 'project') {
          await advanced(target)
          const chooser = target.waitForEvent('filechooser')
          await target.locator('[data-id="landingProjectBundleImport"]').click()
          await (await chooser).setFiles({ name: 'qa272-project.json', mimeType: 'application/json', buffer: projectBytes! })
          await expect(target.locator('[data-id="landingProjectBundlePreview"]')).toBeVisible()
          await target.locator('[data-id="landingProjectBundleWorkspaceName"]').fill('qa272-imported')
          await target.locator('[data-id="landingProjectBundleRestoreComponents"]').check()
          await target.locator('#modal-footer-ok').click()
          await expect(target.locator('[data-id="headerWorkspaceDropdown"]')).toContainText('qa272-imported')
          await expect.poll(() => target.evaluate(() => JSON.parse(localStorage.getItem('tronide.workspace-operation-journal.v1') || '[]').find((entry: any) => entry.workspace === 'qa272-imported')?.state)).toBe('completed')
          const imported = await target.evaluate(() => {
            const fs = (window as any).remixFileSystem
            const visit = (dir: string): string | undefined => {
              for (const name of fs.readdirSync(dir)) {
                const path = dir + '/' + name
                if (fs.statSync(path).isDirectory()) { const found = visit(path); if (found) return found } else if (path.endsWith('/components/vmSnapshot.json')) return fs.readFileSync(path, 'utf8')
              }
            }
            return visit('/.workspaces/qa272-imported')
          })
          expect(imported).toBeTruthy()
          expect(JSON.parse(imported!).contentHash).toBe(snapshot.contentHash)
          portable = Buffer.from(imported!)
        } else {
          await target.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'R5.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
        }
        await panel(target)
        await target.locator('[data-id="vmSnapshotImport"]').setInputFiles({ name: 'qa272-state.json', mimeType: 'application/json', buffer: portable })
      }
      await expect(target.locator('[data-shared="tooltipPopup"]').filter({ hasText: /VM state restored/ }).first()).toBeVisible()
      await compile(target)
      await target.locator('input.ataddressinput').fill(address)
      await target.locator('#runAndDeployAtAdressButton').click()
      instance = target.locator('.instance').first()
      await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
      // This first read, before ANY new write, proves portable state survived.
      await instance.getByRole('button', { name: 'value', exact: true }).click()
      await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('42')
      await target.screenshot({ path: info.outputPath('restored.png') })
    } finally { if (fresh) await fresh.close() }
  })
}
