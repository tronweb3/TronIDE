// Public regression consumers for the seven analysis/UI roots found on 2026-10-15.
// External QA config uses fresh contexts, one worker, zero retries and expected main identity.
import { test, expect, Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { dismissWelcomeModal, setEditorText, saveCurrentFile, ensureSidePanel, ensureFilePanel, treeItem, createFile } from './helpers'
async function identity (page, info, name) { const data = { at: new Date().toISOString(), version: (await (await page.request.get('/ver.txt')).text()).trim(), scripts: await page.locator('script[src]').evaluateAll(es => es.map(e => (e as HTMLScriptElement).src)) }; writeFileSync(info.outputPath(name + '.json'), JSON.stringify(data, null, 2)); if (process.env.TRONIDE_QA_EXPECT_MAIN)expect(data.scripts.some(x => x.includes(process.env.TRONIDE_QA_EXPECT_MAIN!))).toBe(true) }
async function file (page, path) { await ensureFilePanel(page); const f = page.locator(treeItem(path)); if (!await f.isVisible()) await page.locator(treeItem(path.split('/')[0])).click(); await f.click(); await expect(page.locator('#input')).toBeVisible() }
async function run (page, source) { const input = page.locator('#terminalCliInput'); await input.click(); await expect(input).toBeFocused(); await input.fill(source); await input.press('Enter') }
async function workspace (page, name) { await ensureFilePanel(page); await page.locator('[data-id="workspaceCreate"]').click(); await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill(name); await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click(); await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(name) }
async function activate (page, id, ready) { if (await page.locator('#icon-panel div[plugin="' + id + '"]').count() === 0) { await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentSearchInput"]'); await page.locator('[data-id="pluginManagerComponentActivateButton' + id + '"]').click() } await ensureSidePanel(page, id, ready) }
async function prepareStoreDebug (page: Page) {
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
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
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

test.describe('Analysis UI round QA', { tag: '@gate' }, () => {
  test.beforeEach(async ({ page }, info) => { await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page); if (!await page.evaluate(() => localStorage.getItem('usageIntroductionModalOpened'))) { const w = page.locator('.usage-introduction-modal .btns-wrapper button'); await w.waitFor({ state: 'visible', timeout: 45000 }); await w.click() } await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible(); if (await page.locator('[data-id="remixIdeAiPanel"]').isVisible()) await page.locator('[data-id="headerToggleAiPanel"]').click(); await page.waitForTimeout(300); await identity(page, info, 'before') }); test.afterEach(async ({ page }, info) => identity(page, info, 'after'))
  test('object hash search matches displayed serialization and preserves normal string filter', async ({ page }) => { const a = 'a'.repeat(64); const b = 'b'.repeat(64); await run(page, 'console.log("' + a + '")'); await expect(page.locator('#journal')).toContainText(a); await run(page, 'console.log({transactionHash:"' + b + '",value:7})'); await expect(page.locator('#journal')).toContainText(b); await page.locator('#searchInput').fill(a); await expect(page.locator('#journal')).not.toContainText(b); await expect(page.locator('#journal')).toContainText(a); await page.locator('#searchInput').fill(b); await expect(page.locator('#journal')).not.toContainText(a); await page.waitForTimeout(500); await expect(page.locator('#journal')).toContainText(b); await page.locator('#searchInput').fill('missing'); await expect(page.locator('[data-id="terminalNoMatches"]')).toBeVisible() })
  test('null arguments preserve later values and order', async ({ page }) => { await run(page, 'console.log("CONTROL",987654)'); await expect(page.locator('#journal')).toContainText('987654'); await run(page, 'console.log(null,"FIRST",123456);console.log("MID",null,234567,"END");console.log("TAIL",345678,null)'); await expect(page.locator('#journal')).toContainText('123456'); await expect(page.locator('#journal')).toContainText('234567'); await expect(page.locator('#journal')).toContainText('345678'); const out = await page.locator('#journal').innerText(); expect(out.match(/FIRST/g)).toHaveLength(1); expect(out).toContain('MIDnull234567END'); expect(out).toContain('nullFIRST123456') })
  test('delayed console event stays in origin workspace', async ({ page }) => { await run(page, 'console.log("NORMAL_A");new Promise(resolve=>setTimeout(()=>{console.log("LATE_A");resolve()},5000))'); await expect(page.locator('#journal')).toContainText('NORMAL_A'); await workspace(page, 'console-b'); await expect(page.locator('#journal')).not.toContainText('NORMAL_A'); await page.waitForTimeout(5500); await expect(page.locator('#journal')).not.toContainText('LATE_A'); await run(page, 'console.log("NORMAL_B")'); await expect(page.locator('#journal')).toContainText('NORMAL_B'); await page.locator('[data-id="workspacesSelect"]').selectOption('default_workspace'); await expect(page.locator('#journal')).toContainText('LATE_A'); await expect(page.locator('#journal')).not.toContainText('NORMAL_B') })
  test('delayed expression result and error remain in origin workspace', async ({ page }) => { await run(page, 'new Promise(resolve=>setTimeout(()=>resolve("LATE_RESULT_A"),5000))'); await run(page, 'new Promise((resolve,reject)=>setTimeout(()=>reject(new Error("LATE_ERROR_A")),5500))'); await workspace(page, 'promise-b'); await page.waitForTimeout(6000); await expect(page.locator('#journal')).not.toContainText('LATE_RESULT_A'); await expect(page.locator('#journal')).not.toContainText('LATE_ERROR_A'); await page.locator('[data-id="workspacesSelect"]').selectOption('default_workspace'); await expect(page.locator('#journal')).toContainText('LATE_RESULT_A'); await expect(page.locator('#journal')).toContainText('LATE_ERROR_A') })
  test('runner imports real saved TypeScript and preserves console shadowing', async ({ page }) => { await file(page, 'contracts/1_Storage.sol'); await createFile(page, 'terminal-module.ts'); const source = 'export const answer: number = 17; setTimeout(() => console.log("MODULE_LATE"), 100)'; await setEditorText(page, source); await saveCurrentFile(page, 'contracts/terminal-module.ts', source); await run(page, 'import {answer} from "../contracts/terminal-module.ts"; console.log("IMPORTED_"+answer)'); await expect(page.locator('#journal')).toContainText('IMPORTED_17'); await expect(page.locator('#journal')).toContainText('MODULE_LATE'); await run(page, 'const console = {log:value=>window.qaShadow=value};console.log("OWN")'); await run(page, 'window.qaShadow'); await expect(page.locator('#journal')).toContainText('OWN'); await run(page, 'Promise.resolve("NORMAL_EXPRESSION")'); await expect(page.locator('#journal')).toContainText('NORMAL_EXPRESSION') })
  test('wrap setting follows prior sessions in both directions and reload', async ({ page }) => { const source = '// ' + 'W'.repeat(260); await file(page, 'contracts/1_Storage.sol'); await setEditorText(page, source); await saveCurrentFile(page, 'contracts/1_Storage.sol', source); await file(page, 'contracts/2_Owner.sol'); await setEditorText(page, source); await saveCurrentFile(page, 'contracts/2_Owner.sol', source); await page.locator('#verticalIconsKindsettings').click(); await page.locator('label[for="editorWrap"]').click(); await expect(page.locator('#editorWrap')).toBeChecked(); const wrap = () => page.locator('#input').evaluate((e:any) => e.editor.session.getUseWrapMode()); await file(page, 'contracts/1_Storage.sol'); expect(await wrap()).toBe(true); await page.reload({ waitUntil: 'domcontentloaded' }); await expect(page.locator('#input')).toBeVisible({ timeout: 60000 }); expect(await wrap()).toBe(true); await page.locator('#verticalIconsKindsettings').click(); await page.locator('label[for="editorWrap"]').click(); await expect(page.locator('#editorWrap')).not.toBeChecked(); await file(page, 'contracts/2_Owner.sol'); expect(await wrap()).toBe(false) })
  test('zero suite is no-tests and mixed real suite remains PASS', async ({ page }) => { await file(page, 'contracts/1_Storage.sol'); await ensureSidePanel(page, 'solidity', '#compileTabView'); await expect(page.locator('#versionSelector')).toHaveValue('builtin'); await expect(page.locator('[data-id="compilerContainerCompileBtn"]')).toBeEnabled({ timeout: 90000 }); await activate(page, 'solidityUnitTesting', '[data-id="uiPathInput"]'); const runButton = page.locator('[data-id="testTabRunTestsTabRunAction"]'); const progress = page.locator('[data-id="testTabRunProgress"]'); const output = page.locator('[data-id="testTabSolidityUnitTestsOutput"]'); await runButton.click(); await expect(progress).toContainText('Completed', { timeout: 120000 }); await expect(output).toContainText('Passing: 2'); await file(page, 'tests/4_Ballot_test.sol'); const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; import "remix_tests.sol"; contract EmptyTest {} contract RealTest {function check() public {Assert.equal(uint(1),uint(1),"ok");}}'; await setEditorText(page, source); await saveCurrentFile(page, 'tests/4_Ballot_test.sol', source); await ensureSidePanel(page, 'solidityUnitTesting', '[data-id="uiPathInput"]'); await runButton.click(); await expect(progress).toContainText('Completed', { timeout: 120000 }); const headers = output.locator('[data-id="testTabSolidityUnitTestsOutputheader"]'); await expect(headers.filter({ hasText: 'EmptyTest' })).toContainText('No tests found'); await expect(headers.filter({ hasText: 'EmptyTest' })).not.toContainText('PASS'); await expect(headers.filter({ hasText: 'RealTest' })).toContainText('PASS'); await page.getByRole('combobox', { name: 'Interface language' }).selectOption('zh-CN'); await expect(headers.filter({ hasText: 'EmptyTest' })).toContainText('未找到测试') })
  test('remix.execute public file command keeps delayed console output in origin workspace', async ({ page }) => {
    await file(page, 'contracts/1_Storage.sol')
    await createFile(page, 'scope-run.js')
    const source = 'console.log("FILE_NORMAL_A");setTimeout(()=>console.log("FILE_LATE_A"),5000)'
    await setEditorText(page, source)
    await saveCurrentFile(page, 'contracts/scope-run.js', source)
    await run(page, 'remix.execute("contracts/scope-run.js")')
    await expect(page.locator('#journal')).toContainText('FILE_NORMAL_A')
    await workspace(page, 'file-run-b')
    await expect(page.locator('#journal')).not.toContainText('FILE_NORMAL_A')
    await page.waitForTimeout(5500)
    await expect(page.locator('#journal')).not.toContainText('FILE_LATE_A')
    await page.locator('[data-id="workspacesSelect"]').selectOption('default_workspace')
    await expect(page.locator('#journal')).toContainText('FILE_LATE_A')
  })
  test('debugger accepts uppercase known VM hash and clears trace when its source changes', async ({ page }) => {
    await prepareStoreDebug(page)
    const input = page.locator('[data-id="debuggerTransactionInput"]')
    const hash = await input.inputValue()
    await page.getByRole('button', { name: 'Stop debugging', exact: true }).click()
    const upper = hash.replace(/^0x/, '').toUpperCase()
    await input.fill('  ' + upper + '  ')
    await page.getByRole('button', { name: 'Start debugging', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Stop debugging', exact: true })).toBeVisible()
    await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:')
    await expect(input).toHaveValue('0x' + upper)
    await page.getByRole('button', { name: 'Stop debugging', exact: true }).click()
    await input.fill(hash.toLowerCase())
    await page.getByRole('button', { name: 'Start debugging', exact: true }).click()
    await expect(page.locator('[data-id="stepdetail"]')).toContainText('vm trace step:')
    await setEditorText(page, '// source changed after trace was loaded')
    await expect(page.getByRole('button', { name: 'Start debugging', exact: true })).toBeVisible()
    await expect(page.locator('[data-id="stepdetail"]')).toHaveCount(0)
  })
  test('static analysis source action supports real Tab and Enter without losing pointer navigation', async ({ page }) => {
    await file(page, 'contracts/1_Storage.sol')
    const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract Risk {function risky(address owner) public view returns (bool) {require(tx.origin == owner); return true;}}'
    await setEditorText(page, source)
    await saveCurrentFile(page, 'contracts/1_Storage.sol', source)
    await ensureSidePanel(page, 'solidity', '#compileTabView')
    await expect(page.locator('#versionSelector')).toHaveValue('builtin')
    await expect(page.locator('[data-id="compilerContainerCompileBtn"]')).toBeEnabled({ timeout: 90000 })
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Risk')
    await activate(page, 'solidityStaticAnalysis', '#staticanalysisButton')
    await expect(page.locator('[data-id="staticAnalysisRunStatus"]')).toContainText('completed')
    const card = page.locator('#staticanalysisresult .sol').filter({ hasText: 'Transaction origin:' }).first()
    const sourceButton = card.getByRole('button', { name: /Pos:/ })
    await page.locator('#staticanalysisButton button').click()
    await expect(page.locator('[data-id="staticAnalysisRunStatus"]')).toContainText('completed')
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab')
      if (await sourceButton.evaluate(element => element === document.activeElement)) break
      expect(await page.evaluate(() => !!document.activeElement?.closest('.analysis_3ECCBV')), 'source action is reachable before leaving the analysis panel').toBe(true)
    }
    await expect(sourceButton).toBeFocused()
    await expect(page.locator('#input .ace_marker-layer [class*="highlightLine"]')).toHaveCount(0)
    await page.keyboard.press('Enter')
    await expect(page.locator('#input .ace_marker-layer [class*="highlightLine"]')).toHaveCount(1)
    await card.locator('.h6').click()
    await expect(page.locator('#input .ace_marker-layer [class*="highlightLine"]')).toHaveCount(1)
    const markers = await page.locator('#input').evaluate((element: any) => Object.values(element.editor.session.getMarkers()).filter((marker: any) => String(marker.clazz).includes('highlightLine')).map((marker: any) => marker.range))
    expect(markers).toEqual([{ start: { row: 2, column: 81 }, end: { row: 2, column: 90 } }])
    expect(await page.locator('#input').evaluate((element: any) => element.editor.getValue())).toBe(source)
  })
  test('cold parallel commands share runner activation and keep both late outcomes in origin workspace', async ({ page }, info) => {
    let release: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    let requests = 0
    await page.route('**/assets/plugins/scriptRunner/index.html', async route => { requests++; await blocked; await route.continue() })
    try {
      await run(page, 'new Promise(resolve=>setTimeout(()=>resolve("COLD_RESULT_A"),3500))')
      await expect.poll(() => requests).toBe(1)
      await run(page, 'new Promise((resolve,reject)=>setTimeout(()=>reject(new Error("COLD_ERROR_A")),4000))')
      await workspace(page, 'cold-runner-b')
      release!()
      await page.waitForTimeout(6500)
      const other = await page.locator('#journal').innerText()
      await page.locator('[data-id="workspacesSelect"]').selectOption('default_workspace')
      await expect(page.locator('#journal')).toContainText('COLD_RESULT_A')
      await expect(page.locator('#journal')).toContainText('COLD_ERROR_A')
      const original = await page.locator('#journal').innerText()
      writeFileSync(info.outputPath('cold-observation.json'), JSON.stringify({ requests, original, other, fault: 'actual HTML request held until two public commands and workspace switch; response released unchanged' }, null, 2))
      expect(requests).toBe(1)
      expect(other).not.toContain('COLD_RESULT_A')
      expect(other).not.toContain('COLD_ERROR_A')
      expect(original).not.toContain('plugin is already rendered')
    } finally { release!() }
  })
  test('cold activation failure reaches both commands and a later command retries normally', async ({ page }, info) => {
    let release: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    let requests = 0
    await page.route('**/assets/plugins/scriptRunner/index.html', async route => {
      requests++
      if (requests === 1) { await blocked; await route.abort('failed') } else await route.continue()
    })
    try {
      await run(page, 'console.log("MUST_NOT_EXECUTE_A")')
      await expect.poll(() => requests).toBe(1)
      await run(page, 'console.log("MUST_NOT_EXECUTE_B")')
      release!()
      // The host lifecycle is still pending after the engine RPC queue's 10s
      // deadline. Observe this boundary; do not click Retry or prewarm a runner.
      await page.waitForTimeout(11000)
      const pendingJournal = await page.locator('#journal').innerText()
      expect(pendingJournal).not.toContain('[TIMEOUT]')
      expect(pendingJournal).not.toContain('plugin did not finish loading')
      expect(pendingJournal).not.toContain('plugin cannot load')
      expect(pendingJournal).not.toContain('MUST_NOT_EXECUTE_A')
      expect(pendingJournal).not.toContain('MUST_NOT_EXECUTE_B')
      expect(requests).toBe(1)
      await expect.poll(async () => ((await page.locator('#journal').innerText()).match(/plugin did not finish loading|plugin cannot load/g) || []).length, { timeout: 20000 }).toBe(2)
      const failedJournal = await page.locator('#journal').innerText()
      expect(failedJournal).not.toContain('MUST_NOT_EXECUTE_A')
      expect(failedJournal).not.toContain('MUST_NOT_EXECUTE_B')
      expect(failedJournal).not.toContain('plugin is already rendered')
      await run(page, 'console.log("RETRY_EXECUTED_NORMALLY")')
      await expect(page.locator('#journal')).toContainText('RETRY_EXECUTED_NORMALLY', { timeout: 25000 })
      expect(requests).toBe(2)
      writeFileSync(info.outputPath('activation-recovery.json'), JSON.stringify({ requests, pendingJournal, failedJournal, recoveredJournal: await page.locator('#journal').innerText(), fault: 'first cold iframe HTML transport aborted; next actual response allowed; public commands only' }, null, 2))
    } finally { release!() }
  })
})
