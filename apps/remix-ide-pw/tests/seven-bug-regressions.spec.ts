import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, createFile, setEditorText, getEditorText, readSavedFile, useBuiltinCompiler, seedGithubBffSession } from './helpers'
const JSZip = require('jszip')
const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract QA { uint public value; }\n'
test.setTimeout(180_000)
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  // No real remote writes or model calls: these tests use isolated browser data.
  await page.route('**/*', r => ['GET', 'HEAD', 'OPTIONS'].includes(r.request().method()) ? r.continue() : r.abort())
  page.on('dialog', d => d.type() === 'beforeunload' ? d.accept() : d.dismiss())
})
async function workspace(page: Page, name: string, template = 'empty') {
  await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption(template)
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
}
async function edit(page: Page, name: string, content: string) {
  await ensureFilePanel(page)
  await createFile(page, name)
  await setEditorText(page, content)
}
async function compile(page: Page) {
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('QA', { timeout: 60_000 })
}
async function activate(page: Page, plugin: string, selector: string) {
  if (await page.locator(selector).isVisible()) return
  if (await page.locator('#icon-panel div[plugin="' + plugin + '"]').count()) {
    await ensureSidePanel(page, plugin, selector)
    return
  }
  await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentSearchInput"]')
  await page.locator('[data-id="pluginManagerComponentSearchInput"]').fill(plugin)
  await page.locator('[data-id="pluginManagerComponentActivateButton' + plugin + '"]').click()
  if (!await page.locator(selector).isVisible() && await page.locator('#icon-panel div[plugin="' + plugin + '"]').count()) {
    await page.locator('#icon-panel div[plugin="' + plugin + '"]').click()
  }
  await page.locator(selector).waitFor({ state: 'visible', timeout: 15_000 })
}

test('BUG-001: unavailable provider offers durable save and reload, not an installation claim', async ({ page }) => {
  await gotoHome(page)
  await workspace(page, 'wallet-reload')
  await edit(page, 'notes.txt', 'unsaved 中文 wallet reload')
  await page.locator('[data-id="headerWalletConnect"]').click()
  await expect(page.locator('[data-id="headerWalletConnectPrompt"]')).toContainText('already installed and enabled')
  await page.locator('[data-id="headerWalletConnectRetry"]').click()
  await expect(page.locator('[data-id="headerWalletReload"]')).toBeVisible()
  await Promise.all([page.waitForEvent('domcontentloaded'), page.locator('[data-id="headerWalletReload"]').click()])
  await expect(page.locator('#workspacesSelect')).toHaveValue('wallet-reload', { timeout: 60_000 })
  await expect.poll(() => readSavedFile(page, 'notes.txt')).toBe('unsaved 中文 wallet reload')
})

test('BUG-002: slow approval restores exact bytes and keeps the restore tab visible', async ({ page }) => {
  await gotoHome(page)
  const zip = new JSZip()
  zip.file('.workspaces/slow-restore/中文.txt', 'héllo 🌍\n  whitespace  \n')
  const buffer = await zip.generateAsync({ type: 'nodebuffer' })
  await activate(page, 'restorebackupzip', 'iframe#plugin-restorebackupzip')
  const frame = page.frameLocator('iframe#plugin-restorebackupzip')
  await frame.locator('#file-input').setInputFiles({ name: 'qa.zip', mimeType: 'application/zip', buffer })
  await frame.locator('.importfile').click()
  const permission = page.locator('[data-id="permissionHandlerMessage"]')
  const slow = new Set<string>()
  for (let count = 0; count < 20; count++) {
    if ((await frame.locator('#restore-status').textContent())?.includes('Restore completed')) break
    await permission.waitFor({ state: 'visible', timeout: 15_000 })
    const text = await permission.textContent() || ''
    const method = text.match(/access to "([^"]+)"/)?.[1] || text
    if (['getWorkspaces', 'createWorkspace', 'setWorkspace'].includes(method) && !slow.has(method)) {
      slow.add(method)
      await page.waitForTimeout(12_000) // deliberately longer than the old RPC budget
      await expect(frame.locator('#restore-status')).not.toContainText('failed')
    }
    await page.locator('#modal-footer-ok').click()
    await page.waitForTimeout(250)
  }
  expect(slow.has('getWorkspaces')).toBe(true)
  expect(slow.has('createWorkspace')).toBe(true)
  await expect(frame.locator('#restore-status')).toContainText('Restore completed', { timeout: 20_000 })
  await expect(page.locator('iframe#plugin-restorebackupzip')).toBeVisible()
  await expect.poll(() => readSavedFile(page, '中文.txt')).toBe('héllo 🌍\n  whitespace  \n')
})

test('BUG-003: same-tab deep link changes compiler and restores successful import on reload', async ({ page }) => {
  await gotoHome(page)
  await workspace(page, 'before-link')
  await edit(page, 'QA.sol', source)
  await compile(page)
  const versions = await page.locator('#versionSelector option').evaluateAll(es => es.map(e => (e as HTMLOptionElement).value))
  const other = versions.find(v => v.startsWith('soljson-v0.8.31'))
  expect(other).toBeTruthy()
  await page.locator('#versionSelector').selectOption(other!)
  const payload = encodeURIComponent(Buffer.from(source + '// link héllo 🌍').toString('base64'))
  await page.goto('/#code=' + payload + '&deployProxy=true&version=builtin')
  await expect(page.locator('#workspacesSelect')).toHaveValue('code-sample')
  await expect.poll(() => getEditorText(page)).toContain('link héllo')
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await expect(page.locator('#versionSelector')).toHaveValue('builtin')
  await page.reload()
  await expect(page.locator('#workspacesSelect')).toHaveValue('code-sample', { timeout: 60_000 })
  await expect.poll(() => page.evaluate(() => localStorage.getItem('tronide.lastWorkspace'))).toBe('before-link')
})

test('BUG-004/005: Home does not block staging; public gist excludes Git and credential/binary fixtures', async ({ page }) => {
  await gotoHome(page)
  // This fixture reloads and expects Home; establish it before opening files.
  await seedGithubBffSession(page, 'qa-long-github-account')
  await workspace(page, 'git-origin')
  await edit(page, 'old.sol', source)
  await workspace(page, 'git-target', 'simple-storage')
  await page.locator('.homeIcon').click()
  await activate(page, 'gitPanel', '[data-id="gitPanel"]')
  if (await page.locator('[data-id="gitInit"]').isVisible()) await page.locator('[data-id="gitInit"]').click()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitStageAll"]')).toHaveCount(0)
  // Add synthetic metadata/secret/binary fixtures only to this fresh test context.
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const root = '.workspaces/git-target/'
    fs.writeFileSync(root + '.env', 'QA_ONLY_SENTINEL=not-a-secret')
    fs.writeFileSync(root + 'binary.bin', '\0invalid-text')
    fs.writeFileSync(root + '.git/config', '[core]\nrepositoryformatversion = 0\n')
  })
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerNewFilepublishToGist"]').click()
  const preview = page.locator('[data-id="gistExactPayload"]')
  await expect(preview).toBeVisible()
  const payload = JSON.parse(await preview.textContent() || '{}')
  const files = Object.keys(payload.files)
  expect(files.length).toBeGreaterThan(0)
  expect(files.every(f => !/\.git|\.env|binary/.test(f))).toBe(true)
  await expect(page.locator('[data-id="gistExcludedFiles"]')).toContainText('.git')
  await expect(page.locator('[data-id="gistExcludedFiles"]')).toContainText('.env')
  await page.locator('[data-id$="ModalDialogContainer-react"]').filter({ has: preview }).locator('.modal-cancel').click()
})

test('BUG-006: recompiling edited source enables analysis and reports the new tx.origin risk', async ({ page }) => {
  await gotoHome(page)
  await workspace(page, 'analysis-edit')
  await edit(page, 'QA.sol', source)
  await compile(page)
  await activate(page, 'solidityStaticAnalysis', '#staticanalysisButton button')
  await expect(page.locator('#staticanalysisButton button')).toBeEnabled()
  await setEditorText(page, source.replace('uint public value;', 'function risky() public view returns (bool) { return tx.origin == msg.sender; }'))
  await compile(page)
  // Wait for the new artifact, not the previous contract selector entry.
  await expect.poll(() => readSavedFile(page, 'artifacts/QA.json')).toContain('risky')
  await activate(page, 'solidityStaticAnalysis', '#staticanalysisButton button')
  await expect(page.locator('#staticanalysisButton button')).toBeEnabled()
  await page.locator('#staticanalysisButton button').click()
  await expect(page.locator('#staticAnalyserView')).toContainText('tx.origin', { timeout: 30_000 })
})

test('BUG-007: immediate Run uses the edited failing assertion, then recovers on a passing edit', async ({ page }) => {
  await gotoHome(page)
  await workspace(page, 'unit-save', 'simple-storage')
  await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await page.locator('[data-id="treeViewLitreeViewItemcontracts/SimpleStorage.sol"]').click()
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await activate(page, 'solidityUnitTesting', '[data-id="testTabGenerateTestFile"]')
  // The simple-storage template has no tests directory. Create it through the
  // public control before generating a sample; do not bypass path validation.
  await expect(page.locator('[data-id="uiPathInput"]')).toHaveValue('tests')
  await page.locator('[data-id="testTabGenerateTestFolder"]').click()
  await expect(page.locator('[data-id="testTabGenerateTestFile"]')).toBeEnabled()
  await page.locator('[data-id="testTabGenerateTestFile"]').click()
  await expect.poll(() => getEditorText(page)).toContain('Assert.ok(2 == 2')
  const original = await getEditorText(page)
  const run = page.locator('[data-id="testTabRunTestsTabRunAction"]')
  await run.click()
  await expect(page.locator('[data-id="testTabSolidityUnitTestsOutput"]')).toContainText('Passing: 5', { timeout: 90_000 })
  await setEditorText(page, original.replace('2 == 2', '2 == 3'))
  await run.click() // intentionally do not save or wait for autosave
  await expect(page.locator('[data-id="testTabSolidityUnitTestsOutput"]')).toContainText('Failing: 1', { timeout: 90_000 })
  await expect(page.locator('[data-id="testTabSolidityUnitTestsOutput"]')).toContainText('Passing: 4')
  await setEditorText(page, original)
  await run.click()
  await expect(page.locator('[data-id="testTabSolidityUnitTestsOutput"]')).toContainText('Passing: 5', { timeout: 90_000 })
  await expect(page.locator('[data-id="testTabSolidityUnitTestsOutput"]')).not.toContainText('Failing: 1')
})

test('Header: full desktop account labels and non-overlapping controls across widths', async ({ page }, info) => {
  // Synthetic provider: layout/liveness only, no extension or chain signing.
  await page.addInitScript(() => {
    const w = window as any
    const account = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
    w.tronWeb = {
      defaultAddress: { base58: account, hex: '410000000000000000000000000000000000000000' },
      fullNode: { host: 'https://nile.trongrid.io', headers: {} }, ready: true,
      trx: { getBlock: async () => ({ blockID: '0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc' }), getNodeInfo: async () => ({}) }
    }
    w.tronLink = { ready: true, tronWeb: w.tronWeb, request: async () => [account], on: () => {}, removeListener: () => {} }
  })
  await gotoHome(page)
  await seedGithubBffSession(page, 'qa-long-github-account')
  await workspace(page, 'qa11-gray-20260911')
  for (const width of [2880, 1920, 1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const github = page.locator('[data-id="headerGithubConnect"]')
    await expect(github).toBeVisible()
    if (width >= 1440) {
      expect(await github.locator('span').evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true)
      const wallet = page.locator('[data-id="headerWalletConnect"]')
      await expect(wallet).toContainText('Nile')
      expect(await wallet.locator('span').last().evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true)
      const menu = await page.locator('.header-workspace-menu').boundingBox()
      const right = await page.locator('.header-right-cluster').boundingBox()
      expect(menu!.x + menu!.width).toBeLessThanOrEqual(right!.x)
    }
    expect((await github.boundingBox())!.x).toBeGreaterThanOrEqual(0)
    await page.screenshot({ path: info.outputPath('header-' + width + '.png') })
  }
})
