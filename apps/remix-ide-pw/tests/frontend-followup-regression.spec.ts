import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureSidePanel, useBuiltinCompiler, expandRunModule } from './helpers'

async function plugin (page: Page, id: string) {
  const icon = page.locator(`#icon-panel div[plugin="${id}"]`)
  if (!await icon.count()) {
    await ensureSidePanel(page, 'pluginManager', '#pluginManager')
    await page.locator(`[data-id="pluginManagerComponentActivateButton${id}"]`).click()
  }
  await icon.click()
}
async function dapp (page: Page) {
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'dappWorkbenchCard')
  return page.locator('[data-id="dappWorkbenchCard"]')
}

test('F04: workspace-root test directory writes into the displayed folder', async ({ page }) => {
  await gotoHome(page)
  await plugin(page, 'solidityUnitTesting')
  await page.locator('#utPath').fill('/contracts')
  await page.locator('#utPath').press('Enter')
  await expect(page.locator('#utPath')).toHaveValue('contracts')
  await page.locator('[data-id="testTabGenerateTestFile"]').click()
  await expect(page.locator('remix-tab[id$="_test.sol"]')).toBeVisible()
  const files = await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    return { contracts: fs.readdirSync('.workspaces/default_workspace/contracts'), tests: fs.readdirSync('.workspaces/default_workspace/tests') }
  })
  expect(files.contracts).toContain('newFile_test.sol')
  expect(files.tests).not.toContain('newFile_test.sol')
})

test('F05: test discovery excludes lookalike extensions and directories', async ({ page }) => {
  await gotoHome(page)
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const dir = '.workspaces/default_workspace/tests'
    if (!fs.existsSync(dir)) fs.mkdirSync(dir)
    fs.writeFileSync(dir + '/notes_testXsol', 'Synthetic note, not Solidity')
    fs.writeFileSync(dir + '/_test.sol', 'pragma solidity >=0.7.0 <0.9.0; contract Sample {}')
    fs.mkdirSync(dir + '/directory_test.sol')
  })
  await plugin(page, 'solidityUnitTesting')
  await expect(page.locator('#testView').getByRole('checkbox', { name: 'tests/_test.sol', exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: /notes_testXsol/ })).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: /directory_test\.sol/ })).toHaveCount(0)
})

test('F06: file-as-directory fails before generation and a corrected folder recovers', async ({ page }) => {
  await gotoHome(page)
  await plugin(page, 'solidityUnitTesting')
  await page.locator('#utPath').fill('contracts/1_Storage.sol')
  await page.locator('#utPath').press('Enter')
  await expect(page.locator('[data-id="testTabGenerateTestFile"]')).toBeDisabled()
  await expect(page.locator('[data-id="testTabGenerateTestFolder"]')).toBeDisabled()
  await expect(page.locator('#testDirectoryError')).toHaveText('Choose a directory, not a file.')
  await page.locator('#utPath').fill('contracts')
  await page.locator('#utPath').press('Enter')
  await expect(page.locator('[data-id="testTabGenerateTestFile"]')).toBeEnabled()
  await expect(page.locator('#testDirectoryError')).toBeEmpty()
  await page.locator('#utPath').fill('qa-new-tests')
  await page.locator('#utPath').press('Enter')
  await page.locator('[data-id="testTabGenerateTestFolder"]').click()
  await expect(page.locator('[data-id="testTabGenerateTestFile"]')).toBeEnabled()
  await page.locator('[data-id="testTabGenerateTestFile"]').click()
  await expect(page.locator('remix-tab[id$="qa-new-tests/newFile_test.sol"]')).toBeVisible()
})

test('F01: delayed old VM receipt cannot replace a newer debugger target', async ({ page }) => {
  await gotoHome(page)
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage')
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('Storage')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('[data-shared="txLoggerDebugButton"]')).toHaveCount(1)
  await page.locator('[data-shared="txLoggerDebugButton"]').click()
  await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 30000 })
  const hash = await page.locator('#txinput').inputValue()
  // Isolated fault injection at the debugger API: only delay one real VM receipt.
  await page.locator('#txinput').evaluate(async (el: any) => {
    const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'))
    for (let fiber = el[key]; fiber; fiber = fiber.return) {
      const api = fiber.memoizedProps?.debuggerAPI
      if (!api) continue
      const web3 = await api.getDebugWeb3()
      const original = web3.eth.getTransactionReceipt.bind(web3.eth)
      let held = false
      web3.eth.getTransactionReceipt = async (...args: any[]) => {
        if (held) return original(...args)
        held = true
        await new Promise(resolve => { (window as any).__releaseReceipt = resolve })
        const result = await original(...args)
        ;(window as any).__receiptReturned = true
        return result
      }
      return
    }
    throw new Error('Debugger API not found')
  })
  await page.getByRole('button', { name: 'Stop debugging', exact: true }).click()
  await page.locator('#txinput').fill(hash)
  await page.locator('#load').click()
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__releaseReceipt))).toBe(true)
  const newer = '0x' + 'b'.repeat(64)
  await page.locator('#txinput').fill(newer)
  await page.locator('#load').click()
  await expect(page.locator('#debugView')).toContainText('Transaction not found')
  await page.evaluate(() => (window as any).__releaseReceipt())
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__receiptReturned))).toBe(true)
  await expect(page.locator('#txinput')).toHaveValue(newer)
  await expect(page.getByRole('button', { name: 'Start debugging', exact: true })).toBeVisible()
  await expect(page.locator('[data-id="stepdetail"]')).toHaveCount(0)
  // The current request still recovers normally after the race.
  await page.locator('#txinput').fill(hash)
  await page.locator('#load').click()
  await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:')
})

test('F03: inaccessible saved snapshots show a recoverable warning, not an empty history', async ({ page }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.getItem
    ;(window as any).__allowSnapshots = false
    Storage.prototype.getItem = function (key) {
      if (key === 'tronide.vm.snapshots.v1' && !(window as any).__allowSnapshots) throw new DOMException('Synthetic denial', 'SecurityError')
      return original.call(this, key)
    }
  })
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'vmSnapshotsCard')
  const list = page.locator('[data-id="vmSnapshotList"]')
  await expect(list).toContainText('Saved VM snapshots could not be read.')
  await expect(list).not.toContainText('No VM snapshots saved')
  await page.evaluate(() => { (window as any).__allowSnapshots = true })
  await page.locator('[data-id="vmSnapshotRefresh"]').click()
  await expect(list).toContainText('No VM snapshots saved')
})

test('O01: one double-click saves exactly one persistent VM state', async ({ page }) => {
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'vmSnapshotsCard')
  await page.locator('[data-id="vmSnapshotLabel"]').fill('QA double-click')
  await page.locator('[data-id="vmSnapshotCreate"]').dblclick()
  await expect(page.locator('[data-id="vmSnapshotRow"]')).toHaveCount(1)
  await expect(page.locator('[data-id="vmSnapshotCreate"]')).toBeEnabled()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.vm.snapshots.v1') || '[]').map((s: any) => s.label))
  expect(saved).toEqual(['QA double-click'])
})

test('F02: changed DApp inputs cannot silently open or download the previous project', async ({ page }) => {
  const card = await dapp(page)
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await card.locator('[data-id="dappContractName"]').fill('ProbeOne')
  await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([{ type: 'function', name: 'read', stateMutability: 'view', inputs: [], outputs: [] }]))
  page.on('dialog', dialog => dialog.accept())
  await card.locator('[data-id="dappGenerate"]').click()
  const status = card.locator('[data-id="dappWorkbenchStatus"]')
  await expect(status).toContainText('Generated 6 files')
  await card.locator('[data-id="dappContractName"]').fill('ProbeTwo')
  await card.locator('[data-id="dappNetwork"]').selectOption('shasta')
  const popups: Page[] = []; const downloads = []
  page.on('popup', p => popups.push(p)); page.on('download', d => downloads.push(d))
  // Stale inputs disable the public actions before a click can dispatch.
  // Keep the no-popup/download checks and the saved-project recovery below.
  await expect(status).toContainText('Settings changed. Check the current project before opening the preview.')
  for (const id of ['dappOpenPreview', 'dappDownload']) {
    await expect(card.locator(`[data-id="${id}"]`)).toBeDisabled()
  }
  expect(popups).toHaveLength(0); expect(downloads).toHaveLength(0)
  await card.locator('[data-id="dappInspect"]').click()
  await expect(card.locator('[data-id="dappContractName"]')).toHaveValue('ProbeOne')
  await expect(card.locator('[data-id="dappNetwork"]')).toHaveValue('nile')
  const popup = page.waitForEvent('popup')
  await card.locator('[data-id="dappOpenPreview"]').click()
  const preview = await popup
  const frame = preview
    .frameLocator('iframe[title="TronIDE preview boundary"]')
    .frameLocator('iframe[title="TronIDE isolated DApp preview"]')
  await expect(frame.locator('#contract')).toContainText('ProbeOne')
  await expect(frame.locator('#connect')).toBeDisabled()
  await preview.close()
})

for (const [locale, bytecode, empty, missing] of [
  ['zh-CN', '运行时字节码', '请先生成 DApp 项目', '缺少项目文件：index.html'],
  ['zh-TW', '執行階段位元組碼', '請先產生 DApp 專案', '缺少專案檔案：index.html']
]) {
  test(`F07: verification workflow is current and localized in ${locale}`, async ({ page }) => {
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    await gotoHome(page)
    await plugin(page, 'contractVerification')
    await expect(page.locator('[data-id="contractVerificationPlugin"]')).toContainText(bytecode)
    await expect(page.locator('[data-id="contractVerificationPlugin"]')).not.toContainText('before comparing runtime bytecode')
  })
  test(`O02/F07: empty DApp guidance and partial missing files in ${locale}`, async ({ page }) => {
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    const card = await dapp(page)
    await card.locator('[data-id="dappInspect"]').click()
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText(empty)
    await page.evaluate(() => {
      const fs = (window as any).remixFileSystem
      const dir = '.workspaces/default_workspace/tronide-dapp'
      fs.mkdirSync(dir)
      fs.writeFileSync(dir + '/README.md', 'Synthetic incomplete DApp')
    })
    await card.locator('[data-id="dappInspect"]').click()
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText(missing)
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).not.toContainText('Missing ')
  })
}

test('F08: terminal toggle supports Tab, Enter and Space, and reflects the global layout toggle', async ({ page }) => {
  await gotoHome(page)
  const input = page.locator('[data-id="terminalCliInput"]')
  await input.fill('1 + 2'); await input.press('Enter')
  await expect(page.locator('[data-id="terminalJournal"]')).toContainText('3')
  const toggle = page.getByRole('button', { name: 'Toggle terminal', exact: true })
  await page.locator('[data-id="terminalClearConsole"]').focus()
  await page.keyboard.press('Shift+Tab')
  await expect(toggle).toBeFocused()
  await toggle.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(input).not.toBeInViewport()
  await toggle.press('Space')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(input).toBeInViewport()
  await page.getByRole('button', { name: 'Toggle Bottom Panel', exact: true }).click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
})
