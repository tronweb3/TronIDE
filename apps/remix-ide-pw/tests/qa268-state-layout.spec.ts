import { test, expect } from '@playwright/test'
import { deploy } from './fixtures/modular-r5-handoff'
import { getEditorText } from './helpers'

const files = {
  'A.sol': 'pragma solidity ^0.8.0;\ncontract Twin { address public owner=address(0x1234); uint public alpha=17; function set() external { alpha=61; } }',
  'B.sol': 'pragma solidity ^0.8.0;\ncontract Twin { bool public flag=true; uint8 public beta=29; string public label="B-layout"; function set() external { beta=71; } }',
  'Entry.sol': 'pragma solidity ^0.8.0; import {Twin as A} from "./A.sol"; import {Twin as B} from "./B.sol";'
}
for (const file of ['A.sol', 'B.sol'] as const) {
  test(`QA268 debugger State uses the actual ${file}:Twin layout and values @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    await deploy(page, files, 'Entry.sol', 'Twin - ' + file)
    const instance = page.locator('.instance').first()
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'set', exact: true }).click()
    const debug = page.locator('[data-shared="txLoggerDebugButton"]')
    await expect(debug).toHaveCount(2, { timeout: 20000 })
    await debug.last().click()
    await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 45000 })
    await page.getByText('Solidity State', { exact: true }).click()
    const state = page.locator('[data-id="soliditystate"]')
    await page.locator('#slider').press('End')
    await expect.poll(() => getEditorText(page)).toBe(files[file])
    if (file === 'A.sol') {
      await expect(state).toContainText(/alpha:\s*61\b/)
      await expect(state).toContainText(/owner:\s*0x0*1234\b/i)
      await expect(state).not.toContainText(/flag:|beta:|label:/)
    } else {
      await expect(state).toContainText(/beta:\s*71\b/)
      await expect(state).toContainText(/flag:\s*true\b/)
      await expect(state).toContainText('B-layout')
      await expect(state).not.toContainText(/owner:|alpha:/)
    }
    const finalState = await state.innerText()
    await page.locator('#slider').press('Home')
    await expect(state).toContainText(file === 'A.sol' ? /alpha:\s*17\b/ : /beta:\s*29\b/)
    await page.locator('#slider').press('End')
    await expect.poll(() => state.innerText()).toBe(finalState)
    await info.attach('actual-debugger-state', { body: JSON.stringify({ file, finalState }), contentType: 'application/json' })
  })
}
const typedFiles = {
  'A.sol': 'pragma solidity ^0.8.0;\ncontract Twin { struct Pair {uint alpha;} enum Mode {A0,A1} Pair public pair; Mode public mode; function set() external { Pair memory scratch=Pair(61); pair=scratch; mode=Mode.A1; } }',
  'B.sol': 'pragma solidity ^0.8.0;\ncontract Twin { struct Pair {bool flag; uint8 beta;} enum Mode {B0,B1,B2} Pair public pair; Mode public mode; function set() external { Pair memory scratch=Pair(true,71); pair=scratch; mode=Mode.B1; } }',
  'Entry.sol': files['Entry.sol']
}
for (const file of ['A.sol', 'B.sol'] as const) {
  test(`QA268 actual ${file}:Twin preserves own struct and enum in State and Locals @gate`, async ({ page }, info) => {
    test.setTimeout(240000)
    await deploy(page, typedFiles, 'Entry.sol', 'Twin - ' + file)
    const instance = page.locator('.instance').first()
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'set', exact: true }).click()
    const debug = page.locator('[data-shared="txLoggerDebugButton"]')
    await expect(debug).toHaveCount(2, { timeout: 20000 }); await debug.last().click()
    await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:', { timeout: 45000 })
    await page.getByText('Solidity State', { exact: true }).click()
    await page.getByText('Solidity Locals', { exact: true }).click()
    const state = page.locator('[data-id="soliditystate"]'); const locals = page.locator('[data-id="solidityLocals"]')
    const slider = page.locator('#slider'); const forward = page.locator('[data-id="buttonNavigatorIntoForward"]')
    const expected = file === 'A.sol' ? /alpha:\s*61\b/ : /beta:\s*71\b/
    const samples = []
    for (let i = 0; i < 180; i++) {
      await page.waitForTimeout(700) // decoder debounce, never wait only for a chosen correct value
      const scratch = locals.locator('[data-id="treeViewDivtreeViewItemscratch"]')
      if (await scratch.locator('.fa-caret-right').isVisible()) await scratch.click()
      samples.push({ step: await slider.inputValue(), locals: await locals.innerText() })
      if (expected.test(samples[samples.length - 1].locals) || !await forward.isEnabled()) break
      await forward.click()
    }
    await info.attach('actual-typed-locals', { body: JSON.stringify({ file, samples }), contentType: 'application/json' })
    expect(samples.some(sample => expected.test(sample.locals)), 'real memory local retains the matched source struct').toBe(true)
    expect(samples.some(sample => /<decoding failed/.test(sample.locals))).toBe(false)
    await slider.press('End')
    const pair = state.locator('[data-id="treeViewDivtreeViewItempair"]')
    await expect(pair).toBeVisible()
    if (await pair.locator('.fa-caret-right').isVisible()) await pair.click()
    await expect(state).toContainText(expected)
    await expect(state).toContainText(file === 'A.sol' ? /mode:\s*A1\b/ : /mode:\s*B1\b/)
    await expect(state).not.toContainText(file === 'A.sol' ? /flag:|beta:/ : /alpha:/)
    if (file === 'B.sol') await expect(state).toContainText(/flag:\s*true\b/)
    const finalState = await state.innerText()
    await slider.press('Home'); await expect(state).toContainText(file === 'A.sol' ? /mode:\s*A0\b/ : /mode:\s*B0\b/)
    await slider.press('End'); await expect.poll(() => state.innerText()).toBe(finalState)
    await info.attach('actual-typed-state', { body: JSON.stringify({ file, finalState }), contentType: 'application/json' })
  })
}
