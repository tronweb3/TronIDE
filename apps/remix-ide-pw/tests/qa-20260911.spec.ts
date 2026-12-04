import { test, expect, Page } from '@playwright/test'

const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract ReviewTarget { uint256 public value; function set(uint256 v) public { value=v; } function fail() public pure { require(false, "QA revert"); } }'

async function boot(page: Page) {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.route('**/*', route => ['GET', 'HEAD', 'OPTIONS'].includes(route.request().method()) ? route.continue() : route.abort())
  page.on('dialog', d => d.type() === 'beforeunload' ? d.accept() : d.dismiss())
  await page.goto('/#version=builtin')
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 60_000 })
  const no = page.getByRole('button', { name: 'No thanks', exact: true })
  if (await no.isVisible()) await no.click()
}
async function explorer(page: Page) {
  if (!await page.locator('[data-id="workspaceCreate"]').isVisible()) await page.locator('#verticalIconsKindfilePanel').click()
}
async function newWorkspace(page: Page, name: string) {
  await explorer(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(name.trim())
}
async function contract(page: Page) {
  await newWorkspace(page, 'qa-fix')
  await page.locator('[data-id="fileExplorerNewFilecreateNewFile"]').click()
  await page.locator('[contenteditable="true"]').filter({ visible: true }).first().fill('ReviewTarget.sol')
  await page.keyboard.press('Enter')
  await page.locator('#input').waitFor()
  await page.evaluate(value => (document.getElementById('input') as any).editor.session.setValue(value), source)
  await page.keyboard.press('Control+s')
  await expect.poll(() => page.evaluate(() => (window as any).remixFileSystem.readFileSync('.workspaces/qa-fix/ReviewTarget.sol', 'utf8'))).toBe(source)
  await page.locator('#verticalIconsKindsolidity').click()
  await expect(page.locator('[data-id="compilerContainerCompileBtn"]')).toBeEnabled({ timeout: 90_000 })
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('ReviewTarget', { timeout: 60_000 })
  await page.locator('#verticalIconsKindudapp').click()
  await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await page.locator('.instance').first().waitFor()
}

test.use({ viewport: { width: 1440, height: 900 } })
test.setTimeout(180_000)

test('TT-001/002: blank create/rename preserves data; modal contains and restores keyboard focus', async ({ page }, info) => {
  await boot(page)
  await explorer(page)
  const create = page.locator('[data-id="workspaceCreate"]')
  await create.click()
  const dialog = page.locator('[data-id="workspacesModalDialogModalDialogContainer-react"]')
  await expect(page.locator('#workspaceCreateName')).toBeFocused()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    expect(await dialog.evaluate(e => e.contains(document.activeElement))).toBe(true)
  }
  await page.keyboard.press('Shift+Tab')
  expect(await dialog.evaluate(e => e.contains(document.activeElement))).toBe(true)
  for (const name of ['   ', '\u200B']) {
    await page.locator('#workspaceCreateName').fill(name)
    await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
    await expect(dialog).toBeVisible()
    await expect(page.locator('#workspaceCreateName-error')).toContainText('cannot be blank')
    expect(await page.evaluate(() => (window as any).remixFileSystem.readdirSync('.workspaces'))).not.toContain(name)
  }
  await page.screenshot({ path: info.outputPath('blank-rejected.png') })
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(create).toBeFocused()
  await newWorkspace(page, '  qa-normal  ')
  await page.locator('[data-id="workspaceRename"]').click()
  await page.locator('#workspaceRenameName').fill('   ')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspaceRenameName-error')).toContainText('cannot be blank')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-cancel-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa-normal')
  await page.reload()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa-normal', { timeout: 60_000 })
})

test('TT-003: keyboard history export, Escape, and deletion cancellation', async ({ page }, info) => {
  await boot(page)
  await page.locator('.textarea-wrapper textarea').fill('QA keyboard history')
  await page.locator('[data-id="aiSendButton"]').click()
  const trigger = page.getByRole('button', { name: 'Chat history actions', exact: true })
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).not.toBeVisible()
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page.getByRole('menu')).toBeVisible()
  const downloadItem = page.getByRole('menuitem', { name: 'Download chat history' })
  await page.keyboard.press('Tab')
  // New chat is now the first item. Preserve real keyboard navigation to
  // Download instead of assuming it is still first or focusing it directly.
  await expect(page.getByRole('menuitem', { name: 'New chat', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(downloadItem).toBeFocused()
  const download = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  const result = await download
  const filename = info.outputPath('chat.txt')
  await result.saveAs(filename)
  expect(require('fs').readFileSync(filename, 'utf8')).toContain('QA keyboard history')
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Delete chat history' }).click()
  await page.locator('.modal-dialog-contract-analysis-record-clear').getByText('cancel', { exact: true }).click()
  await expect(page.locator('body')).toContainText('QA keyboard history')
})

test('TT-004/006: compact dock exclusivity and unchanged wide PC panels/header', async ({ page }, info) => {
  await boot(page)
  await page.locator('.textarea-wrapper textarea').waitFor()
  await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]').click()
  const metrics: any[] = []
  for (const width of [1440, 1920, 1024, 800, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(350)
    const m = await page.evaluate(() => ({ width: innerWidth, editor: document.querySelector('.ace_scroller')!.getBoundingClientRect().width, side: document.querySelector('#side-panel')!.getBoundingClientRect().width, ai: document.querySelector('#ai-panel')!.getBoundingClientRect().width }))
    metrics.push(m)
    expect(m.editor).toBeGreaterThan(width === 1024 ? 250 : 300)
    if (width === 800) {
      expect(m.side === 0 || m.ai === 0).toBe(true)
      await page.locator('[data-id="headerToggleSidePanel"]').click()
      await expect(page.locator('#ai-panel')).not.toBeVisible()
      expect((await page.locator('.ace_scroller').boundingBox())!.width).toBeGreaterThan(300)
      await page.screenshot({ path: info.outputPath('compact-800.png') })
    }
  }
  if (!await page.locator('#ai-panel').isVisible()) await page.locator('[data-id="headerToggleAiPanel"]').click()
  await expect(page.locator('#side-panel')).toBeVisible()
  for (const id of ['headerGithubConnect', 'headerWalletConnect']) {
    const span = page.locator(`[data-id="${id}"] > span`).first()
    expect(await span.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true)
  }
  const workspace = await page.locator('[data-id="headerWorkspaceButton"]').count()
  const buttons = await page.locator('[data-id="headerGithubConnect"],[data-id="headerWalletConnect"]').evaluateAll(es => es.map(e => e.getBoundingClientRect().toJSON()))
  expect(buttons[0].right).toBeLessThanOrEqual(buttons[1].left)
  await info.attach('desktop-metrics', { body: JSON.stringify({ metrics, workspace, buttons }), contentType: 'application/json' })
  await page.screenshot({ path: info.outputPath('desktop-1440.png') })
})

test('TT-007/009: no-wallet install recovery and plugin empty search clear', async ({ page }, info) => {
  await boot(page)
  await page.locator('[data-id="headerWalletConnect"]').click()
  const install = page.getByRole('link', { name: 'Install TronLink', exact: true })
  await expect(install).toHaveAttribute('href', 'https://www.tronlink.org/')
  await expect(install).toHaveAttribute('target', '_blank')
  await page.getByRole('button', { name: 'Check again', exact: true }).click()
  await expect(install).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await page.locator('#verticalIconsKindpluginManager').click()
  await page.locator('[data-id="pluginManagerComponentSearchInput"]').fill('no-such-plugin-qa')
  await expect(page.locator('[data-id="pluginSearchEmpty"]')).toContainText('No matching plugins.')
  await page.screenshot({ path: info.outputPath('plugin-empty.png') })
  await page.locator('[data-id="pluginSearchClear"]').click()
  await expect(page.locator('[data-id="pluginManagerComponentSearchInput"]')).toHaveValue('')
  await expect(page.locator('[data-id="pluginManagerComponentSearchInput"]')).toBeFocused()
  await expect(page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUml"]')).toBeVisible()
})

for (const theme of ['Dark', 'Light']) {
test(`TT-005/008/010: VM input correction/readback, translated deployment actions and contrast (${theme})`, async ({ page }, info) => {
  await page.addInitScript(themeName => {
    const key = 'config-v0.8:.remix.config'
    const config = JSON.parse(localStorage.getItem(key) || '{}')
    config['settings/theme'] = themeName
    localStorage.setItem(key, JSON.stringify(config))
  }, theme)
  await boot(page)
  await contract(page)
  const instance = page.locator('.instance').first()
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  const field = instance.locator('input[title="uint256 v"]')
  await field.fill('-1')
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(instance.locator('[data-id="abiParameterError"]').filter({ hasText: 'non-negative' })).toBeVisible()
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await field.fill('42')
  await expect(field).not.toHaveAttribute('aria-invalid', 'true')
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.locator('[data-id="terminalJournal"]')).toContainText('Succeeded')
  await instance.getByRole('button', { name: 'value', exact: true }).click()
  await expect(instance).toContainText('uint256: 42')
  await instance.locator('button[data-id="expandMethodParameters"][title="set"]').click()
  await instance.locator('[data-id="multiParamManagerInputv"]').fill('-1')
  await instance.locator('button[data-id="set - transact (not payable)"]').filter({ visible: true }).click()
  await expect(instance.locator('[data-id="abiParameterError"]').filter({ hasText: 'non-negative' })).toBeVisible()
  const next = page.locator('[data-id="aiDeploymentNextSteps"]')
  for (const [locale, label] of [['zh-CN', '解释交易回执'], ['zh-TW', '解釋交易收據'], ['en', 'Explain receipt']]) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(page.locator('[data-id="aiDeployNextExplain"]')).toContainText(label)
    if (locale !== 'en') await expect(next).not.toContainText('Resolve and explain')
  }
  const ratio = await page.locator('[data-id="aiDeployNextExplain"] span').evaluate(e => {
    const rgb = (c: string) => c.match(/[\d.]+/g)!.slice(0, 3).map(Number)
    const lum = (c: number[]) => c.map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4).reduce((v, x, i) => v + x * [.2126, .7152, .0722][i], 0)
    const fg = getComputedStyle(e).color, bg = getComputedStyle(e.closest('.ai-deploy-next')!).backgroundColor
    const a = lum(rgb(fg)), b = lum(rgb(bg))
    return { ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05), fg, bg }
  })
  expect(ratio.ratio).toBeGreaterThanOrEqual(4.5)
  await info.attach('contrast', { body: JSON.stringify(ratio), contentType: 'application/json' })
  await page.screenshot({ path: info.outputPath('vm-readback-and-actions.png') })
})

}
