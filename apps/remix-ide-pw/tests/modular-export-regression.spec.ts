/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page, TestInfo } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import JSZip from 'jszip'
import { blockCompilerSources, gotoHome, ensureSidePanel, expandRunModule, createFile, setEditorText, saveCurrentFile, useBuiltinCompiler, readSavedFile, getEditorText } from './helpers'

const entry = (name = 'read', stateMutability = 'view') => ({ type: 'function', name, stateMutability, inputs: [], outputs: [] })
const status = (page: Page) => page.locator('[data-id="dappWorkbenchStatus"]')
async function evidence (page: Page, info: TestInfo) {
  await page.screenshot({ path: info.outputPath('verified.png') })
}
async function seed (page: Page, files: Record<string, string>) {
  await page.evaluate(async files => {
    const fs = (window as any).remixFileSystem
    const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
    for (const [path, content] of Object.entries(files)) {
      const full = '.workspaces/' + workspace + '/' + path
      const parts = full.split('/')
      for (let i = 1; i < parts.length; i++) {
        const directory = parts.slice(0, i).join('/')
        if (!fs.existsSync(directory)) fs.mkdirSync(directory)
      }
      fs.writeFileSync(full, content)
    }
    await (window as any).tronideWorkspaceStorage.whenIdle()
  }, files)
}
async function dapp (page: Page, abi = [entry()], generate = true) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'dappWorkbenchCard')
  await page.locator('[data-id="dappAddress"]').fill('TJRabPrwbZy45sbavfcjinPJC18kjpRTv8')
  await page.locator('[data-id="dappNetwork"]').selectOption('nile')
  await page.locator('[data-id="dappContractName"]').fill('QAProbe')
  await page.locator('[data-id="dappAbi"]').fill(JSON.stringify(abi))
  page.on('dialog', dialog => dialog.accept())
  if (generate) {
    await page.locator('[data-id="dappGenerate"]').click()
    await expect(status(page)).toContainText('Generated 6 files')
  }
}
async function compileDeploy (page: Page, name: string, source: string, optimize = false) {
  await gotoHome(page)
  await createFile(page, name + '.sol')
  const initialSource = optimize ? source.replace('contract ' + name, 'contract BeforeSettings') : source
  await setEditorText(page, initialSource)
  await saveCurrentFile(page, name + '.sol', initialSource)
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  if (optimize) {
    await page.locator('#autoCompile').setChecked(false, { force: true })
    await page.locator('#optimize').setChecked(true, { force: true })
    await page.locator('#runs').fill('777')
    await page.locator('#runs').blur()
    await setEditorText(page, source)
    await saveCurrentFile(page, name + '.sol', source)
  }
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"] option').filter({ hasText: new RegExp('^' + name + '(?: |$)') })).toHaveCount(1)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await page.locator('#runTabView select').filter({ has: page.locator('option[value="' + name + '"]') }).selectOption(name)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance').first()).toBeVisible({ timeout: 30_000 })
  await expandRunModule(page, 'recorderCard')
  return page.locator('.instance').first()
}

test('invalid ABI names are rejected and valid dollar identifiers still generate', async ({ page }, info) => {
  await dapp(page, [entry(), entry('qa"><img src=x onerror="document.body.dataset.qaInjected=1">')], false)
  await page.locator('[data-id="dappGenerate"]').click()
  await expect(status(page)).toContainText('Invalid ABI function name')
  expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('.workspaces/' + (document.querySelector('#workspacesSelect') as HTMLSelectElement).value + '/tronide-dapp/app.js'))).toBe(false)
  await page.locator('[data-id="dappAbi"]').fill(JSON.stringify([entry('$read')]))
  await page.locator('[data-id="dappGenerate"]').click()
  await expect(status(page)).toContainText('Generated 6 files')
  expect(await readSavedFile(page, 'tronide-dapp/app.js')).toContain('$read()')
  await evidence(page, info)
})

test('DApp export blocks an oversized secret-bearing tail without truncating the workspace file', async ({ page }, info) => {
  await dapp(page)
  const original = await readSavedFile(page, 'tronide-dapp/app.js')
  const edited = original + '\n/*' + 'x'.repeat(300000) + '*/\nconst apiKey = "QA_SYNTHETIC_NOT_A_REAL_KEY";'
  await seed(page, { 'tronide-dapp/app.js': edited })
  const downloads: string[] = []
  page.on('download', download => downloads.push(download.suggestedFilename()))
  await page.locator('[data-id="dappInspect"]').click()
  await expect(status(page)).toContainText('300000-character limit')
  // A failed inspection revokes the checked project before any export click.
  await expect(page.locator('[data-id="dappDownload"]')).toBeDisabled()
  await expect(page.locator('[data-id="dappOpenPreview"]')).toBeDisabled()
  expect(downloads).toEqual([])
  expect(await readSavedFile(page, 'tronide-dapp/app.js')).toBe(edited)
  await evidence(page, info)
})

test('DApp export accepts the public zero bytes32 constant and preserves its content', async ({ page }, info) => {
  await dapp(page)
  const marker = '\nconst ZERO_BYTES32 = "0x' + '0'.repeat(64) + '";'
  await seed(page, { 'tronide-dapp/app.js': (await readSavedFile(page, 'tronide-dapp/app.js')) + marker })
  await page.locator('[data-id="dappInspect"]').click()
  await expect(status(page)).toContainText('Project files checked')
  const download = page.waitForEvent('download')
  await page.locator('[data-id="dappDownload"]').click()
  const zip = await JSZip.loadAsync(await readFile((await (await download).path())!))
  expect(await zip.file('app.js')!.async('string')).toContain(marker)
  await evidence(page, info)
})

test('generated DApp responds to wallet network and account events without reconnecting', async ({ page, context }, info) => {
  await dapp(page, [entry('write', 'nonpayable')])
  const html = await readSavedFile(page, 'tronide-dapp/index.html')
  const app = await readSavedFile(page, 'tronide-dapp/app.js')
  const output = await context.newPage()
  await output.setContent(html.replace('<script src="./app.js"></script>', '').replace('<link rel="stylesheet" href="./styles.css">', ''))
  await output.evaluate(() => { (window as any).tronWeb = { defaultAddress: { base58: 'TSynthetic' }, fullNode: { host: 'https://api.shasta.trongrid.io' } } })
  await output.addScriptTag({ content: app })
  await expect(output.locator('.action')).toBeDisabled()
  await output.evaluate(() => {
    ;(window as any).tronWeb.fullNode.host = 'https://nile.trongrid.io'
    window.postMessage({ message: { action: 'setNode' } }, '*')
  })
  await expect(output.locator('.action')).toBeEnabled()
  await output.evaluate(() => {
    ;(window as any).tronWeb.defaultAddress.base58 = ''
    window.postMessage({ message: { action: 'setAccount' } }, '*')
  })
  await expect(output.locator('.action')).toBeDisabled()
  await evidence(output, info)
})

test('TronBox ZIP uses safe runtime aliases and the recorded optimizer settings', async ({ page }, info) => {
  await compileDeploy(page, 'artifacts', 'pragma solidity ^0.8.0; contract artifacts { uint public v; function set(uint x) public {v=x*2+3;} }', true)
  const download = page.waitForEvent('download')
  await page.locator('[data-id="recorderExportTronbox"]').click()
  const zip = await JSZip.loadAsync(await readFile((await (await download).path())!))
  const names: string[] = []
  const sandbox = { module: { exports: {} as any }, artifacts: { require: (name: string) => ({ name, deployed: async () => ({}) }) }, process: { env: {} } }
  vm.runInNewContext(await zip.file('migrations/2_deploy_contracts.js')!.async('string'), sandbox)
  await sandbox.module.exports({ deploy: async (artifact: any) => { names.push(artifact.name) } })
  expect(names).toEqual(['artifacts'])
  vm.runInNewContext(await zip.file('tronbox-config.js')!.async('string'), sandbox)
  expect(sandbox.module.exports.compilers.solc.settings.optimizer).toEqual({ enabled: true, runs: 777 })
  const metadata = JSON.parse(await zip.file('tronide-export.json')!.async('string'))
  expect(metadata.solc.source).toBe('scenario')
  expect(metadata.solc.settings.optimizer).toEqual({ enabled: true, runs: 777 })
  await evidence(page, info)
})

test('Recorder replays literal created markers as strings and exports them unchanged', async ({ page }, info) => {
  const instance = await compileDeploy(page, 'StringProbe', 'pragma solidity ^0.8.0; contract StringProbe { string public value; function set(string memory x) public {value=x;} }')
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.locator('input[title="string x"]').fill('created{123}')
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('2')
  await page.locator('button.savetransaction').click()
  await page.locator('#modal-footer-ok').click()
  await expect.poll(() => getEditorText(page)).toContain('created{123}')
  const saved = JSON.parse(await getEditorText(page))
  expect(saved.transactions[0].record.compiler.settings.optimizer).toHaveProperty('enabled')
  const download = page.waitForEvent('download')
  await page.locator('[data-id="recorderExportTronbox"]').click()
  const zip = await JSZip.loadAsync(await readFile((await (await download).path())!))
  expect(await zip.file('migrations/2_deploy_contracts.js')!.async('string')).toContain('.set("created{123}", { feeLimit: 400000000 })')
  await page.locator('button.runtransaction').click()
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(2, { timeout: 30_000 })
  await expect(page.locator('.instance')).toHaveCount(2)
  for (const item of await page.locator('.instance').all()) {
    const read = item.getByRole('button', { name: 'value', exact: true })
    if (!(await read.isVisible())) await item.locator('[data-id="universalDappUiTitleExpander"]').click()
    await read.click()
    await expect(item.locator('[data-contract-call-result="read"]')).toContainText('created{123}')
  }
  await evidence(page, info)
})

test('encrypted backups explain replacement while retaining one latest snapshot', async ({ page }, info) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  await page.locator('[data-id="encryptedSyncPassphrase"]').fill('synthetic-recovery-only-2026')
  await page.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(page.locator('[data-id="encryptedSyncStatus"]')).toContainText('Unlocked for this tab')
  await page.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(page.locator('[data-id="encryptedSyncStatus"]')).toContainText('Replaces any pending backup')
  const first = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.encrypted-sync.outbox.v1')!))
  await seed(page, { 'backup-marker.txt': 'SECOND SNAPSHOT' })
  await page.locator('[data-id="encryptedSyncQueue"]').click()
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tronide.encrypted-sync.outbox.v1')!)[0].envelope.ciphertext)).not.toBe(first[0].envelope.ciphertext)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.encrypted-sync.outbox.v1')!).length)).toBe(1)
  await evidence(page, info)
})

test('ZK download shows progress until the real ZIP is ready', async ({ page }, info) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'zkTeachingCard')
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  await page.route('**/assets/zk-teaching/groth16/**', async route => { await delayed; await route.continue() })
  const button = page.locator('[data-id="zkTeachingDownload"]')
  const download = page.waitForEvent('download')
  await button.click()
  try {
    await expect(button).toBeDisabled()
    await expect(page.locator('[data-id="zkTeachingStatus"]')).toContainText('Preparing download')
    await evidence(page, info)
  } finally { release() }
  const zip = await JSZip.loadAsync(await readFile((await (await download).path())!))
  expect(Object.keys(zip.files).length).toBeGreaterThan(5)
  await expect(button).toBeEnabled()
  await expect(page.locator('[data-id="zkTeachingStatus"]')).toContainText('Download ready')
})

test('AI composer makes its existing limit visible and clears it when shortened', async ({ page }, info) => {
  await blockCompilerSources(page); await gotoHome(page)
  const composer = page.locator('.textarea-wrapper textarea')
  await expect(composer).toBeVisible()
  await composer.fill('x'.repeat(100016))
  await expect(composer).toHaveValue('x'.repeat(100000))
  await expect(page.locator('#aiInputLimit')).toHaveText('Limit reached: 100000 characters. Extra text is not added.')
  for (const [locale, message] of [['zh-CN', '已达 100000 字符上限，超出部分未加入。'], ['zh-TW', '已達 100000 字元上限，超出部分未加入。']]) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(page.locator('#aiInputLimit')).toHaveText(message)
  }
  expect(await page.locator('#aiInputLimit').evaluate(element => {
    const rect = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  })).toBe(true)
  await evidence(page, info)
  await composer.fill('An ordinary question')
  await expect(page.locator('#aiInputLimit')).toHaveCount(0)
  await expect(composer).toHaveValue('An ordinary question')
})
