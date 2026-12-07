import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureSidePanel, ensureFilePanel, blockCompilerSources, createFile, setEditorText, useBuiltinCompiler, activateUml } from './helpers'

// Fixtures live only in Playwright's fresh storage, never the user's Chrome.
async function seed (page: Page, files: Record<string, string>) {
  await page.evaluate(async files => {
    const fs = (window as any).remixFileSystem
    const ws = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
    for (const [path, text] of Object.entries(files)) {
      const full = `.workspaces/${ws}/${path}`
      const parts = full.split('/')
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/')
        if (!fs.existsSync(dir)) fs.mkdirSync(dir)
      }
      fs.writeFileSync(full, text)
    }
    await (window as any).tronideWorkspaceStorage.whenIdle()
  }, files)
}
async function read (page: Page, path: string) {
  return page.evaluate(path => {
    const ws = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
    const fs = (window as any).remixFileSystem
    return fs.existsSync(`.workspaces/${ws}/${path}`) ? fs.readFileSync(`.workspaces/${ws}/${path}`, 'utf8') : null
  }, path)
}
async function dapp (page: Page, abi: object[]) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('[data-id="dappWorkbenchCardToggle"]').click()
  await page.locator('[data-id="dappAddress"]').fill('TJRabPrwbZy45sbavfcjinPJC18kjpRTv8')
  await page.locator('[data-id="dappNetwork"]').selectOption('nile')
  await page.locator('[data-id="dappContractName"]').fill('QAProbe')
  await page.locator('[data-id="dappAbi"]').fill(JSON.stringify(abi))
  page.on('dialog', dialog => dialog.accept())
}
const fn = (name: string) => ({ type: 'function', name, stateMutability: 'view', inputs: [], outputs: [] })

// @gate identifies focused regression coverage, not a real wallet/chain test.
test('F01 @gate folder copies reject descendants without writes, but permit siblings', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await seed(page, { 'contracts/child/marker.txt': 'preserved', 'dest/marker.txt': 'destination' })
  await page.reload()
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
  await ensureFilePanel(page)
  const contracts = page.locator('[data-path="contracts"]')
  const child = page.locator('[data-path="contracts/child"]')
  if (!await child.isVisible()) await contracts.click()
  await expect(child).toBeVisible()
  await contracts.click({ button: 'right' }); await page.locator('#menuitemcopy').click()
  await child.click({ button: 'right' }); await page.locator('#menuitempaste').click()
  await expect(page.getByRole('dialog')).toContainText('Cannot copy a folder into itself or one of its subfolders.')
  expect(await read(page, 'contracts/child/Copy_contracts/child/marker.txt')).toBeNull()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await page.locator('[data-path="dest"]').click({ button: 'right' }); await page.locator('#menuitempaste').click()
  await expect.poll(() => read(page, 'dest/Copy_contracts/child/marker.txt')).toBe('preserved')
  expect(await read(page, 'contracts/child/marker.txt')).toBe('preserved')
})

test('F02 @gate clearing exclusions searches artifacts, restoring exclusions hides them', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await seed(page, { 'contracts/artifacts/scan.json': '{"needle":"OnlyArtifactNeedle"}' })
  await ensureSidePanel(page, 'globalSearch', '[data-id="globalSearchInput"]')
  await page.locator('[data-id="globalSearchInput"]').fill('OnlyArtifactNeedle')
  await expect(page.locator('body')).toContainText('0 results in 0 files')
  const exclude = page.locator('[data-id="globalSearchExclude"]')
  await exclude.fill(''); await expect(page.locator('body')).toContainText('1 results in 1 files')
  await expect(page.locator('[data-id="globalSearchResultItem"]')).toContainText('OnlyArtifactNeedle')
  await exclude.fill('**/artifacts/**'); await expect(page.locator('body')).toContainText('0 results in 0 files')
  await exclude.fill(''); await expect(page.locator('body')).toContainText('1 results in 1 files')
})

test('F03 @gate repeated path and segment wildcards no longer stall the UI thread', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await seed(page, {
    [Array(12).fill('d').join('/') + '/scan.sol']: 'MainThreadNeedle',
    ['a'.repeat(40) + '.sol']: 'SegmentNeedle'
  })
  await ensureSidePanel(page, 'globalSearch', '[data-id="globalSearchInput"]')
  await page.locator('[data-id="globalSearchInput"]').fill('MainThreadNeedle')
  await expect(page.locator('body')).toContainText('1 results in 1 files')
  await page.evaluate(() => {
    let last = performance.now()
    ;(window as any).__qaGaps = []
    ;(window as any).__qaTimer = setInterval(() => {
      const now = performance.now(); (window as any).__qaGaps.push(now - last); last = now
    }, 50)
  })
  await page.locator('[data-id="globalSearchInclude"]').fill(Array(12).fill('**').join('/') + '/missing.sol')
  await expect(page.locator('body')).toContainText('No files match the current filters.')
  await page.locator('[data-id="globalSearchInclude"]').fill('**/*.sol')
  await page.locator('[data-id="globalSearchInput"]').fill('SegmentNeedle')
  await expect(page.locator('[data-id="globalSearchResultItem"]')).toContainText('SegmentNeedle')
  await page.locator('[data-id="globalSearchInclude"]').fill('*a'.repeat(20) + 'b')
  await expect(page.locator('body')).toContainText('No files match the current filters.')
  const lag = await page.evaluate(() => { clearInterval((window as any).__qaTimer); return Math.max(0, ...(window as any).__qaGaps) })
  expect(lag).toBeLessThan(1000)
  await page.locator('[data-id="globalSearchInclude"]').fill('**/*.sol')
  await expect(page.locator('body')).toContainText('1 results in 1 files')
})

test('F04 @gate a dollar-named callable function generates a complete DApp', async ({ page }) => {
  await dapp(page, [fn('$read')])
  await page.locator('[data-id="dappGenerate"]').click()
  await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  expect(JSON.parse(await read(page, 'tronide-dapp/dapp-manifest.json')).contract.abi[0].name).toBe('$read')
})

test('F05 @gate oversized ABI fails clearly without overwriting an existing project', async ({ page }) => {
  const abi = Array.from({ length: 256 }, (_, i) => fn('read' + i))
  await dapp(page, abi); await page.locator('[data-id="dappGenerate"]').click()
  await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const saved = await read(page, 'tronide-dapp/dapp-manifest.json')
  expect(JSON.parse(saved).contract.abi).toHaveLength(256)
  abi.push(fn('read256')); await page.locator('[data-id="dappAbi"]').fill(JSON.stringify(abi))
  await page.locator('[data-id="dappGenerate"]').click()
  await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('256-entry limit')
  expect(await read(page, 'tronide-dapp/dapp-manifest.json')).toBe(saved)
  await page.locator('[data-id="dappAbi"]').fill(JSON.stringify([fn('read')]))
  await page.locator('[data-id="dappGenerate"]').click()
  await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  expect(JSON.parse(await read(page, 'tronide-dapp/dapp-manifest.json')).contract.abi).toHaveLength(1)
})

test('F06 @gate generated output retains nested BigInt structure with a synthetic read response', async ({ page, context }) => {
  await dapp(page, [{ ...fn('getPair'), outputs: [{ type: 'tuple', components: [{ type: 'uint256', name: 'amount' }, { type: 'string', name: 'memo' }, { type: 'uint256[]', name: 'series' }] }] }])
  await page.locator('[data-id="dappGenerate"]').click(); await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const html = await read(page, 'tronide-dapp/index.html'); const script = await read(page, 'tronide-dapp/app.js')
  const output = await context.newPage()
  await output.setContent(html.replace('<script src="./app.js"></script>', '').replace('<link rel="stylesheet" href="./styles.css">', ''))
  await output.evaluate(() => {
    ;(window as any).tronWeb = { defaultAddress: { base58: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8' }, fullNode: { host: 'https://nile.trongrid.io' }, contract: async () => ({ 'getPair()': () => ({ call: async () => [42n, 'memo,with,commas', [1n, 2n]] }) }) }
  })
  await output.addScriptTag({ content: script }); await output.getByRole('button', { name: 'Read', exact: true }).click()
  await expect.poll(async () => JSON.parse(await output.locator('pre').innerText())).toEqual(['42', 'memo,with,commas', ['1', '2']])
})

test('F07 @gate escaped import compiles and exports a complete flattened source', async ({ page }) => {
  await gotoHome(page)
  await seed(page, { 'contracts/A.sol': '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract A {}' })
  await createFile(page, 'B.sol')
  await setEditorText(page, '// SPDX-License-Identifier: MIT\n// 中文 offsets\npragma solidity ^0.8.0; import "./contracts/\\x41.sol"; contract B is A {}')
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]'); await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click(); await expect(page.locator('[data-id="compiledContracts"]')).toContainText('B', { timeout: 30000 })
  await page.locator('#icon-panel div[plugin="pluginManager"]').click(); await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
  await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
  await page.locator('[data-id="contractVerificationContractSelect"]').selectOption({ label: 'B — B.sol' })
  await page.locator('[data-id="contractVerificationFlatten"]').click()
  await expect(page.locator('[data-id="contractVerificationStatusResult"]')).toContainText('Flattened B.sol')
  const flattened = await page.locator('[data-id="contractVerificationFlattenText"]').inputValue()
  expect(flattened).toContain('contract A'); expect(flattened).toContain('contract B is A'); expect(flattened).not.toContain('import "')
})

test('F08 @gate cancelled clipboard fallback reports failure rather than success', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page); await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.evaluate(() => {
    const exec = document.execCommand.bind(document)
    document.execCommand = ((command, ...args) => command === 'copy' ? false : exec(command, ...args)) as any
    window.prompt = () => null
  })
  await page.getByRole('button', { name: 'Copy value', exact: true }).click()
  await expect(page.locator('body')).toContainText('Copy failed. Select the text and copy it manually.')
  await expect(page.locator('body')).not.toContainText('Copied value to clipboard.')
})

test('F09 @gate UML distinguishes fixed and dynamic array dimensions', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page); await createFile(page, 'ArrayShape.sol')
  await setEditorText(page, 'pragma solidity ^0.8.0; contract ArrayShape { uint256[2] private fixedPair; uint256[] private dynamicItems; function take(uint256[3] memory x) public pure returns(uint256[3] memory) {return x;} }')
  await activateUml(page); await page.locator('[data-id="umlGenerate"]').click()
  const diagram = page.locator('[data-id="solidityUmlPanel"] svg')
  await expect(diagram).toBeVisible({ timeout: 30000 })
  const text = await diagram.textContent()
  expect(text).toContain('uint256[2] fixedPair'); expect(text).toContain('uint256[] dynamicItems'); expect(text).toContain('take(uint256[3] x)')
})

test('O10 @gate large workspace menus filter in place and reset after selection or Escape', async ({ page }, testInfo) => {
  await blockCompilerSources(page); await gotoHome(page)
  await page.evaluate(async () => {
    const fs = (window as any).remixFileSystem
    for (let i = 0; i < 8; i++) { fs.mkdirSync(`.workspaces/qa-alpha-${i}`); fs.writeFileSync(`.workspaces/qa-alpha-${i}/keep.sol`, '// fixture') }
    await (window as any).tronideWorkspaceStorage.whenIdle()
  })
  await page.reload(); await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  const filter = page.locator('[data-id="headerWorkspaceSearch"]')
  await expect(filter).toBeVisible(); await filter.fill(' QA-ALPHA-7 ')
  await expect(page.locator('[data-id^="headerWorkspace-"]')).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('workspace-filter.png') })
  await page.locator('[data-id="headerWorkspace-qa-alpha-7"]').click()
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText('qa-alpha-7')
  await page.locator('[data-id="headerWorkspaceDropdown"]').click(); await expect(filter).toHaveValue('')
  await filter.fill('no-such-workspace'); await expect(page.getByRole('menu')).toContainText('No matching workspaces.')
  await filter.press('Escape'); await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toBeFocused()
  await page.locator('[data-id="headerWorkspaceDropdown"]').click(); await expect(filter).toHaveValue('')
  await expect(page.locator('[data-id^="headerWorkspace-"]')).toHaveCount(9)
})

test('O10 small workspace menus keep the existing layout', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page); await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await expect(page.locator('[data-id="headerWorkspaceSearch"]')).toHaveCount(0)
  await expect(page.locator('[data-id="headerCreateWorkspace"]')).toBeVisible()
  await expect(page.locator('[data-id="headerBackupWorkspace"]')).toBeVisible()
})

for (const locale of ['zh-CN', 'zh-TW']) {
  test(`localized repair feedback and workspace filter (${locale}) @gate`, async ({ page }, testInfo) => {
    const messages = require(`../../../libs/remix-ui/i18n/locales/${locale}.json`)
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    await blockCompilerSources(page); await gotoHome(page)
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await page.evaluate(() => { document.execCommand = () => false; window.prompt = () => null })
    await page.locator('#runTabView [data-id="copyToClipboardCopyIcon"]').first().click()
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: messages['Copy failed. Select the text and copy it manually.'] })).toBeVisible()
    await page.evaluate(async () => {
      const fs = (window as any).remixFileSystem
      for (let i = 0; i < 8; i++) fs.mkdirSync(`.workspaces/qa-filter-${i}`)
      await (window as any).tronideWorkspaceStorage.whenIdle()
    })
    await page.reload(); await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
    await page.locator('[data-id="headerWorkspaceDropdown"]').click()
    const filter = page.locator('[data-id="headerWorkspaceSearch"]')
    await expect(filter).toHaveAttribute('aria-label', messages['Filter workspaces'])
    await filter.fill('no-such-workspace')
    await expect(page.getByRole('menu')).toContainText(messages['No matching workspaces.'])
    await filter.fill('qa-filter-7')
    await page.screenshot({ path: testInfo.outputPath('localized-workspace-filter.png') })
    await filter.press('Escape')
    await dapp(page, Array.from({ length: 257 }, (_, i) => fn('read' + i)))
    await page.locator('[data-id="dappGenerate"]').click()
    await expect(page.locator('[data-id="dappWorkbenchStatus"]')).toContainText(messages['ABI exceeds the 256-entry limit. Use a smaller ABI.'])
  })
}
