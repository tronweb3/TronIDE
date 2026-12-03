import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, useBuiltinCompiler, expandRunModule, readSavedFile } from './helpers'

async function compileStorage (page) {
  await gotoHome(page)
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 30_000 })
}

test('R2-01: Home preserves compilation, closing the last source still clears both pickers', async ({ page }) => {
  await compileStorage(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  const deployPicker = page.locator('#runTabView select[class^="contractNames"]')
  await expect(deployPicker).toContainText('Storage')
  await page.locator('.homeIcon').click()
  await page.getByRole('button', { name: '1_Storage.sol', exact: true }).click()
  await expect(deployPicker).toContainText('Storage')
  await expect(page.getByRole('button', { name: 'Deploy', exact: true })).toBeEnabled()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage')
  await page.getByRole('button', { name: 'Close 1_Storage.sol', exact: true }).click()
  await expect(page.locator('[data-id="compiledContracts"] option')).toHaveCount(0)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expect(deployPicker.locator('option')).toHaveCount(0)
})

test('R2-02: capacity is explained before save and the sixth snapshot survives reload instead of the oldest', async ({ page }) => {
  test.setTimeout(90_000)
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'vmSnapshotsCard')
  const card = page.locator('[data-id="vmSnapshotsCard"]')
  await expect(card).toContainText('Only the 5 newest snapshots survive reload.')
  for (let i = 1; i <= 6; i++) {
    await card.locator('[data-id="vmSnapshotLabel"]').fill(`r2-point-${i}`)
    await card.locator('[data-id="vmSnapshotCreate"]').click()
    await expect(card.locator('[data-id="vmSnapshotRow"]').filter({ hasText: `r2-point-${i}` })).toHaveCount(1)
  }
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'oldest saved copy was replaced' }).first()).toBeVisible()
  await expect(card.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'r2-point-1' })).toContainText('· vm')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'vmSnapshotsCard')
  await expect(card.locator('[data-id="vmSnapshotRow"]')).toHaveCount(5)
  await expect(card).not.toContainText('r2-point-1')
  await expect(card).toContainText('r2-point-6')
})

test('R2-03/04/06: named inline input cancels safely; Recorder save works by keyboard and replay follows the selected JSON', async ({ page }) => {
  await gotoHome(page)
  await page.locator('[data-id="fileExplorerNewFilecreateNewFile"]').click()
  const name = page.getByRole('textbox', { name: 'File name', exact: true })
  await expect(name).toBeFocused()
  await name.press('Escape')
  await expect(name).toHaveCount(0)
  await compileStorage(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  // An empty recording is intentionally not replayable. Produce an actual
  // deployment before testing keyboard save and the JSON selection control.
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1)
  await page.getByRole('button', { name: /^Transactions recorded/ }).click()
  const replay = page.getByRole('button', { name: 'Replay current JSON file', exact: true })
  const save = page.getByRole('button', { name: 'Save Transactions', exact: true })
  await expect(replay).toBeDisabled()
  await expect(save).toBeEnabled()
  await expect(page.locator('#runTabView')).toContainText('Save records to JSON, then select that file to replay.')
  await save.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Save transaction recording', exact: true })).toBeVisible()
  await page.locator('#modal-footer-ok').click()
  await expect(replay).toBeEnabled()
  expect(JSON.parse(await readSavedFile(page, 'contracts/scenario.json')).transactions).toHaveLength(1)
  await expect(page.getByRole('button', { name: 'scenario.json', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '1_Storage.sol', exact: true }).click()
  await expect(replay).toBeDisabled()
})

for (const [lang, workspaceTitle, feeError, emptyCommit, fileName] of [
  ['zh-CN', '创建工作区', '费用上限必须是非负整数。', '请先填写提交说明。', '文件名'],
  ['zh-TW', '建立工作區', '費用上限必須是非負整數。', '請先填寫提交說明。', '檔案名稱']
]) test(`R2-05/06: owned validation, workspace and inline labels in ${lang}`, async ({ page }) => {
  await gotoHome(page)
  await page.locator('#headerInterfaceLanguage').selectOption(lang)
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerCreateWorkspace"]').click()
  const dialog = page.locator('[data-id="workspacesModalDialogModalDialogContainer-react"]')
  await expect(dialog).toContainText(workspaceTitle)
  await dialog.locator('[data-id$="-modal-footer-cancel-react"]').click()
  await expect(dialog).toBeHidden()
  await page.locator('[data-id="fileExplorerNewFilecreateNewFile"]').click()
  const name = page.getByRole('textbox', { name: fileName, exact: true })
  await expect(name).toBeFocused()
  await name.press('Escape')
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#gasLimit').fill('-1')
  await expect(page.locator('#gasLimitError')).toHaveText(feeError)
  await page.locator('#gasLimit').fill('400000000')
  await expect(page.locator('#gasLimitError')).toBeEmpty()
  await page.locator('.homeIcon').click()
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if ((await advanced.getAttribute('aria-expanded')) === 'false') await advanced.click()
  await page.locator('[data-id="landingProjectBundleExport"]').click()
  const exportDialog = page.locator('[data-id="modalDialogContainer"]')
  await expect(exportDialog.locator('#modal-footer-ok')).toHaveText(lang === 'zh-CN' ? '导出' : '匯出')
  await exportDialog.locator('#modal-footer-cancel').click()
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  const init = page.locator('[data-id="gitInit"]')
  if (await init.isVisible()) await init.click()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitCommit"]')).toBeEnabled()
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitStatus"]')).toHaveText(emptyCommit)
})

test('R2-07: switching workspace retains DApp input with clear output-scope guidance', async ({ page }) => {
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'dappWorkbenchCard')
  const address = page.locator('#dappAddress')
  await address.fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await page.locator('#dappContractName').fill('ScopeProof')
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerCreateWorkspace"]').click()
  await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill('r2-scope')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText('r2-scope')
  // Creating a workspace returns to File explorers. Reopen the public DApp
  // panel before checking visible guidance, not textContent of its hidden tree.
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'dappWorkbenchCard')
  await expect(address).toHaveValue('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await expect(page.locator('#dappContractName')).toHaveValue('ScopeProof')
  const scope = page.locator('[data-id="dappWorkspaceScope"]')
  await expect(scope).toBeVisible()
  // The concise inline copy and initially hidden help are separate UI surfaces.
  await expect(scope).toHaveText('Files are generated in the current workspace.', { useInnerText: true })
  await scope.locator('[data-id="dappWorkspaceHelp"]').click()
  const help = scope.getByRole('tooltip')
  await expect(help).toBeVisible()
  await expect(help).toHaveText('Inputs are kept when switching workspaces. Files are generated in the current workspace.')
})

test('R2-08: header OAuth success and incomplete connection do not leave the open editor', async ({ page, context }) => {
  await context.route('**/capabilities', route => route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ authMode: 'bff-v1', githubTokenInBrowser: false, authProvider: 'oauth_app', repositoryInstallationRequired: false }) }))
  await context.route('**/session', route => route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, DELETE, OPTIONS' }, body: JSON.stringify({ login: 'r2-synthetic-user', repositoryInstallationRequired: false }) }))
  await context.route('**/installations', route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, OPTIONS' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    return route.fulfill({ contentType: 'application/json', headers, body: JSON.stringify({ provider: 'oauth_app', required: false, installed: true, installations: [] }) })
  })
  await context.route('**/oauth/start?**', async route => {
    const channel = new URL(route.request().url()).searchParams.get('channel')
    await route.fulfill({ contentType: 'text/html', body: `<script>opener.postMessage(${JSON.stringify({ source: 'tronide-github-oauth', channel, session: 'a'.repeat(43), login: 'r2-synthetic-user', userId: 1 })}, ${JSON.stringify(new URL(page.url()).origin)});</script>` })
  })
  await compileStorage(page)
  await page.locator('[data-id="headerGithubConnect"]').click()
  await expect(page.locator('[data-id="headerGithubConnect"]')).toContainText('r2-synthetic-user')
  await expect(page.locator('#input')).toBeVisible()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage')
  // This is a new action after normal completion, not a pending OAuth race.
  // Respect the existing 650ms completed-action click cooldown.
  await page.waitForTimeout(700)
  await context.unroute('**/oauth/start?**')
  await context.route('**/oauth/start?**', route => route.fulfill({ contentType: 'text/html', body: '<p>Test-only cancelled OAuth</p>' }))
  await page.locator('[data-id="headerGithubConnect"]').click()
  const popupPromise = page.waitForEvent('popup')
  await page.locator('[data-id="headerGithubReconnect"]').click()
  const popup = await popupPromise
  await popup.close()
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'GitHub connection was not completed. No authorization result was received. Please reconnect.' }).first()).toBeVisible()
  await expect(page.locator('[data-id="headerGithubConnect"]')).toContainText('r2-synthetic-user')
  await expect(page.locator('#input')).toBeVisible()
})

const ACCOUNT = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
const NILE = '0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc'
const SHASTA = '0000000000000000de1aa88295e1fcf982742f773e0419c5a9c134c994a9059e'
async function injected (page: any) {
  await page.addInitScript(({ account, genesis }) => {
    const w = window as any
    const state = w.__walletQa = { genesis, balance: 100000000, signCalls: 0, broadcasts: 0, energy: 100, error: false }
    const trx = new Proxy({
      getBlock: async () => ({ blockID: state.genesis, block_header: { raw_data: {} } }),
      getCurrentBlock: async () => ({ blockID: state.genesis, block_header: { raw_data: { number: 1, timestamp: 1 } } }),
      getBalance: async () => state.balance,
      getAccount: async () => ({ address: account, balance: state.balance, owner_permission: { threshold: 2 }, active_permission: [{ id: 2 }, { id: 3 }] }),
      getAccountResources: async () => {
        if (state.error) throw new Error('offline')
        return { EnergyLimit: state.energy, EnergyUsed: 10, freeNetLimit: 600, freeNetUsed: 100, NetLimit: 200 }
      },
      sign: async () => { state.signCalls++; throw new Error('Confirmation declined by user.') },
      sendRawTransaction: async () => { state.broadcasts++; throw new Error('Must not broadcast') },
      getNodeInfo: async () => ({})
    }, { get: (target, prop) => prop in target ? target[prop] : async () => undefined })
    w.tronWeb = new Proxy({
      ready: true, defaultAddress: { base58: account, hex: '410000000000000000000000000000000000000000' },
      fullNode: { host: 'https://nile.trongrid.io' }, solidityNode: { host: 'https://nile.trongrid.io' }, eventServer: { host: 'https://nile.trongrid.io' },
      setHeader: () => {}, trx,
      transactionBuilder: new Proxy({}, { get: () => async () => ({ result: true, raw_data: {} }) }),
      address: { toHex: (a: string) => a, fromHex: (a: string) => a }, isAddress: () => true,
      contract: () => ({ at: async () => ({}) })
    }, { get: (target, prop) => prop in target ? target[prop] : () => undefined })
    w.tronLink = { ready: true, tronWeb: w.tronWeb, request: async () => [account], on: () => {}, removeListener: () => {} }
  }, { account: ACCOUNT, genesis: NILE })
  await gotoHome(page)
}

test('R2-09/10: VM-only actions follow environment and narrow header retains workspace + Nile without overlap', async ({ page }, testInfo) => {
  await injected(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await expandRunModule(page, 'vmSnapshotsCard')
  await page.locator('[data-id="vmSnapshotLabel"]').fill('provider-proof')
  await page.locator('[data-id="vmSnapshotCreate"]').click()
  await expect(page.locator('[data-id="vmSnapshotRestore"]')).toBeEnabled()
  await page.locator('#selectExEnvOptions').selectOption({ label: 'Injected TronWeb' })
  for (const id of ['vmSnapshotCreate', 'vmSnapshotRestore', 'vmSnapshotImportButton']) await expect(page.locator(`[data-id="${id}"]`)).toBeDisabled()
  await expect(page.locator('[data-id="vmSnapshotDownload"]')).toBeEnabled()
  await expect(page.locator('[data-id="vmSnapshotEnvironmentHint"]')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  const workspace = page.locator('[data-id="headerWorkspaceDropdown"]')
  await expect(workspace).toBeVisible()
  await expect(page.locator('[data-id="headerCompactNetwork"]')).toHaveText('Nile')
  const controls = ['headerWorkspaceDropdown', 'headerInterfaceLanguage', 'headerToggleSidePanel', 'headerToggleBottomPanel', 'headerToggleAiPanel', 'headerGithubConnect', 'headerWalletConnect', 'headerNotificationsButton']
  const boxes = []
  for (const id of controls) {
    const box = await page.locator(`[data-id="${id}"], #${id}`).boundingBox()
    expect(box, id).not.toBeNull()
    expect(box!.x, id).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width, id).toBeLessThanOrEqual(390)
    boxes.push(box!)
  }
  boxes.sort((a, b) => a.x - b.x)
  for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width - 1)
  await workspace.click()
  await expect(page.locator('[data-id="headerCreateWorkspace"]')).toBeVisible()
  await workspace.click()
  await page.screenshot({ path: testInfo.outputPath('r2-mobile-context.png') })
  await page.setViewportSize({ width: 1280, height: 720 })
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'vmSnapshotsCard')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await expect(page.locator('[data-id="vmSnapshotCreate"]')).toBeEnabled()
  await expect(page.locator('[data-id="vmSnapshotRestore"]')).toBeEnabled()
})
