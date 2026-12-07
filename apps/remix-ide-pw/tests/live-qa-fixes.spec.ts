import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, expandRunModule } from './helpers'

test('QA-B05/O08: editor names follow file and locale; same-tab reload restores tabs without editing files', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  const storage = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await storage.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await storage.click()
  await expect(page.getByRole('textbox', { name: 'Code editor: contracts/1_Storage.sol', exact: true })).toBeVisible()
  await page.locator('[data-id="treeViewLitreeViewItemcontracts/2_Owner.sol"]').click()
  await page.getByRole('button', { name: '1_Storage.sol', exact: true }).click()
  const before = await page.locator('#input').evaluate((el: any) => el.editor.getValue())
  await page.locator('#headerInterfaceLanguage').selectOption('zh-CN')
  await expect(page.getByRole('textbox', { name: '代码编辑器：contracts/1_Storage.sol', exact: true })).toBeVisible()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByRole('button', { name: '1_Storage.sol', exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: '2_Owner.sol', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '代码编辑器：contracts/1_Storage.sol', exact: true })).toBeVisible()
  expect(await page.locator('#input').evaluate((el: any) => el.editor.getValue())).toBe(before)
  await page.locator('#headerInterfaceLanguage').selectOption('zh-TW')
  await expect(page.getByRole('textbox', { name: '程式碼編輯器：contracts/1_Storage.sol', exact: true })).toBeVisible()
})

test('QA-O09: sample tests explain their limited coverage next to Generate', async ({ page }) => {
  await gotoHome(page)
  if (!await page.locator('#icon-panel div[plugin="solidityUnitTesting"]').count()) {
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    await page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]').click()
  }
  await ensureSidePanel(page, 'solidityUnitTesting', '#testView')
  await expect(page.locator('[data-id="testTabGenerateTestFile"]')).toHaveText('Generate sample')
  await expect(page.locator('[data-id="testTabSampleScope"]')).toContainText('not your contract behavior')
  await page.locator('#headerInterfaceLanguage').selectOption('zh-CN')
  await expect(page.locator('[data-id="testTabGenerateTestFile"]')).toHaveText('生成示例')
  await expect(page.locator('[data-id="testTabSampleScope"]')).toContainText('不验证你的合约逻辑')
})

test('QA-O10: successful project check explicitly excludes on-chain verification', async ({ page }) => {
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, 'dappWorkbenchCard')
  await page.locator('#dappAddress').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await page.locator('#dappNetwork').selectOption('nile')
  await page.locator('#dappContractName').fill('ScopeFixture')
  await page.locator('#dappAbi').fill(JSON.stringify([{ type: 'function', name: 'get', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }]))
  page.on('dialog', dialog => dialog.accept())
  await page.locator('[data-id="dappGenerate"]').click()
  await expect(page.locator('[data-id="dappProjectFiles"] li')).toHaveCount(6)
  await page.locator('[data-id="dappInspect"]').click()
  await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('On-chain contract not checked.')
  await page.locator('#headerInterfaceLanguage').selectOption('zh-CN')
  await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('尚未核验链上合约')
})
