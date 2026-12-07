import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, ensureFilePanel, useBuiltinCompiler } from './helpers'

for (const optimized of [false, true]) for (const contract of ['P256Verifier', 'PragueHistory']) test(`QA259 template ${contract} optimized=${optimized} blocks an unsupported VM deployment`, { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
  await gotoHome(page)
  await page.locator('[data-id=workspaceCreate]').click()
  await page.locator('input[data-id=modalDialogCustomPromptTextCreate]').fill('qa259-protocol')
  await page.locator('select[data-id=modalDialogCustomSelectTemplate]').selectOption('prague-osaka-compatibility')
  await page.locator('[data-id=workspacesModalDialog-modal-footer-ok-react]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa259-protocol')
  if (contract === 'PragueHistory') {
    await ensureFilePanel(page)
    const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/PragueHistory.sol"]')
    if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
    await file.click()
  }
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await page.locator('#optimize').setChecked(optimized, { force: true })
  await expect(page.locator('#optimize')).toBeChecked({ checked: optimized })
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
  await expect(page.locator('[data-id=compiledContracts]')).toContainText(contract, { timeout: 45000 })
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#runTabView select[class^=contractNames]').selectOption(contract)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('[data-id=protocolCapabilitiesMessage]')).toContainText(contract === 'P256Verifier' ? 'P-256 precompile (0x100) requires OSAKA' : 'Prague history contract requires PRAGUE')
  await expect(page.locator('.instance')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__tronideLastDeployment))).toBe(false)
})
