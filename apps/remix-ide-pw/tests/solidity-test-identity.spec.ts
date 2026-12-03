import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { test, expect } from '@playwright/test'
import { gotoHome, createFile, setEditorText, getEditorText, saveCurrentFile, ensureSidePanel, useBuiltinCompiler, ensureFilePanel } from './helpers'

const cases = [
  { name: 'distinct test names', contract: 'RootTest' },
  { name: 'same test names in aliased imports', contract: 'Same' },
  { name: 'same library names including the built-in Assert', contract: null }
]

for (const scenario of cases) {
  test(`Solidity Unit Testing preserves source identity: ${scenario.name}`, async ({ page }, testInfo) => {
    test.setTimeout(240_000)
    // Optional byte-identical cache of the deployed bundled compiler. Only its
    // download is substituted; compilation, deployment and both UI consumers
    // remain real. Normal CI uses the served same-origin compiler directly.
    const compilerAsset = process.env.TRONIDE_PW_COMPILER_ASSET
    if (compilerAsset) {
      const body = fs.readFileSync(compilerAsset)
      await testInfo.attach('compiler-asset', { body: JSON.stringify({ path: compilerAsset, sha256: createHash('sha256').update(body).digest('hex') }), contentType: 'application/json' })
      await page.route('**/assets/js/soljson.js', route => route.fulfill({ body, contentType: 'application/javascript' }))
    }
    await page.route(/https:\/\/(binaries\.soliditylang\.org|solc-bin\.ethereum\.org|tron-us\.github\.io|tronprotocol\.github\.io)\//, route => route.abort())
    await gotoHome(page)
    const sources: Record<string, string> = scenario.contract ? {
      'z_other_test.sol': 'pragma solidity ^0.8.0; import "remix_tests.sol"; contract Same {function check() public {Assert.ok(true,"DEPENDENCY PASSES");}}',
      'a_test.sol': `pragma solidity ^0.8.0; import "remix_tests.sol"; import {Same as ImportedTest} from "./z_other_test.sol"; contract ${scenario.contract} {function check() public {Assert.ok(false,"ROOT MUST FAIL");}}`
    } : {
      'left.sol': 'pragma solidity ^0.8.0; library Assert {function value() external pure returns(uint) {return 1;}}',
      'right.sol': 'pragma solidity ^0.8.0; library Assert {function value() external pure returns(uint) {return 2;}}',
      'a_test.sol': 'pragma solidity ^0.8.0; import "remix_tests.sol"; import {Assert as Left} from "./left.sol"; import {Assert as Right} from "./right.sol"; contract LibraryTest {function check() public {Assert.equal(Left.value(),uint(1),"left library"); Assert.equal(Right.value(),uint(2),"right library");}}'
    }
    for (const [index, [name, source]] of Object.entries(sources).entries()) {
      await createFile(page, index === 0 ? `tests/${name}` : name)
      await setEditorText(page, source)
      await saveCurrentFile(page, `tests/${name}`, source)
      await ensureFilePanel(page)
      await page.locator(`remix-tab[id$="/tests/${name}"]`).click()
    }
    await ensureSidePanel(page, 'solidity', '#versionSelector')
    await useBuiltinCompiler(page)
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    await page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]').click()
    await ensureSidePanel(page, 'solidityUnitTesting', '[data-id="uiPathInput"]')
    await expect(page.locator('.singleTest[id$="a_test.sol"]')).toBeVisible()
    await page.locator('#checkAllTests').uncheck()
    await page.locator('.singleTest[id$="a_test.sol"]').check()
    await page.locator('[data-id="testTabRunTestsTabRunAction"]').click()
    await expect(page.locator('[data-id="testTabRunProgress"]')).toContainText('Completed', { timeout: 150_000 })
    const output = await page.locator('[data-id="testTabSolidityUnitTestsOutput"]').innerText()
    fs.writeFileSync(testInfo.outputPath('observed.json'), JSON.stringify({ scenario: scenario.name, url: page.url(), sources, output }, null, 2))
    await page.screenshot({ path: testInfo.outputPath('observed.png') })
    await testInfo.attach('observed-output', { body: output, contentType: 'text/plain' })
    await testInfo.attach('test-sources', { body: JSON.stringify(sources), contentType: 'application/json' })
    if (scenario.contract) {
      expect(output).toContain('Failing: 1')
      expect(output).toContain('ROOT MUST FAIL')
      expect(output).toContain('Passing: 1')
      const results = page.locator('[data-id="testTabSolidityUnitTestsOutput"]')
      const headers = results.locator('[data-id="testTabSolidityUnitTestsOutputheader"]')
      const rootHeader = headers.filter({ hasText: `${scenario.contract} (tests/a_test.sol)` })
      const dependencyHeader = headers.filter({ hasText: 'Same (tests/z_other_test.sol)' })
      await expect(rootHeader).toHaveCount(1)
      await expect(rootHeader).toContainText('FAIL')
      await expect(rootHeader).not.toContainText('PASS')
      await expect(dependencyHeader).toHaveCount(1)
      await expect(dependencyHeader).toContainText('PASS')
      await expect(dependencyHeader).not.toContainText('FAIL')
      // A misleading suite title must not conceal incorrect failure navigation.
      await page.locator('remix-tab[id$="/tests/z_other_test.sol"]').click()
      await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', 'default_workspace/tests/z_other_test.sol')
      await results.getByRole('button').filter({ hasText: 'ROOT MUST FAIL' }).click()
      await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', 'default_workspace/tests/a_test.sol')
      await expect.poll(() => getEditorText(page)).toContain('ROOT MUST FAIL')

      if (scenario.contract === 'Same') {
        // Reverse the failure: a same-name dependency must not mark the passing
        // root FAIL merely because both contexts have the same display name.
        const dependency = sources['z_other_test.sol'].replace('Assert.ok(true', 'Assert.ok(false').replace('DEPENDENCY PASSES', 'DEPENDENCY MUST FAIL')
        const root = sources['a_test.sol'].replace('Assert.ok(false', 'Assert.ok(true')
        await page.locator('remix-tab[id$="/tests/z_other_test.sol"]').click()
        await setEditorText(page, dependency)
        await saveCurrentFile(page, 'tests/z_other_test.sol', dependency)
        await page.locator('remix-tab[id$="/tests/a_test.sol"]').click()
        await setEditorText(page, root)
        await saveCurrentFile(page, 'tests/a_test.sol', root)
        await ensureSidePanel(page, 'solidityUnitTesting', '[data-id="uiPathInput"]')
        await page.locator('[data-id="testTabRunTestsTabRunAction"]').click()
        await expect(results).toContainText('DEPENDENCY MUST FAIL', { timeout: 150_000 })
        await expect(page.locator('[data-id="testTabRunProgress"]')).toContainText('Completed')
        await expect(rootHeader).toContainText('PASS')
        await expect(rootHeader).not.toContainText('FAIL')
        await expect(dependencyHeader).toContainText('FAIL')
        await expect(dependencyHeader).not.toContainText('PASS')
        fs.writeFileSync(testInfo.outputPath('inverse-observed.json'), JSON.stringify({ output: await results.innerText() }, null, 2))
        await page.screenshot({ path: testInfo.outputPath('inverse-observed.png') })
      }
    } else {
      expect(output).toContain('Passing: 1')
      expect(output).not.toContain('Failing:')
    }
  })
}
