/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel, ensureSidePanel, readSavedFile } from './helpers'

test('QA251 #64 raw VM Recorder trace shows live localized no-compilation locals guidance @gate', async ({ page }, info) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
  await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
  // A complete, trivial creation program returns one STOP runtime byte. No
  // compiler is invoked and no Solidity/AST artifact is fabricated or loaded.
  const scenario = JSON.stringify({
    accounts: { 'account{0}': await page.locator('#txorigin').inputValue() },
    abis: { RawTrace: [] },
    transactions: [{ timestamp: 1, record: { type: 'constructor', from: 'account{0}', value: '0', parameters: [], abi: 'RawTrace', contractName: 'RawTrace', bytecode: '600060005560016000f3', linkReferences: {}, deployedBytecode: { object: '00', sourceMap: '' } } }]
  })
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'raw-trace.json', mimeType: 'application/json', buffer: Buffer.from(scenario) })
  await page.locator('[data-id="treeViewLitreeViewItemraw-trace.json"]').click()
  await ensureSidePanel(page, 'udapp', '#runTabView')
  if (!await page.locator('button.runtransaction').isVisible()) await page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' }).locator('i[class*="arrow"]').first().click()
  await page.locator('button.runtransaction').click()
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(1)
  // Unknown raw deployments use the unrecognized-transaction logger, not the
  // compiled-contract logger's data-shared attribute. Both expose native Debug.
  const debug = page.locator('[data-id="terminalJournal"]').getByRole('button', { name: 'Debug', exact: true })
  await expect(debug).toHaveCount(1)
  await debug.click()
  const locals = page.locator('[data-id="solidityLocals"]')
  await expect(locals).toBeVisible()
  await page.locator('[data-id="buttonNavigatorIntoForward"]').click()
  await expect(page.locator('[data-id="stepdetail"]')).toContainText(/vm trace step:\s*1/)
  const toggle = locals.locator('[data-id="dropdownPanelSolidityLocals"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  // Read-only failure diagnostics: never use React internals to mutate the
  // decoder, fabricate compilation, or satisfy the visible-message assertion.
  const diagnostics = await page.evaluate(() => {
    const roots = [...document.querySelectorAll('#debugView, #debugger')] as any[]
    const queue: any[] = []; const seen = new Set(); const snapshots: any[] = []
    for (const element of roots) {
      queue.push(element._reactRootContainer?._internalRoot?.current, element._reactRootContainer?.current)
      for (const key of Object.keys(element).filter(key => key.startsWith('__reactContainer$'))) queue.push(element[key])
    }
    while (queue.length && seen.size < 5000) {
      const fiber = queue.pop(); if (!fiber || seen.has(fiber)) continue; seen.add(fiber)
      queue.push(fiber.child, fiber.sibling)
      if (fiber.memoizedProps?.vmDebugger) snapshots.push({ view: true, compilationUnavailable: fiber.memoizedProps.vmDebugger.compilationUnavailable })
      let hook = fiber.memoizedState; let count = 0
      while (hook && count++ < 30) {
        const value = hook.memoizedState
        if (value?.debugger?.vmDebuggerLogic) {
          const proxy = value.debugger.debugger?.solidityProxy
          snapshots.push({ ready: value.isActive, debugging: value.debugging, contracts: Object.keys(proxy?.contracts || {}), sources: Object.keys(proxy?.sources || {}), sourceTrees: Object.values(proxy?.sources || {}).map((source: any) => ({ ast: Boolean(source?.ast), legacyAST: Boolean(source?.legacyAST) })) })
        }
        hook = hook.next
      }
    }
    return { scannedFibers: seen.size, snapshots }
  })
  await info.attach('raw-locals-readonly-state', { body: JSON.stringify(diagnostics), contentType: 'application/json' })
  const expected = [
    ['en', "Can't display locals. reason: compilation result might not have been provided"],
    ['zh-CN', '无法显示局部变量。原因：可能未提供编译结果。'],
    ['zh-TW', '無法顯示區域變數。原因：可能未提供編譯結果。']
  ]
  for (const [locale, message] of expected) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(locals.locator('.message').getByText(message, { exact: true })).toBeVisible()
  }
  expect(await readSavedFile(page, 'raw-trace.json')).toBe(scenario)
  await info.attach('raw-vm-locals-route', { body: await locals.innerText(), contentType: 'text/plain' })
})
