// Manually selected public browser regressions. Current automatic publish CI
// does not execute this file; no credentials or real wallet are used.
import { test, expect, Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { gotoHome, ensureFilePanel, ensureSidePanel, treeItem, useBuiltinCompiler, setEditorText, getEditorText, saveCurrentFile } from './helpers'

async function versionLabel (page: Page) {
  const response = await page.request.get('/ver.txt')
  const value = (await response.text()).trim()
  return response.ok() && /^[a-f0-9]{8,40}$/.test(value) ? value : 'local-development (no version file)'
}

async function prepare (page: Page, info: any) {
  await gotoHome(page)
  const version = await versionLabel(page)
  writeFileSync(info.outputPath('identity.json'), JSON.stringify({ version, at: new Date().toISOString(), url: page.url(), scripts: await page.locator('script[src]').evaluateAll(es => es.map(e => (e as HTMLScriptElement).src)) }, null, 2))
  await ensureFilePanel(page)
  if (await page.locator(treeItem('contracts')).getAttribute('aria-expanded') !== 'true') await page.locator(treeItem('contracts')).click()
  await page.locator(treeItem('contracts/1_Storage.sol')).click()
  await ensureSidePanel(page, 'solidity', '#compileTabView')
  await useBuiltinCompiler(page)
  await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentSearchInput"]')
  await page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]').click()
  await ensureSidePanel(page, 'solidityUnitTesting', '[data-id="uiPathInput"]')
  await expect(page.locator('[data-id="uiPathInput"]')).toHaveValue('tests')
  await expect(page.locator('[data-id="testTabRunTestsTabRunAction"]')).toBeEnabled()
}

test('QA101-ANAL-01: Stop cancels pending preparation and preserves durable bytes', async ({ page }, info) => {
  test.setTimeout(150_000)
  await prepare(page, info)
  let requestedRunner = false
  page.on('request', request => { if (/solidity-test-runner.*\.js/.test(request.url())) requestedRunner = true })
  const source = (await getEditorText(page)) + '\n// pending-persistence-stop\n'
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.evaluate(() => {
    const w = window as any
    const backend = w.remixFileSystem.getRootFS()._async
    const native = backend.writeFile
    w.qaPendingWrite = { entered: false, acknowledged: false, released: false }
    backend.writeFile = function (...args) {
      if (!String(args[0]).endsWith('/contracts/1_Storage.sol')) return native.apply(this, args)
      backend.writeFile = native
      w.qaPendingWrite.entered = true
      const callback = args[args.length - 1]
      args[args.length - 1] = (...result) => {
        w.qaPendingWrite.acknowledged = true
        w.qaReleaseWrite = () => { if (!w.qaPendingWrite.released) { w.qaPendingWrite.released = true; callback(...result) } }
      }
      return native.apply(this, args)
    }
  })
  let observation: any
  try {
    await setEditorText(page, source)
    await page.locator('[data-id="testTabRunTestsTabRunAction"]').click()
    await expect.poll(() => page.evaluate(() => (window as any).qaPendingWrite.acknowledged)).toBe(true)
    expect(requestedRunner, 'hold exact persistence acknowledgment before test chunk').toBe(false)
    await page.locator('#runTestsTabStopAction').click()
    let settledPromptly = true
    try { await expect(page.locator('#runTestsTabStopActionLabel')).toHaveText('Stop', { timeout: 2500 }) } catch (_) { settledPromptly = false }
    observation = { settledPromptly, requestedRunner, progress: await page.locator('[data-id="testTabRunProgress"]').innerText(), stopLabel: await page.locator('#runTestsTabStopActionLabel').innerText(), runDisabled: await page.locator('[data-id="testTabRunTestsTabRunAction"]').isDisabled(), storage: await page.evaluate(() => (window as any).tronideWorkspaceStorage.getStatus()), fault: 'Delay only the native IndexedDB write acknowledgement; bytes were really persisted, while actual checked save still awaits its durability checkpoint. No product method was replaced.' }
    await page.screenshot({ path: info.outputPath('stop-before-runner.png') })
  } finally {
    await page.evaluate(() => (window as any).qaReleaseWrite?.())
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  }
  await expect(page.locator('#runTestsTabStopActionLabel')).toHaveText('Stop')
  await expect(page.locator('[data-id="testTabRunTestsTabRunAction"]')).toBeEnabled()
  expect(requestedRunner).toBe(false)
  expect(await page.evaluate(() => String((window as any).remixFileSystem.readFileSync('/.workspaces/default_workspace/contracts/1_Storage.sol', 'utf8')))).toBe(source)
  observation.afterRelease = { runEnabled: await page.locator('[data-id="testTabRunTestsTabRunAction"]').isEnabled(), progress: await page.locator('[data-id="testTabRunProgress"]').innerText(), sourcePreserved: true }
  writeFileSync(info.outputPath('stop-observation.json'), JSON.stringify(observation, null, 2))
  expect(observation.settledPromptly, 'Stop must settle test preparation without waiting on an unrelated persistence acknowledgment').toBe(true)
})

test('QA101-ANAL-01: a directory change cancels pending old-scope results', async ({ page }, info) => {
  test.setTimeout(150_000)
  await prepare(page, info)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let requested = 0
  await page.route(/solidity-test-runner.*\.js/, async route => { requested++; await held; await route.continue() })
  try {
    await page.locator('[data-id="testTabRunTestsTabRunAction"]').click()
    await expect.poll(() => requested).toBe(1)
    const path = page.locator('[data-id="uiPathInput"]')
    await path.fill('contracts')
    await path.press('Enter')
    await expect(page.locator('.singleTest')).toHaveCount(0)
    await expect(page.locator('[data-id="testTabSolidityUnitTestsOutput"]')).toBeHidden()
    await expect(page.locator('#runTestsTabStopAction')).toBeDisabled()
    const beforeRelease = { path: await path.inputValue(), progress: await page.locator('[data-id="testTabRunProgress"]').allInnerTexts(), runDisabled: await page.locator('[data-id="testTabRunTestsTabRunAction"]').isDisabled(), stopDisabled: await page.locator('#runTestsTabStopAction').isDisabled() }
    await page.screenshot({ path: info.outputPath('scope-before-release.png') })
    const loaded = page.waitForResponse(/solidity-test-runner.*\.js/)
    release()
    await loaded
    await page.waitForTimeout(500)
    const afterRelease = { path: await path.inputValue(), output: await page.locator('[data-id="testTabSolidityUnitTestsOutput"]').innerText(), outputVisible: await page.locator('[data-id="testTabSolidityUnitTestsOutput"]').isVisible(), progress: await page.locator('[data-id="testTabRunProgress"]').allInnerTexts() }
    writeFileSync(info.outputPath('scope-observation.json'), JSON.stringify({ requested, beforeRelease, afterRelease, fault: 'First real runner chunk response held until the public test-directory input changes; then released unchanged. Tests use real compiler and VM.' }, null, 2))
    await page.screenshot({ path: info.outputPath('scope-after-release.png') })
    expect(afterRelease.outputVisible, 'Old directory completion must not repopulate the new empty scope').toBe(false)
    expect(afterRelease.output).not.toContain('4_Ballot_test.sol')
    // A fresh public Run after the cancelled chunk completes still works.
    await path.fill('tests')
    await path.press('Enter')
    await expect(page.locator('[data-id="testTabRunTestsTabRunAction"]')).toBeEnabled()
    await page.locator('[data-id="testTabRunTestsTabRunAction"]').click()
    await expect(page.locator('[data-id="testTabRunProgress"]')).toContainText('Completed', { timeout: 120000 })
    await expect(page.locator('[data-id="testTabSolidityUnitTestsOutput"]')).toContainText('Passing: 2')
  } finally { release() }
})

async function activateSolidityUnitTesting (page: Page) {
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  await page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]').click()
  await page.locator('#icon-panel div[plugin="solidityUnitTesting"]').waitFor({ state: 'visible', timeout: 10_000 })
  await page.locator('#icon-panel div[plugin="solidityUnitTesting"]').click()
  await expect(page.locator('[data-id="uiPathInput"]')).toHaveValue('tests', { timeout: 10_000 })
}

test.describe('Solidity Unit Testing workspace lifecycle', () => {
  test('QA101-ANAL-02: generated sample and failed-assertion source actions work by keyboard', async ({ page }, info) => {
    test.setTimeout(180_000)
    let requestedRunner = false
    page.on('request', request => {
      if (/solidity-test-runner.*\.js/.test(request.url())) requestedRunner = true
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
    // Public UI assertions above are the unchanged existing default sample test.
    // This addendum tests the actual diagnostic-to-source action with no fake
    // diagnostic or private plugin entry point.
    const card = output.locator('[id^="UTContext"]').first()
    const clear = output.locator('[data-id="testTabSolidityUnitTestsOutputLog"]').first()
    const markers = () => page.locator('#input').evaluate((element: any) => Object.values(element.editor.session.getMarkers()).filter((marker: any) => String(marker.clazz).includes('highlightLine')).length)
    const keyboard = []
    for (let attempt = 0; attempt < 2; attempt++) {
      await card.click()
      await expect.poll(markers).toBeGreaterThan(0)
      await clear.click()
      await expect.poll(markers).toBe(0)
      await run.focus()
      let reached = false
      let completedCycle = false
      const order = []
      for (let i = 0; i < 100; i++) {
        await page.keyboard.press('Tab')
        const node = await page.evaluate(() => { const e = document.activeElement as HTMLElement; return { tag: e?.tagName, id: e?.id, dataId: e?.getAttribute('data-id'), diagnostic: !!e?.closest('[id^="UTContext"]') } })
        order.push(node)
        if (node.diagnostic) { reached = true; await page.keyboard.press(attempt === 0 ? 'Enter' : ' '); break }
        if (node.dataId === 'tabProxyCompileCurrent' || node.id === 'runTestsTabRunAction') { completedCycle = true; break }
      }
      keyboard.push({ attempt: attempt + 1, reached, exitedResultScope: completedCycle, highlightedByKeyboard: await markers(), order })
    }
    writeFileSync(info.outputPath('sample-and-keyboard.json'), JSON.stringify({ defaultGeneratedSample: 'PASS', deliberateFailedAssertion: 'Failing: 1', resultPreservedAcrossEditorNavigation: true, keyboard, version: await versionLabel(page), card: await card.evaluate(e => e.outerHTML) }, null, 2))
    await page.screenshot({ path: info.outputPath('failed-assertion-keyboard.png') })
    expect(keyboard.every(x => x.reached && x.highlightedByKeyboard > 0), 'failure-source action works by Tab and Enter as well as pointer').toBe(true)
  })
})

test('QA101-ANAL-03: assertion navigation keeps the canonical editor session and Undo', async ({ page }, info) => {
  test.setTimeout(150_000)
  await prepare(page, info)
  await ensureFilePanel(page)
  const directory = page.locator(treeItem('tests'))
  if (await directory.getAttribute('aria-expanded') !== 'true') await directory.click()
  await page.locator(treeItem('tests/4_Ballot_test.sol')).click()
  const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; import "remix_tests.sol"; contract CanonicalTest { function check() public { Assert.equal(uint(1),uint(2),"intentional failure"); } }'
  await setEditorText(page, source)
  await saveCurrentFile(page, 'tests/4_Ballot_test.sol', source)
  await ensureSidePanel(page, 'solidityUnitTesting', '[data-id="uiPathInput"]')
  await page.locator('[data-id="testTabRunTestsTabRunAction"]').click()
  await expect(page.locator('[data-id="testTabRunProgress"]')).toContainText('Completed', { timeout: 120000 })
  await expect(page.locator('[data-id="testTabSolidityUnitTestsOutput"]')).toContainText('Failing: 1')
  const sentinel = '// QA_CANONICAL_UNDO_SENTINEL'
  await page.locator('#input').evaluate((element: any) => { element.editor.navigateFileEnd(); element.editor.focus() })
  await page.keyboard.type('\n' + sentinel)
  const edited = source + '\n' + sentinel
  expect(await getEditorText(page)).toBe(edited)
  await saveCurrentFile(page, 'tests/4_Ballot_test.sol', edited)
  const before = await page.evaluate(() => {
    const w = window as any
    const editor = (document.getElementById('input') as any).editor
    w.qaCanonicalSession = editor.session
    return { undo: editor.session.getUndoManager().hasUndo(), tabs: Array.from(document.querySelectorAll('remix-tab')).map(e => e.id), active: document.querySelector('remix-tab[active]')?.id }
  })
  expect(before.undo).toBe(true)
  await page.locator('[id^="UTContext"]').first().click()
  await expect.poll(() => page.locator('#input').evaluate((element: any) => Object.values(element.editor.session.getMarkers()).filter((marker: any) => String(marker.clazz).includes('highlightLine')).length)).toBeGreaterThan(0)
  const after = await page.evaluate(() => {
    const editor = (document.getElementById('input') as any).editor
    return { sameSession: editor.session === (window as any).qaCanonicalSession, undo: editor.session.getUndoManager().hasUndo(), tabs: Array.from(document.querySelectorAll('remix-tab')).map(e => e.id), active: document.querySelector('remix-tab[active]')?.id, content: editor.getValue() }
  })
  expect(after.content).toBe(edited)
  await page.locator('#input').evaluate((element: any) => element.editor.focus())
  await page.locator('#input textarea').press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  const undone = await getEditorText(page)
  writeFileSync(info.outputPath('canonical-session.json'), JSON.stringify({ before, after, undoRemovedSentinel: !undone.includes(sentinel), savedBytesMatchBeforeNavigation: true, version: await versionLabel(page), layer: 'Real failed VM assertion and pointer source navigation. Synthetic comment is typed with keyboard and saved through public shortcut; session identities/undo are observed, not replaced.' }, null, 2))
  await page.screenshot({ path: info.outputPath('canonical-session.png') })
  expect(after.sameSession, 'diagnostic must reuse the existing physical file session').toBe(true)
  expect(undone).not.toContain(sentinel)
})
