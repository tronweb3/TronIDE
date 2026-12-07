/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page, Locator } from '@playwright/test'
import fs from 'node:fs'
import crypto from 'node:crypto'
import JSZip from 'jszip'
import { gotoHome, ensureSidePanel, expandRunModule, createFile, setEditorText, saveCurrentFile, useBuiltinCompiler, readSavedFile } from './helpers'

async function advanced (page: Page) {
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
}
async function seed (page: Page, files: Record<string, string>) {
  // Synthetic fixture data in the test's fresh browser context, never the user profile.
  await page.evaluate(async files => {
    const fs = (window as any).remixFileSystem
    const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
    for (const [path, content] of Object.entries(files)) fs.writeFileSync('.workspaces/' + workspace + '/' + path, content)
    await (window as any).tronideWorkspaceStorage.whenIdle()
  }, files)
}
async function downloadBundle (page: Page) {
  const pending = page.waitForEvent('download')
  await page.locator('[data-id="landingWorkspaceBundleExport"]').click()
  return JSON.parse(fs.readFileSync((await (await pending).path())!, 'utf8'))
}
async function previewBundle (page: Page, bundle: any) {
  await page.locator('[data-id="landingWorkspaceBundleImport"]').click()
  await page.locator('[data-id="landingWorkspaceBundleFileInput"]').setInputFiles({ name: 'qa-bundle.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bundle)) })
}
async function waitForVisibleFeedback (target: Locator) {
  await expect(target).toBeVisible()
  // Assertions can see DOM text before the toast/modal entry animation ends.
  await target.evaluate(async element => { await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished)) })
  await expect(target).toBeInViewport()
}

test('backup limit stops download instead of returning a partial source package', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('tronide.locale', 'zh-CN'))
  await gotoHome(page); await advanced(page)
  await seed(page, Object.fromEntries(Array.from({ length: 257 }, (_, i) => ['qa-' + i + '.txt', 'fixture ' + i])))
  let downloads = 0; page.on('download', () => { downloads++ })
  await page.locator('[data-id="landingWorkspaceBundleExport"]').click()
  await expect(page.locator('[data-shared="tooltipPopup"]').last()).toContainText('超过 256 个文件')
  expect(downloads).toBe(0)
  expect(await readSavedFile(page, 'qa-256.txt')).toBe('fixture 256')
  await waitForVisibleFeedback(page.locator('[data-shared="tooltipPopup"]').last())
  await page.screenshot({ path: info.outputPath('backup-fail-closed.png') })
})

test('new and legacy backups import across browser locales; localized previews preserve user names', async ({ page, browser }, info) => {
  await gotoHome(page); await advanced(page)
  await seed(page, { 'I.txt': 'upper', 'i.txt': 'lower' })
  const bundle = await downloadBundle(page)
  expect(bundle.manifest.hashOrder).toBe('path-utf16')
  fs.writeFileSync(info.outputPath('workspace-bundle.json'), JSON.stringify(bundle, null, 2))
  const legacy = JSON.parse(JSON.stringify(bundle)); delete legacy.manifest.hashOrder
  legacy.manifest.files.sort((a: any, b: any) => a.path.localeCompare(b.path, 'en'))
  legacy.manifest.contentHash = crypto.createHash('sha256').update(legacy.manifest.files.map((item: any) => item.path + '\0' + legacy.files[item.path]).join('\x01')).digest('hex')
  const context = await browser.newContext({ locale: 'tr-TR' })
  try {
    const dest = await context.newPage()
    await dest.addInitScript(() => localStorage.setItem('tronide.locale', 'zh-CN'))
    await dest.goto(page.url(), { waitUntil: 'domcontentloaded' })
    const { dismissWelcomeModal, dismissAnalyticsConsent } = await import('./helpers')
    await dismissWelcomeModal(dest); await dismissAnalyticsConsent(dest)
    await dest.locator('[data-id="landingWorkspaceStatus"]').waitFor(); await advanced(dest)
    expect(await dest.evaluate(() => Intl.DateTimeFormat().resolvedOptions().locale)).toBe('tr-TR')
    for (const input of [bundle, legacy]) {
      await previewBundle(dest, input)
      await expect(dest.locator('[data-id="landingWorkspaceBundlePreview"]')).toContainText('备份来自工作区')
      await expect(dest.locator('[data-id="landingWorkspaceBundlePreview"]')).toContainText('新增')
      await dest.locator('#modal-footer-cancel').click()
    }
    legacy.files['I.txt'] = 'tampered'
    await previewBundle(dest, legacy)
    await expect(dest.locator('[data-id="modalDialogContainer"]')).toContainText('备份内容校验不一致')
    await expect(dest.locator('[data-id="modalDialogContainer"]')).toContainText('文件 I.txt 的完整性校验失败。')
    await expect(dest.locator('[data-id="modalDialogContainer"]')).not.toContainText('File manifest integrity')
    await waitForVisibleFeedback(dest.locator('[data-id="modalDialogContainer"]'))
    await dest.screenshot({ path: info.outputPath('localized-integrity-error.png') })
  } finally { await context.close() }
  const notice = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.home.notifications') || '[]').find((item: any) => item.title === 'Workspace hand-off exported'))
  expect(typeof notice.message).toBe('string')
  expect(notice.message).not.toContain('[object')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.home.notifications') || '[]').find((item: any) => item.title === 'Workspace hand-off exported').message)).toBe(notice.message)
})

test('DApp rejects 65 arguments without writes and recovers with the supported 64', async ({ page }, info) => {
  await gotoHome(page); await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'dappWorkbenchCard')
  await page.locator('[data-id="dappAddress"]').fill('TJRabPrwbZy45sbavfcjinPJC18kjpRTv8')
  await page.locator('[data-id="dappNetwork"]').selectOption('nile')
  const abi = [{ type: 'function', name: 'many', stateMutability: 'view', inputs: Array.from({ length: 65 }, (_, i) => ({ name: 'p' + i, type: 'uint8' })), outputs: [] }]
  await page.locator('[data-id="dappAbi"]').fill(JSON.stringify(abi))
  await page.locator('[data-id="dappGenerate"]').click()
  await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('64-parameter limit')
  expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('.workspaces/default_workspace/tronide-dapp/app.js'))).toBe(false)
  abi[0].inputs.pop(); await page.locator('[data-id="dappAbi"]').fill(JSON.stringify(abi))
  page.once('dialog', dialog => dialog.accept())
  await page.locator('[data-id="dappGenerate"]').click()
  await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  expect(JSON.parse(await readSavedFile(page, 'tronide-dapp/dapp-manifest.json')).contract.abi[0].inputs).toHaveLength(64)
  await page.screenshot({ path: info.outputPath('dapp-boundary.png') })
})

test('actual VM recording exports the selected overload, fee cap and safe scaffold', async ({ page }, info) => {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort()); await gotoHome(page)
  const source = 'pragma solidity ^0.8.0; contract Overloaded { uint public result; function pick(uint8 x) external {result=8+x*0;} function pick(uint256 x) external {result=256+x*0;} }'
  await createFile(page, 'Overloaded.sol'); await setEditorText(page, source); await saveCurrentFile(page, 'Overloaded.sol', source)
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]'); await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Overloaded')
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('Overloaded')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  const instance = page.locator('.instance').first(); await expect(instance).toBeVisible()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  const input = instance.locator('input[title="uint8 x"]'); await input.fill('7')
  await input.locator('..').locator('button').first().click()
  await expandRunModule(page, 'recorderCard')
  const pending = page.waitForEvent('download'); await page.locator('[data-id="recorderExportTronbox"]').click()
  const download = await pending
  await download.saveAs(info.outputPath('overloaded-project.zip'))
  const zip = await JSZip.loadAsync(fs.readFileSync((await download.path())!))
  const migration = await zip.file('migrations/2_deploy_contracts.js')!.async('string')
  expect(migration).toContain('overloaded["pick(uint8)"]("7", { feeLimit: 400000000 })')
  expect(migration).toContain('deployer.deploy(Overloaded, { feeLimit: 400000000 })')
  expect(await zip.file('.gitignore')!.async('string')).toMatch(/^\.env\n\.env\.\*/)
  expect(await zip.file('README.md')!.async('string')).toContain('may differ from the recording')
  await seed(page, { 'Migrations.sol': 'pragma solidity ^0.8.0; contract MigrationHelper {}' })
  await page.locator('[data-id="recorderExportTronbox"]').click()
  await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText('Migrations.sol does not declare')
  expect(await readSavedFile(page, 'Migrations.sol')).toContain('contract MigrationHelper')
  await waitForVisibleFeedback(page.locator('[data-id="modalDialogContainer"]'))
  await page.screenshot({ path: info.outputPath('scaffold-safe-failure.png') })
})

test('ABI coder conflicts stop flattening but retain a reproducible Standard JSON download', async ({ page }, info) => {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort()); await gotoHome(page)
  const a = 'pragma solidity ^0.8.0; pragma abicoder v1; contract A {}'
  const b = 'pragma solidity ^0.8.0; pragma abicoder v2; import "./A.sol"; contract B is A {}'
  await createFile(page, 'A.sol'); await setEditorText(page, a); await saveCurrentFile(page, 'A.sol', a)
  await createFile(page, 'B.sol'); await setEditorText(page, b); await saveCurrentFile(page, 'B.sol', b)
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]'); await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('B')
  const icon = page.locator('#icon-panel div[plugin="contractVerification"]')
  if (!await icon.count()) {
    await ensureSidePanel(page, 'pluginManager', '#pluginManager')
    await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
  }
  await icon.click()
  await page.locator('[data-id="contractVerificationFlatten"]').click()
  await expect(page.locator('[data-id="contractVerificationStatusResult"]')).toContainText('different ABI coder settings')
  await expect(page.locator('[data-id="contractVerificationFlattenText"]')).toHaveCount(0)
  await page.locator('[data-id="contractVerificationNetworkSelect"]').selectOption('nile')
  await page.locator('[data-id="contractVerificationAddressInput"]').fill('TEwY6oE1BFCg3JsdTVoRrxx4gVLQgZxUHG')
  const pending = page.waitForEvent('download')
  await page.locator('[data-id="contractVerificationDownloadPackage"]').click()
  const pkg = JSON.parse(fs.readFileSync((await (await pending).path())!, 'utf8'))
  expect(pkg.standardJsonInput.sources['A.sol'].content).toBe(a)
  expect(pkg.standardJsonInput.sources['B.sol'].content).toBe(b)
  await page.screenshot({ path: info.outputPath('flatten-json-fallback.png') })
})

test('missing AI key guidance follows both Chinese locales without a model request', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  let calls = 0
  await page.route('**/v1/messages', route => { calls++; return route.abort() })
  await gotoHome(page)
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('Synthetic missing-key check'); await input.press('Enter')
  const notice = page.locator('[data-id="aiRequestNotice"]')
  const reminder = page.locator('.chat-set-reminder-item .need-set-input-item')
  await expect(notice).toContainText('add an API key')
  await expect(reminder).toContainText('add an API key')
  const locale = page.locator('select').filter({ has: page.locator('option[value="zh-CN"]') }).first()
  await locale.selectOption('zh-CN'); await expect(notice).toContainText('请打开 AI 助手设置')
  await expect(reminder).toHaveText('请打开 AI 助手设置并填写 API key（本地 Ollama 无需填写）。')
  await locale.selectOption('zh-TW'); await expect(notice).toContainText('請開啟 AI 助手設定')
  await expect(reminder).toHaveText('請開啟 AI 助手設定並填寫 API key（本機 Ollama 無需填寫）。')
  await expect(reminder).toBeInViewport()
  expect(calls).toBe(0)
  await page.screenshot({ path: info.outputPath('ai-guidance-zh.png') })
})
