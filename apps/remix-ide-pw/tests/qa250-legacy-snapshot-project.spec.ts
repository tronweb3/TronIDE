import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { keccak, bufferToHex } from 'ethereumjs-util'
import { deploy } from './fixtures/modular-r5-handoff'
import { gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule } from './helpers'

for (const profile of ['vm-tron', 'vm-tron-node']) {
  test(`QA250 #70 old snapshot survives the actual complete-project export and VM restore: ${profile}`, async ({ page }, info) => {
    test.setTimeout(120000)
    await deploy(page)
    if (profile !== 'vm-tron') {
      await page.locator('#selectExEnvOptions').selectOption(profile)
      await expect(page.locator('.instance')).toHaveCount(0)
      await page.getByRole('button', { name: 'Deploy', exact: true }).click()
      await expect(page.locator('.instance').first()).toBeVisible()
    }
    let instance = page.locator('.instance').first()
    const address = (await instance.getAttribute('id'))!.replace(/^instance/, '')
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.locator('input[title="uint256 v"]').fill('42')
    await instance.getByRole('button', { name: 'set', exact: true }).click()
    await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
    await expandRunModule(page, 'vmSnapshotsCard')
    const label = 'qa250-legacy-' + profile
    await page.locator('[data-id="vmSnapshotLabel"]').fill(label)
    await page.locator('[data-id="vmSnapshotCreate"]').click()
    const row = page.locator('[data-id="vmSnapshotRow"]').filter({ hasText: label })
    await expect(row).toHaveCount(1)
    const download = page.waitForEvent('download')
    await row.locator('[data-id="vmSnapshotDownload"]').click()
    const original = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
    const { contentHash, ...payload } = original
    // Reproduce the old producer's insertion-order algorithm, not the current
    // validator/normalizer. All contents come from this test's real VM state.
    const legacy = { ...payload, contentHash: bufferToHex(keccak(Buffer.from(JSON.stringify(payload), 'utf8'))) }
    expect(legacy.contentHash).not.toBe(contentHash)
    page.on('dialog', async dialog => {
      expect(dialog.message()).toMatch(/snapshot/i)
      await dialog.accept()
    })
    await row.locator('[data-id="vmSnapshotDelete"]').click()
    await expect(row).toHaveCount(0)
    await page.locator('[data-id="vmSnapshotImport"]').setInputFiles({ name: 'old-snapshot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(legacy)) })
    await expect(row).toHaveCount(1)
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: /VM state restored/ }).first()).toBeVisible()
    const saved = await page.evaluate(() => localStorage.getItem('tronide.vm.snapshots.v1'))
    expect(JSON.parse(saved!)[0].contentHash).toBe(legacy.contentHash)

    await page.locator('.homeIcon[role="button"]').click()
    const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    const projectDownload = page.waitForEvent('download')
    await page.locator('[data-id="landingProjectBundleExport"]').click()
    await page.locator('[data-id="landingProjectBundleIncludeVmSnapshot"]').check()
    await page.locator('#modal-footer-ok').click()
    const project = JSON.parse(await readFile((await (await projectDownload).path())!, 'utf8'))
    const exported = project.components.vmSnapshot
    expect(exported).toBeTruthy()
    expect(await page.evaluate(() => localStorage.getItem('tronide.vm.snapshots.v1'))).toBe(saved)
    await info.attach('legacy-project', { body: JSON.stringify(project), contentType: 'application/json' })

    await ensureSidePanel(page, 'udapp', '#runTabView')
    await expandRunModule(page, 'vmSnapshotsCard')
    await row.locator('[data-id="vmSnapshotDelete"]').click()
    await expect(row).toHaveCount(0)
    await page.locator('[data-id="vmSnapshotImport"]').setInputFiles({ name: 'project-snapshot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)) })
    await expect(row).toHaveCount(1)
    expect(exported.contentHash).toBe(contentHash)
    await expect(page.locator('.instance')).toHaveCount(0)
    await ensureFilePanel(page)
    await page.locator('[data-id="treeViewLitreeViewItemR5.sol"]').click()
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption({ label: 'R5 - R5.sol' })
    await page.locator('input.ataddressinput').fill(address)
    await page.locator('#runAndDeployAtAdressButton').click()
    instance = page.locator('.instance').first()
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    // The first action after restoring is a write, not a read which could hide
    // an execution-head regression. All of this remains inside the local VM.
    await instance.locator('input[title="uint256 v"]').fill('7')
    await instance.getByRole('button', { name: 'set', exact: true }).click()
    await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
    await instance.getByRole('button', { name: 'value', exact: true }).click()
    await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('7')
    await page.screenshot({ path: info.outputPath('legacy-restored-first-write.png') })
  })
}

for (const [locale, message] of [
  ['en', 'VM snapshot content hash is invalid.'],
  ['zh-CN', 'VM 快照内容哈希无效。'],
  ['zh-TW', 'VM 快照內容雜湊無效。']
]) {
  test(`QA250 #70 invalid saved snapshot refuses project export with visible feedback: ${locale}`, async ({ page }) => {
    await page.addInitScript(language => {
      localStorage.setItem('tronide.locale', language)
      localStorage.setItem('tronide.vm.snapshots.v1', JSON.stringify([{ kind: 'tronide-vm-snapshot', schemaVersion: 1, id: 'invalid-fixture', contentHash: '0x' + '0'.repeat(64) }]))
    }, locale)
    await gotoHome(page)
    const original = await page.evaluate(() => localStorage.getItem('tronide.vm.snapshots.v1'))
    let downloads = 0
    page.on('download', () => downloads++)
    const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    await page.locator('[data-id="landingProjectBundleExport"]').click()
    await page.locator('[data-id="landingProjectBundleIncludeVmSnapshot"]').check()
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: message }).first()).toBeVisible()
    expect(downloads).toBe(0)
    expect(await page.evaluate(() => localStorage.getItem('tronide.vm.snapshots.v1'))).toBe(original)
  })
}
