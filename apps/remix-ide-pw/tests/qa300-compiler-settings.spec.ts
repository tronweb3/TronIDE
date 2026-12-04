// Public compiler settings regressions. All compiler code and Worker messages are real.
// External version catalogs are blocked to make the bundled compiler deterministic.
import { test, expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { gotoHome, ensureFilePanel, ensureSidePanel, treeItem, setEditorText, saveCurrentFile } from './helpers'
const target = 'contracts/1_Storage.sol'
const normal = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract QaCompilerSettings { function value() external pure returns(uint) { return 7; } }\n'
const warning = 'pragma solidity ^0.8.0;\ncontract QaCompilerSettings { function value() external pure returns(uint) { return 7; } }\n'
const broken = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract QaCompilerSettings { function broken( }\n'
const id = (value:string) => `[data-id="${value}"]`
async function prepare (page:any) {
  await page.addInitScript(() => {
    const w = window as any
    w.__qaCompilerInputs = []
    const original = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (...args:any[]) {
      try {
        const data = args[0]
        const input = typeof data?.input === 'string' ? JSON.parse(data.input) : data?.input
        if (data?.cmd === 'compile' && input?.sources) {
          const sources = Object.entries(input.sources).filter(([name, item]:any) => /QaCompilerSettings/.test(item.content || ''))
          if (sources.length) w.__qaCompilerInputs.push({ sources, settings: input.settings, at: Date.now() })
        }
      } catch (_) {}
      return original.apply(this, args as any)
    }
  })
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await ensureFilePanel(page)
  const file = page.locator(treeItem(target))
  if (!await file.isVisible()) await page.locator(treeItem('contracts')).click()
  await file.click()
  await ensureSidePanel(page, 'solidity', id('compilerContainerCompileBtn'))
  const selector = page.locator('#versionSelector')
  await expect(selector).toBeEnabled({ timeout: 30000 })
  if (await selector.inputValue() !== 'builtin') await selector.selectOption('builtin')
  await expect(page.locator(id('compilerContainerCompileBtn'))).toBeEnabled({ timeout: 45000 })
  await expect(page.locator(id('compilerContainerCompileBtn') + ' [aria-label="compiler is loading"]')).toHaveCount(0, { timeout: 45000 })
  if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
  if (await page.locator('#hideWarningsBox').isChecked()) await page.locator('label[for="hideWarningsBox"]').click()
}
async function compile (page:any, source:string) {
  await setEditorText(page, source)
  await saveCurrentFile(page, target, source)
  await page.locator(id('compilerContainerCompileBtn')).click()
  if (source === broken) await expect(page.locator(id('compiledErrors'))).toContainText('ParserError', { timeout: 45000 })
  else await expect(page.locator(id('compiledContracts'))).toContainText('QaCompilerSettings', { timeout: 45000 })
  await expect(page.locator(id('compilerContainerCompileBtn'))).toBeEnabled({ timeout: 45000 })
}
for (const repetition of [1, 2]) {
  test(`COMP-N01: Hide warnings updates existing diagnostics repetition ${repetition}`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(120000)
    const observed:any = { repetition, boundary: 'live public checkbox and real builtin compilation; only external compiler catalogs blocked', pageErrors: [] }
    page.on('pageerror', error => observed.pageErrors.push(String(error)))
    observed.beforeVersion = await (await page.request.get('/ver.txt')).text()
    try {
      await prepare(page)
      await compile(page, warning)
      const warnings = page.locator('#compileTabView .alert-warning')
      await expect(warnings.first()).toContainText('SPDX license identifier')
      observed.initialWarnings = await warnings.count()
      await page.locator('label[for="hideWarningsBox"]').click()
      await expect(page.locator('#hideWarningsBox')).toBeChecked()
      await page.waitForTimeout(350)
      observed.afterHide = await warnings.count()
      expect(observed.afterHide, 'Hide warnings filters existing diagnostics immediately').toBe(0)
      await page.locator('label[for="hideWarningsBox"]').click()
      await expect(warnings.first()).toContainText('SPDX license identifier')
      await page.locator('label[for="hideWarningsBox"]').click()
      await expect(warnings).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('hide-toggle.png') })
      await page.locator(id('compilerContainerCompileBtn')).click()
      await expect(warnings).toHaveCount(0, { timeout: 45000 })
      observed.recompileControlWarnings = await warnings.count()
      await compile(page, broken)
      observed.errorControl = await page.locator('#compileTabView .alert-danger').count()
      await expect(page.locator('#compileTabView .alert-danger').first()).toContainText('ParserError')
      expect(observed.afterHide, 'checked Hide warnings should hide existing warning rows without requiring another compile').toBe(0)
    } finally {
      observed.afterVersion = await (await page.request.get('/ver.txt')).text()
      observed.inputs = await page.evaluate(() => (window as any).__qaCompilerInputs)
      writeFileSync(info.outputPath('observed.json'), JSON.stringify(observed, null, 2))
    }
  })
  test(`COMP-N02: Disable auto compile cancels scheduled work repetition ${repetition}`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(120000)
    const observed:any = { repetition, boundary: 'live public controls + actual keyboard edits and real builtin compile; browser clock holds only the debounce race after normal control; Worker observer forwards unchanged', pageErrors: [] }
    page.on('pageerror', error => observed.pageErrors.push(String(error)))
    observed.beforeVersion = await (await page.request.get('/ver.txt')).text()
    try {
      await prepare(page)
      await compile(page, normal)
      await page.locator('label[for="autoCompile"]').click()
      await expect(page.locator('#autoCompile')).toBeChecked()
      const text = page.locator('#input textarea')
      await text.focus()
      await text.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
      await text.pressSequentially('// QA_AUTOCOMPILE_CONTROL')
      await expect.poll(() => page.evaluate(() => (window as any).__qaCompilerInputs.some((x:any) => JSON.stringify(x.sources).includes('QA_AUTOCOMPILE_CONTROL'))), { timeout: 10000 }).toBe(true)
      observed.normalControl = true
      await expect(page.locator(id('compilerContainerCompileBtn'))).toBeEnabled({ timeout: 45000 })
      // pauseAt must be ahead of the installed clock, not a second host-clock
      // sample that can already be in the past when the browser receives it.
      // Advance only after the normal control and before the debounce input.
      const clockStart = new Date('2026-10-15T00:00:00Z')
      await page.clock.install({ time: clockStart })
      await page.clock.pauseAt(new Date(clockStart.getTime() + 60000))
      await text.focus()
      await text.pressSequentially(' QA_AUTOCOMPILE_DISABLED')
      await page.locator('label[for="autoCompile"]').click()
      await expect(page.locator('#autoCompile')).not.toBeChecked()
      observed.offAt = await page.evaluate(() => Date.now())
      await page.clock.runFor(650)
      await page.waitForTimeout(700)
      observed.disabled = !(await page.locator('#autoCompile').isChecked())
      observed.afterDisableInputs = await page.evaluate(() => (window as any).__qaCompilerInputs.filter((x:any) => JSON.stringify(x.sources).includes('QA_AUTOCOMPILE_DISABLED')))
      await page.screenshot({ path: info.outputPath('disabled-autocompile.png') })
      expect(observed.afterDisableInputs.length, 'new scheduled compile must not start after Auto compile has been turned off').toBe(0)
    } finally {
      await page.clock.resume().catch(() => {})
      observed.afterVersion = await (await page.request.get('/ver.txt')).text()
      observed.inputs = await page.evaluate(() => (window as any).__qaCompilerInputs)
      writeFileSync(info.outputPath('observed.json'), JSON.stringify(observed, null, 2))
    }
  })
}
