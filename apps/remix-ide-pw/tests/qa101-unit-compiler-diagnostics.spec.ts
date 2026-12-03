// Public producer-to-editor regression, explicitly selected by release QA.
// No compiler result is mocked; legacy formatting also has a source unit control.
import { test, expect, Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { gotoHome, ensureFilePanel, ensureSidePanel, treeItem, setEditorText, getEditorText, saveCurrentFile, readSavedFile } from './helpers'

const rootFile = 'tests/1_Storage_test.sol'
const importedFile = 'contracts/1_Storage.sol'
const invalid = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract QaDiagnosticBroken {\n  function malformed( }\n}\n'
const importPrefix = "\nimport 'remix_tests.sol';\n"
const id = (name: string) => `[data-id="${name}"]`

async function openFile (page: Page, path: string) {
  await ensureFilePanel(page)
  const item = page.locator(treeItem(path))
  if (!await item.isVisible()) await page.locator(treeItem(path.split('/')[0])).click()
  await item.click()
  await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', 'default_workspace/' + path)
}

async function save (page: Page, path: string, source: string) {
  await setEditorText(page, source)
  await saveCurrentFile(page, path, source)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  expect(await readSavedFile(page, path)).toBe(source)
}

test('QA101-ANAL-04: Unit compiler diagnostics locate original automatic, explicit and imported source without resetting edits', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(180_000)
  const observations: any[] = []
  await page.addInitScript(() => {
    const w = window as any
    w.__qaDiagnosticInputs = []
    const native = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (...args: any[]) {
      try {
        const data = args[0]
        const input = typeof data?.input === 'string' ? JSON.parse(data.input) : data?.input
        if (data?.cmd === 'compile' && input?.sources) {
          for (const [path, source] of Object.entries(input.sources) as any) {
            if (/QaDiagnostic/.test(source?.content || '')) w.__qaDiagnosticInputs.push({ path, content: source.content })
          }
        }
      } catch (_) {}
      return native.apply(this, args as any)
    }
  })
  // Catalog isolation is explicit. The bundled compiler, runner and diagnostics are real.
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await openFile(page, importedFile)
  await ensureSidePanel(page, 'solidity', id('compilerContainerCompileBtn'))
  const compiler = page.locator('#versionSelector')
  await expect(compiler).toBeEnabled({ timeout: 30000 })
  if (await compiler.inputValue() !== 'builtin') await compiler.selectOption('builtin')
  await page.waitForTimeout(500)
  await expect(page.locator(id('compilerContainerCompileBtn') + ' [aria-label="compiler is loading"]')).toHaveCount(0, { timeout: 45000 })
  await expect(page.locator(id('compilerContainerCompileBtn'))).toBeEnabled({ timeout: 45000 })
  if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
  await ensureSidePanel(page, 'pluginManager', id('pluginManagerComponentSearchInput'))
  await page.locator(id('pluginManagerComponentActivateButtonsolidityUnitTesting')).click()
  await ensureSidePanel(page, 'solidityUnitTesting', id('uiPathInput'))
  if (await page.locator(id('testTabGenerateTestFolder')).isEnabled()) await page.locator(id('testTabGenerateTestFolder')).click()
  await page.locator(id('testTabGenerateTestFile')).click()
  await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', 'default_workspace/' + rootFile)
  await page.locator('#checkAllTests').uncheck()
  await page.locator('.singleTest[id$="1_Storage_test.sol"]').check()
  const run = page.locator(id('testTabRunTestsTabRunAction'))
  const progress = page.locator(id('testTabRunProgress'))
  const output = page.locator(id('testTabSolidityUnitTestsOutput'))
  const compileError = async () => {
    await ensureSidePanel(page, 'solidityUnitTesting', id('uiPathInput'))
    await run.click()
    await expect(progress).toContainText('Stopped with errors', { timeout: 90000 })
    await expect(output.locator('.sol.error pre').first()).toContainText('ParserError')
    return output.locator('.sol.error pre').first()
  }
  const locate = async (path: string, row: number) => {
    const error = output.locator('.sol.error pre').first()
    await expect(error.locator('..')).toHaveAttribute('data-id', path)
    await expect(error).toContainText(`${path}:${row + 1}:23:`)
    await error.click()
    await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', 'default_workspace/' + path)
    await expect.poll(() => page.locator('#input').evaluate((el: any) => el.editor.getCursorPosition())).toEqual({ row, column: 22 })
    expect(await page.locator(`remix-tab[id="default_workspace/${path}"]`).count()).toBe(1)
    return error.innerText()
  }
  try {
    await save(page, rootFile, invalid)
    const automaticError = await compileError()
    const node = await automaticError.elementHandle()
    const automaticText = await automaticError.innerText()
    await page.locator('#input').evaluate((el: any) => { (window as any).__qaDiagnosticSession = el.editor.session })
    const textarea = page.locator('#input textarea')
    await textarea.focus()
    await textarea.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
    await expect.poll(() => page.locator('#input').evaluate((el: any) => el.editor.getCursorPosition().row)).toBe(5)
    // Ace splits sequential typing at whitespace; keep this one Undo group.
    const sentinel = '//QA_DIAGNOSTIC_EDIT'
    await textarea.pressSequentially(sentinel)
    expect(await getEditorText(page)).toBe(invalid + sentinel)
    const beforeClickSaved = await readSavedFile(page, rootFile)
    for (const locale of ['en', 'zh-CN', 'zh-TW', 'en']) {
      await page.locator(id('headerInterfaceLanguage')).selectOption(locale)
      await locate(rootFile, 3)
      expect(await automaticError.evaluate((current, original) => current === original, node)).toBe(true)
      await expect(automaticError).toHaveText(automaticText, { useInnerText: true })
      expect(await getEditorText(page)).toBe(invalid + sentinel)
      const session = await page.locator('#input').evaluate((el: any) => ({ same: el.editor.session === (window as any).__qaDiagnosticSession, undo: el.editor.session.getUndoManager().hasUndo() }))
      expect(session).toEqual({ same: true, undo: true })
      observations.push({ stage: 'automatic', locale, row: 3, column: 22, session, sourcePreserved: true, diagnostic: automaticText })
    }
    await textarea.focus()
    await textarea.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z')
    await expect.poll(() => getEditorText(page)).toBe(invalid)
    await saveCurrentFile(page, rootFile, invalid)
    observations.push({ stage: 'same-file-undo', beforeClickSaved, originalRestored: true })

    const explicit = 'import "remix_tests.sol";\n' + invalid
    await save(page, rootFile, explicit)
    await compileError()
    await page.locator(`remix-tab[id="default_workspace/${importedFile}"]`).click()
    observations.push({ stage: 'explicit', diagnostic: await locate(rootFile, 4), source: await getEditorText(page) })
    expect(await getEditorText(page)).toBe(explicit)

    await openFile(page, importedFile)
    await save(page, importedFile, invalid)
    await page.locator(`remix-tab[id="default_workspace/${rootFile}"]`).click()
    const importing = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\nimport "../contracts/1_Storage.sol";\ncontract QaDiagnosticImports {}\n'
    await save(page, rootFile, importing)
    await compileError()
    observations.push({ stage: 'imported-file', diagnostic: await locate(importedFile, 3), source: await getEditorText(page) })
    expect(await getEditorText(page)).toBe(invalid)

    // An actual VM assertion failure is an adjacent control, not a mocked diagnostic.
    await page.locator(`remix-tab[id="default_workspace/${rootFile}"]`).click()
    const assertion = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\nimport "remix_tests.sol";\ncontract QaDiagnosticCheck {\n  function checkFailure() public {\n    Assert.equal(uint(1), uint(2), unicode"QA_LITERAL_源代码");\n  }\n}\n'
    await save(page, rootFile, assertion)
    await run.click()
    await expect(progress).toContainText('Completed', { timeout: 90000 })
    await expect(output).toContainText('Failing: 1')
    const card = output.locator('[id^="UTContext"]').first()
    await expect(card).toContainText('QA_LITERAL_源代码')
    await page.locator(`remix-tab[id="default_workspace/${importedFile}"]`).click()
    await card.focus()
    await card.press('Enter')
    await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', 'default_workspace/' + rootFile)
    const markers = await page.locator('#input').evaluate((el: any) => Object.values(el.editor.session.getMarkers()).filter((x: any) => String(x.clazz).includes('highlightLine')).map((x: any) => ({ start: x.range.start, end: x.range.end })))
    expect(markers.some(x => x.start.row === 5)).toBe(true)
    expect(await getEditorText(page)).toBe(assertion)
    observations.push({ stage: 'VM-assertion-control', markers, sourcePreserved: true })
    const inputs = await page.evaluate(() => (window as any).__qaDiagnosticInputs)
    expect(inputs.some(x => x.path === rootFile && x.content === importPrefix + invalid)).toBe(true)
    expect(inputs.some(x => x.path === rootFile && x.content === explicit)).toBe(true)
    expect(inputs.some(x => x.path === rootFile && x.content === importPrefix + importing)).toBe(true)
    expect(inputs.some(x => x.path === importedFile && x.content === invalid)).toBe(true)
  } finally {
    writeFileSync(info.outputPath('compiler-diagnostic-source-consumer.json'), JSON.stringify({ observations, compilerInputs: await page.evaluate(() => (window as any).__qaDiagnosticInputs), boundary: 'Actual public Unit compile and editor navigation; Worker observer forwards unchanged. External catalog isolated, real builtin compiler. Legacy format is source-unit-only.' }, null, 2))
  }
})
