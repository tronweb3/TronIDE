import { test, expect, Page } from '@playwright/test'
import { ensureFilePanel, gotoHome, treeItem, useBuiltinCompiler, setEditorText, saveCurrentFile } from './helpers'

async function createWorkspace (page: Page, name: string) {
  await page.locator('[data-id="workspaceCreate"]').click()
  const nameInput = page.locator('input[data-id="modalDialogCustomPromptTextCreate"]')
  await nameInput.waitFor({ state: 'visible', timeout: 5_000 })
  await nameInput.fill(name)
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue(name, { timeout: 15_000 })
}

async function activateSolidityUnitTesting (page: Page) {
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  await page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]').click()
  await page.locator('#icon-panel div[plugin="solidityUnitTesting"]').waitFor({ state: 'visible', timeout: 10_000 })
  await page.locator('#icon-panel div[plugin="solidityUnitTesting"]').click()
  await expect(page.locator('[data-id="uiPathInput"]')).toHaveValue('tests', { timeout: 10_000 })
}

test.describe('Solidity Unit Testing workspace lifecycle', () => {
  test('generated sample passes and reports compiler preparation progress', async ({ page }) => {
    test.setTimeout(150_000)
    let requestedRunner = false
    page.on('request', request => {
      if (/solidity-test-runner\.[a-f0-9]+\.js/.test(request.url())) requestedRunner = true
    })
    await gotoHome(page)
    await ensureFilePanel(page)
    const contracts = page.locator(treeItem('contracts'))
    if (await contracts.getAttribute('aria-expanded') !== 'true') await contracts.click()
    await page.locator(treeItem('contracts/1_Storage.sol')).click()
    await page.locator('#icon-panel div[plugin="solidity"]').click()
    await useBuiltinCompiler(page)
    await activateSolidityUnitTesting(page)

    const createFolder = page.locator('[data-id="testTabGenerateTestFolder"]')
    if (await createFolder.isEnabled()) await createFolder.click()
    await page.locator('[data-id="testTabGenerateTestFile"]').click()
    const generatedTab = page.locator('remix-tab[id$="_test.sol"]').last()
    await expect(generatedTab).toBeVisible({ timeout: 15_000 })

    const generatedSource = await page.evaluate(() => {
      const editor = (document.getElementById('input') as any)?.editor
      return editor?.getValue ? editor.getValue() : editor?.session?.getValue()
    })
    expect(generatedSource).toContain('function checkNotEqual()')
    expect(generatedSource).toContain('Assert.notEqual(uint(1), uint(2)')
    expect(generatedSource).not.toContain('function checkFailure()')

    const run = page.locator('[data-id="testTabRunTestsTabRunAction"]')
    await expect(run).toBeEnabled({ timeout: 15_000 })
    expect(requestedRunner).toBe(false)
    await run.click()
    await expect.poll(() => requestedRunner).toBe(true)
    const progress = page.locator('[data-id="testTabRunProgress"]')
    await expect(progress).toContainText(/Preparing test runner|Compiling and preparing/, { timeout: 5_000 })
    await expect(progress).toContainText(/\(\d+s\)/, { timeout: 5_000 })
    await expect(progress).toContainText('Completed', { timeout: 120_000 })
    const output = page.locator('[data-id="testTabSolidityUnitTestsOutput"]')
    await expect(output).not.toContainText('FAIL')
    await expect(output).toContainText('Passing:')
    const result = await output.innerText()
    const selected = page.locator('.singleTest[id$="1_Storage_test.sol"]')
    await page.locator('#checkAllTests').uncheck()
    await page.locator('remix-tab[id$="/contracts/1_Storage.sol"]').click()
    await expect(output).toHaveText(result, { useInnerText: true })
    await expect(selected).not.toBeChecked()
    await expect(run).toBeDisabled()
    // Already-rendered results, progress and the restored Stop label localize
    // in place; filenames and assertion payloads stay untouched.
    await page.getByRole('combobox', { name: 'Interface language' }).selectOption('zh-CN')
    await expect(progress).toContainText('已完成')
    await expect(output).toContainText('通过：')
    await expect(page.locator('#runTestsTabStopActionLabel')).toHaveText('停止')
    await selected.check()
    await expect(run).toBeEnabled()
    await page.locator('select').filter({ has: page.locator('option[value="zh-CN"]') }).first().selectOption('en')
    await expect(progress).toContainText('Completed')
    await expect(output).toContainText('Passing:')
    // Original reported scenario: a failed result must also remain available
    // while navigating back to the contract to diagnose it.
    await generatedTab.click()
    const failingSource = generatedSource.replace('Assert.notEqual(uint(1), uint(2)', 'Assert.notEqual(uint(1), uint(1)')
    await setEditorText(page, failingSource)
    await saveCurrentFile(page, 'tests/1_Storage_test.sol', failingSource)
    await run.click()
    await expect(progress).toContainText('Completed', { timeout: 120_000 })
    await expect(output).toContainText('Failing: 1')
    const failure = await output.innerText()
    await page.locator('remix-tab[id$="/contracts/1_Storage.sol"]').click()
    await expect(output).toHaveText(failure, { useInnerText: true })
  })

  test('queues a workspace change during activation and refreshes changes after activation', { tag: '@gate' }, async ({ page }) => {
    const pageErrors: Error[] = []
    page.on('pageerror', error => pageErrors.push(error))

    await gotoHome(page)

    // A workspace selected before activation must be reflected when the plugin
    // first renders. Activation subscribes to filePanel before its view exists,
    // so a synchronous setWorkspace notification exercises the lifecycle race.
    await createWorkspace(page, 'unit-before-activation')
    await activateSolidityUnitTesting(page)

    // Once the view is ready, later workspace changes must still reset both the
    // visible path and the backing test directory instead of being dropped.
    await page.locator('[data-id="uiPathInput"]').fill('custom-tests')
    await page.locator('#icon-panel div[plugin="filePanel"]').click()
    await createWorkspace(page, 'unit-after-activation')
    await page.locator('#icon-panel div[plugin="solidityUnitTesting"]').click()
    await expect(page.locator('[data-id="uiPathInput"]')).toHaveValue('tests', { timeout: 10_000 })

    // Deactivate/reactivate the plugin and switch once more. The file event
    // handlers must be removed by identity; otherwise every activation stacks
    // another refresh callback against the new view.
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    const deactivate = page.locator('[data-id="pluginManagerComponentDeactivateButtonsolidityUnitTesting"]')
    await deactivate.waitFor({ state: 'visible', timeout: 10_000 })
    await deactivate.click()
    const activate = page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]')
    await activate.waitFor({ state: 'visible', timeout: 10_000 })
    await activate.click()
    await page.locator('#icon-panel div[plugin="solidityUnitTesting"]').waitFor({ state: 'visible', timeout: 10_000 })
    await page.locator('#icon-panel div[plugin="filePanel"]').click()
    await createWorkspace(page, 'unit-after-reactivation')
    await page.locator('#icon-panel div[plugin="solidityUnitTesting"]').click()
    await expect(page.locator('[data-id="uiPathInput"]')).toHaveValue('tests', { timeout: 10_000 })

    expect(pageErrors.map(error => error.message)).not.toContainEqual(
      expect.stringMatching(/Cannot set properties of undefined.*value/)
    )
  })
})
