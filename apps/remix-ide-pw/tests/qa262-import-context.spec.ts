import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile, setEditorText, treeItem } from './helpers'

const base = 'https://raw.githubusercontent.com/qa262/import-context/main/'
const cases = [
  { kind: 'local', locale: 'en', prefix: 'Unable to import source', failed: 'Missingg.sol' },
  { kind: 'local', locale: 'zh-CN', prefix: '无法导入源文件', failed: 'Missingg.sol' },
  { kind: 'local', locale: 'zh-TW', prefix: '無法匯入原始檔', failed: 'Missingg.sol' },
  { kind: 'npm', locale: 'en', prefix: 'Unable to import source', failed: '@qa262/missing/Dep.sol' },
  { kind: 'second remote', locale: 'en', prefix: 'Unable to import source', failed: base + 'Second.sol' },
  { kind: 'network', locale: 'zh-CN', prefix: '无法导入源文件', failed: base + 'Network.sol' },
  { kind: 'html literal', locale: 'en', prefix: 'Unable to import source', failed: base + '<img>.sol' }
]
for (const entry of cases) {
  test(`QA262 ${entry.kind} ${entry.locale} identifies the failed import and recovers after an explicit fix`, { tag: '@gate' }, async ({ page }, info) => {
    const requested = entry.kind === 'local' ? './Missingg.sol' : entry.failed
    const source = (entry.kind === 'second remote' ? `import "${base}First.sol";\n` : '') + `import "${requested}";\ncontract Qa262Main is Dep {}`
    const dependency = 'pragma solidity >=0.8.0; contract Dep {}'
    const requests: string[] = []; let recover = false
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await page.route(/https:\/\/(unpkg\.com|raw\.githubusercontent\.com)\//, route => {
      const url = route.request().url(); requests.push(url)
      const goodFirst = url === base + 'First.sol'
      if (!recover && entry.kind === 'network') return route.abort('failed')
      return route.fulfill({ status: recover || goodFirst ? 200 : 404, headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: goodFirst ? 'pragma solidity >=0.8.0; contract First {}' : recover ? dependency : 'synthetic response body MUST NOT be shown' })
    })
    await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id=fileExplorerFileUpload]').setInputFiles({ name: 'Qa262Main.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await page.locator('[data-id="treeViewLitreeViewItemQa262Main.sol"]').click()
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
    if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for=autoCompile]').click()
    await page.locator('[data-id=headerInterfaceLanguage]').selectOption(entry.locale)
    await page.locator('[data-id=compilerContainerCompileBtn]').click()
    const reason = entry.kind === 'network' ? 'Failed to fetch' : 'Import request failed (404).'
    const diagnostic = page.locator('[data-id=rendererSource]').filter({ hasText: reason })
    try {
      await expect(diagnostic).toBeVisible()
      await expect(diagnostic).toContainText(entry.prefix)
      await expect(diagnostic).toContainText(entry.failed)
      await expect(diagnostic).toContainText(`${entry.prefix}: "${entry.failed}": ${reason}`)
      if (entry.kind === 'html literal') await expect(diagnostic.locator('img')).toHaveCount(0)
      await expect(diagnostic).not.toContainText('MUST NOT be shown')
      await expect(page.locator('[data-id=compiledContracts]')).toHaveCount(0)
      if (entry.kind === 'second remote') expect(requests).toContain(base + 'First.sol')
      await info.attach('failed-import-context', { body: JSON.stringify({ entry, text: await diagnostic.textContent(), requests: [...requests] }), contentType: 'application/json' })
      recover = true
      if (entry.kind === 'local') {
        await ensureFilePanel(page)
        await page.locator('[data-id=fileExplorerFileUpload]').setInputFiles({ name: 'Missingg.sol', mimeType: 'text/plain', buffer: Buffer.from(dependency) })
        await page.locator('[data-id="treeViewLitreeViewItemQa262Main.sol"]').click()
        await ensureSidePanel(page, 'solidity', '[data-id=compilerContainerCompileBtn]')
      }
      await page.locator('[data-id=compilerContainerCompileBtn]').click()
      await expect(page.locator('[data-id=compiledContracts]')).toContainText('Qa262Main', { timeout: 30000 })
      expect(await readSavedFile(page, 'Qa262Main.sol')).toBe(source)
    } finally {
      await info.attach('import-requests', { body: JSON.stringify({ entry, recover, requests }), contentType: 'application/json' })
    }
  })
}

// Latest returned entry: exercise the independent Unit Testing resolver callback.
for (const entry of cases.map(item => ({ ...item, failed: item.kind === 'local' ? 'QaUnitMissing.sol' : item.failed }))) {
  test(`QA262 unit ${entry.kind} ${entry.locale} reports import context and recovers to a real VM assertion`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(150000) // Two real unit compilations/runs; existing unit runner bound remains90s.
    const rootFile = 'tests/1_Storage_test.sol'
    const requested = entry.kind === 'local' ? './' + entry.failed : entry.failed
    const first = entry.kind === 'second remote' ? `import "${base}First.sol";\n` : ''
    const source = `pragma solidity >=0.8.0;\nimport "remix_tests.sol";\n${first}import "${requested}";\ncontract Qa262Unit { function checkA() public { Assert.ok(true, "qa262"); } }`
    const dependency = 'pragma solidity >=0.8.0; contract Dep {}'
    let recover = false; const requests: string[] = []
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await page.route(/https:\/\/(unpkg\.com|raw\.githubusercontent\.com)\//, route => {
      const url = route.request().url(); requests.push(url)
      const goodFirst = url === base + 'First.sol'
      if (!recover && entry.kind === 'network') return route.abort('failed')
      return route.fulfill({ status: recover || goodFirst ? 200 : 404, headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: goodFirst ? 'pragma solidity >=0.8.0; contract First {}' : recover ? dependency : 'synthetic body MUST NOT be displayed' })
    })
    await gotoHome(page); await ensureFilePanel(page)
    const contracts = page.locator(treeItem('contracts'))
    if (await contracts.getAttribute('aria-expanded') !== 'true') await contracts.click()
    await page.locator(treeItem('contracts/1_Storage.sol')).click()
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
    if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for=autoCompile]').click()
    await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]')
    await page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]').click()
    await ensureSidePanel(page, 'solidityUnitTesting', '#utPath')
    const create = page.locator('[data-id="testTabGenerateTestFolder"]')
    if (await create.isEnabled()) await create.click()
    await page.locator('[data-id="testTabGenerateTestFile"]').click()
    await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', 'default_workspace/' + rootFile)
    await page.locator('#checkAllTests').uncheck()
    await page.locator('.singleTest[id$="1_Storage_test.sol"]').check()
    await setEditorText(page, source)
    await expect.poll(() => readSavedFile(page, rootFile), { timeout: 15000 }).toBe(source)
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(entry.locale)
    const run = page.locator('[data-id="testTabRunTestsTabRunAction"]')
    const output = page.locator('[data-id="testTabSolidityUnitTestsOutput"]')
    const reason = entry.kind === 'network' ? 'Failed to fetch' : 'Import request failed (404).'
    try {
      await expect(run).toBeEnabled(); await run.click()
      await expect(output).toContainText(reason, { timeout: 90000 })
      await expect(output).toContainText(entry.prefix)
      await expect(output).toContainText(entry.failed)
      const failingPath = entry.kind === 'local' ? 'tests/' + entry.failed : entry.failed
      await expect(output).toContainText(`${entry.prefix}: "${failingPath}": ${reason}`)
      await expect(output).not.toContainText('MUST NOT be displayed')
      if (entry.kind === 'html literal') await expect(output.locator('img')).toHaveCount(0)
      await info.attach('unit-import-failure', { body: JSON.stringify({ entry, diagnostic: await output.innerText(), requests: [...requests] }), contentType: 'application/json' })
      recover = true
      const fixed = entry.kind === 'local' ? source.replace(`import "${requested}";`, '') : source
      if (fixed !== source) {
        await setEditorText(page, fixed)
        await expect.poll(() => readSavedFile(page, rootFile), { timeout: 15000 }).toBe(fixed)
        await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
      }
      await expect(run).toBeEnabled(); await run.click()
      const passing = entry.locale === 'zh-CN' ? '通过：1' : entry.locale === 'zh-TW' ? '通過：1' : 'Passing: 1'
      await expect(output).toContainText(passing, { timeout: 90000 })
      await expect(output).not.toContainText(reason)
      expect(await readSavedFile(page, rootFile)).toBe(fixed)
    } finally {
      await info.attach('unit-import-requests', { body: JSON.stringify({ entry, recover, requests, boundary: 'Real public UnitTesting UI, builtin compiler and VM; only external catalog/HTTP import responses isolated.' }), contentType: 'application/json' })
    }
  })
}
