import { test, expect, Page } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { gotoHome, dismissWelcomeModal, ensureSidePanel, useBuiltinCompiler, createFile, setEditorText, getEditorText } from './helpers'
const cors = { 'access-control-allow-origin': '*' }
async function activate (page: Page, plugin: string, selector: string) {
  if (!await page.locator(`#icon-panel div[plugin="${plugin}"]`).count()) {
    await ensureSidePanel(page, 'pluginManager', '[data-id=pluginManagerComponentSearchInput]')
    await page.locator(`[data-id="pluginManagerComponentActivateButton${plugin}"]`).click()
  }
  await ensureSidePanel(page, plugin, selector)
}
async function compile (page: Page, name: string) {
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
  await expect(page.locator('[data-id=compiledContracts]')).toContainText(name, { timeout: 45000 })
}
test.beforeEach(async ({ page }) => {
  test.setTimeout(120000)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
})

test('QA211 fallback identifies upstream rather than TVM and the delivered teaching README states actual settings', async ({ page, request }) => {
  await gotoHome(page)
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await expect(page.locator('#versionSelector option[value=builtin]')).toBeAttached()
  await page.locator('#versionSelector').selectOption('builtin')
  await expect(page.locator('#versionSelector option[value=builtin]')).toContainText('not TRON/TVM')
  const readme = await request.get('/assets/zk-teaching/groth16/README.md')
  expect(readme.ok()).toBe(true); expect(await readme.text()).toContain('不能当作 TronIDE 面板设置')
  for (const [language, expected] of [['zh-CN', '非 TRON/TVM'], ['zh-TW', '非 TRON/TVM']]) {
    await page.locator('[data-id=headerInterfaceLanguage]').selectOption(language)
    await expect(page.locator('#versionSelector option[value=builtin]')).toContainText(expected)
  }
})

test('QA211 raw GitHub URL deep link retains relative dependencies through real compilation', async ({ page }) => {
  const root = 'https://raw.githubusercontent.com/qa211/repo/main/src/'
  const requests: string[] = []
  await page.route(root + '**', route => {
    requests.push(route.request().url())
    return route.fulfill({ headers: cors, contentType: 'text/plain', body: route.request().url().endsWith('/Dep.sol')
      ? 'pragma solidity ^0.8.0; contract Dep { function value() external pure returns(uint) {return 42;} }'
      : 'pragma solidity ^0.8.0; import "./Dep.sol"; contract RawMain is Dep {}' })
  })
  await page.goto('/#version=builtin&url=' + encodeURIComponent(root + 'Main.sol'), { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await expect.poll(() => getEditorText(page)).toContain('contract RawMain')
  await compile(page, 'RawMain')
  expect(requests).toContain(root + 'Dep.sol')
})

test('QA211 compiler import blocks loopback before I/O and recovers on an approved bounded source', async ({ page }) => {
  const forbidden: string[] = []
  await page.route('http://127.0.0.1:65520/qa211.sol', route => { forbidden.push(route.request().url()); return route.fulfill({ headers: cors, body: 'contract Unwanted {}' }) })
  await gotoHome(page); await createFile(page, 'ImportPolicy.sol')
  await setEditorText(page, 'pragma solidity ^0.8.0; import "http://127.0.0.1:65520/qa211.sol"; contract ImportPolicy {}')
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
  await expect(page.locator('#compileTabView')).toContainText('not found http://127.0.0.1:65520/qa211.sol', { timeout: 45000 })
  expect(forbidden).toEqual([])
  const approved = 'https://raw.githubusercontent.com/qa211/repo/main/Allowed.sol'
  await page.route(approved, route => route.fulfill({ headers: cors, contentType: 'text/plain', body: 'pragma solidity ^0.8.0; contract Allowed {}' }))
  await setEditorText(page, `pragma solidity ^0.8.0; import "${approved}"; contract ImportPolicy is Allowed {}`)
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
  await expect(page.locator('[data-id=compiledContracts]')).toContainText('ImportPolicy', { timeout: 45000 })
})

test('QA211 real remixd node_modules compile enables analysis and verification; changed dependency blocks both', async ({ page }) => {
  const fixture = process.env.TRONIDE_REMIXD_FIXTURE
  test.skip(!fixture, 'Requires this task’s real loopback remixd fixture')
  const dependencyPath = path.join(fixture!, 'node_modules/@qa211/Dep.sol')
  await fs.mkdir(path.dirname(dependencyPath), { recursive: true })
  const dependency = 'pragma solidity ^0.8.0; contract LocalDep { function value() external pure returns(uint) {return 42;} }'
  await fs.writeFile(dependencyPath, dependency)
  await fs.writeFile(path.join(fixture!, 'LocalMain.sol'), 'pragma solidity ^0.8.0; import "@qa211/Dep.sol"; contract LocalMain is LocalDep {}')
  await gotoHome(page)
  await ensureSidePanel(page, 'pluginManager', '[data-id=pluginManagerComponentSearchInput]')
  await page.locator('[data-id=pluginManagerComponentActivateButtonremixd]').click()
  await page.locator('[data-id=modalDialogContainer] #modal-footer-ok').click()
  await expect(page.locator('[data-id=modalDialogContainer]')).toBeHidden({ timeout: 30000 })
  await ensureSidePanel(page, 'filePanel', '[data-id=workspacesSelect]')
  await page.locator('[data-path="LocalMain.sol"]').first().click()
  await compile(page, 'LocalMain')
  await activate(page, 'solidityStaticAnalysis', '#staticanalysisButton')
  await expect(page.locator('#staticanalysisButton button')).toBeEnabled()
  await expect(page.locator('[data-id=staticAnalysisRunStatus]')).toContainText('completed')
  await activate(page, 'contractVerification', '[data-id=contractVerificationPlugin]')
  await page.locator('[data-id=contractVerificationNetworkSelect]').selectOption('nile')
  await page.locator('[data-id=contractVerificationAddressInput]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  const downloaded = page.waitForEvent('download')
  await page.locator('[data-id=contractVerificationDownloadPackage]').click()
  const download = await downloaded
  const packageText = await fs.readFile((await download.path())!, 'utf8')
  expect(packageText).toContain(dependency)
  await fs.writeFile(dependencyPath, dependency.replace('return 42', 'return 99'))
  await page.locator('[data-id=contractVerificationGeneratePackage]').click()
  await expect(page.locator('[data-id=contractVerificationStatusResult]')).toContainText('Source changed')
  await activate(page, 'solidityStaticAnalysis', '#staticanalysisButton')
  await expect(page.locator('#staticanalysisButton button')).toBeDisabled()
  await fs.writeFile(dependencyPath, dependency)
})
