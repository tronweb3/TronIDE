import { test, expect, Page } from '@playwright/test'
import { writeFileSync } from 'fs'
import { dismissWelcomeModal } from './helpers'

async function prepareStoreDebug (page: Page, environment = 'vm-tron') {
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await page.locator('#icon-panel div[plugin="solidity"]').click()
  await expect(page.locator('#versionSelector')).toHaveValue('builtin')
  await expect(page.locator('[data-id="compilerContainerCompileBtn"]')).toBeEnabled({ timeout: 120_000 })
  await expect(page.locator('[data-id="compilerContainerCompileBtn"] [aria-label="compiler is loading"]')).toHaveCount(0, { timeout: 120_000 })
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 30_000 })
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await page.locator('#selectExEnvOptions').selectOption(environment)
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('Storage')
  await page.locator('button[data-id="Deploy - transact (not payable)"]', { hasText: 'Deploy' }).click()
  const instance = page.locator('.instance').first()
  await expect(instance).toBeVisible({ timeout: 30_000 })
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.locator('input[title="uint256 num"]').fill('42')
  await instance.locator('button[title="store - transact (not payable)"]', { hasText: 'store' }).click()
  const debugButtons = page.locator('[data-shared="txLoggerDebugButton"]')
  await expect(debugButtons).toHaveCount(2, { timeout: 30_000 })
  await instance.locator('button[title="retrieve - call"]', { hasText: 'retrieve' }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText(/uint256:\s*42\b/)
  await debugButtons.nth(1).click()
  await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 60_000 })
  await page.getByText('Solidity Locals', { exact: true }).click()
  await page.getByText('Solidity State', { exact: true }).click()

}

test('TC-DBG-013: store(42) locals stay accurate across instruction stepping and storage reaches 42', async ({ page }, testInfo) => {
  test.setTimeout(240_000)
  await prepareStoreDebug(page)

  const locals = page.locator('[data-id="solidityLocals"]')
  const state = page.locator('[data-id="soliditystate"]')
  const slider = page.locator('#slider')
  const forward = page.locator('[data-id="buttonNavigatorIntoForward"]')
  const samples: Array<{ step: string, locals: string, state: string }> = []
  for (let i = 0; i < 180; i++) {
    // The decoder has a 500ms debounce. Unlike polling for an expected value,
    // sampling every settled instruction preserves wrong intermediate values.
    await page.waitForTimeout(700)
    const sample = { step: await slider.inputValue(), locals: await locals.innerText(), state: await state.innerText() }
    samples.push(sample)
    if (i === 1) await page.screenshot({ path: testInfo.outputPath('entry-next-step.png') })
    if (!await forward.isEnabled()) break
    await forward.click()
  }
  await page.screenshot({ path: testInfo.outputPath('end-of-trace.png') })
  writeFileSync(testInfo.outputPath('settled-instruction-values.json'), JSON.stringify(samples, null, 2))
  await testInfo.attach('settled-instruction-values', { body: JSON.stringify(samples, null, 2), contentType: 'application/json' })
  const invalidLocals = samples.filter(sample => /num:\s*(\d+)/.test(sample.locals) && !/num:\s*42\b/.test(sample.locals))
  expect.soft(invalidLocals, 'a visible, unchanged num must never decode as an ABI offset or a return address').toEqual([])
  expect(samples.some(sample => /num:\s*42\b/.test(sample.locals)), 'the argument must be decoded, not hidden for the entire trace').toBe(true)
  await expect(state).toContainText(/number:\s*42\b/)
  await expect(locals).not.toContainText(/num:/)
})

test('TC-DBG-014: node-constrained VM clears locals and refreshes state on reverse jumps and restart', async ({ page }, testInfo) => {
  test.setTimeout(180_000)
  await prepareStoreDebug(page, 'vm-tron-node')
  const locals = page.locator('[data-id="solidityLocals"]')
  const state = page.locator('[data-id="soliditystate"]')
  const functions = page.locator('#FunctionPanel')
  const slider = page.locator('#slider')
  await expect(locals).toContainText(/num:\s*42\b/)
  await page.locator('[data-id="buttonNavigatorIntoForward"]').click()
  await page.waitForTimeout(700)
  await expect(locals).toContainText(/num:\s*42\b/)
  await expect(state).toContainText(/number:\s*0\b/)

  await slider.press('End')
  await expect(state).toContainText(/number:\s*42\b/)
  await expect(locals).not.toContainText(/num:/)
  await expect(functions).not.toContainText('store(num)')
  await slider.press('Home')
  await expect(state).toContainText(/number:\s*0\b/)
  await expect(locals).not.toContainText(/num:/)
  // Rapid navigation must not let a late decode restore the old zero state.
  await slider.press('End')
  await slider.press('Home')
  await slider.press('End')
  await expect(state).toContainText(/number:\s*42\b/)
  await page.waitForTimeout(700)
  await expect(state).toContainText(/number:\s*42\b/)
  await page.screenshot({ path: testInfo.outputPath('node-constraints-after-jumps.png') })

  await page.getByRole('button', { name: 'Stop debugging', exact: true }).click()
  await page.locator('[data-shared="txLoggerDebugButton"]').nth(1).click()
  await expect(locals).toContainText(/num:\s*42\b/)
  await expect(state).toContainText(/number:\s*0\b/)
})
