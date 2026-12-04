import { test, expect, Page } from '@playwright/test'
import { createFile, gotoHome, ensureSidePanel, setEditorText, useBuiltinCompiler, expandRunModule, readSavedFile, saveCurrentFile } from './helpers'

async function compile(page: Page, name: string, source: string) {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
  await gotoHome(page)
  await createFile(page, name + '.sol')
  await setEditorText(page, source)
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
  await expect(page.locator('[data-id=compiledContracts]')).toContainText(name, { timeout: 45000 })
}

for (const specifier of ['@openzeppelin/contracts/utils/Context.sol', '@openzeppelin/contracts@^5.0.0/utils/Context.sol', '@openzeppelin/contracts@5.0.2/utils/Context.sol']) {
  test('QA211 real npm version resolution compiles ' + specifier, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    const responses: { url: string, status: number, location: string | null }[] = []
    page.on('response', response => {
      if (response.url().startsWith('https://unpkg.com/')) responses.push({ url: response.url(), status: response.status(), location: response.headers()['location'] || null })
    })
    await compile(page, 'QaOz', 'pragma solidity ^0.8.20; import "' + specifier + '"; contract QaOz is Context {}')
    expect(responses.some(response => response.status === 200)).toBe(true)
    if (!specifier.includes('@5.0.2')) expect(responses.some(response => response.status === 302)).toBe(true)
    await info.attach('real-unpkg-redirects', { body: JSON.stringify(responses), contentType: 'application/json' })
  })
}

test('QA204 Banner records mapped bytes and replays new and legacy scenarios on the VM', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(120000)
  const literal = 'QA-STRING-'.repeat(25) + '\\x1e END'
  await compile(page, 'Banner', 'pragma solidity ^0.8.0; contract Banner { function text() external pure returns(string memory) {return "' + literal + '";} }')
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#runTabView select[class^=contractNames]').selectOption('Banner')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1)
  await expandRunModule(page, 'recorderCard')
  await page.locator('button.savetransaction').click()
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', /scenario\.json$/)
  const tabPath = (await page.locator('remix-tab[active]').getAttribute('id'))!
  const workspace = await page.locator('#workspacesSelect').inputValue()
  expect(tabPath.startsWith(workspace + '/')).toBe(true)
  const path = tabPath.slice(workspace.length + 1)
  await expect.poll(() => readSavedFile(page, path)).not.toBe('')
  const scenario = JSON.parse(await readSavedFile(page, path))
  expect(scenario.transactions[0].record.creationSourceMap).toBeTruthy()
  expect(scenario.transactions[0].record.deployedBytecode.sourceMap).toBeTruthy()
  for (const legacy of [false, true]) {
    if (legacy) {
      for (const tx of scenario.transactions) { delete tx.record.creationSourceMap; delete tx.record.deployedBytecode }
      await setEditorText(page, JSON.stringify(scenario))
      await saveCurrentFile(page, path, JSON.stringify(scenario))
    }
    await page.locator('[data-id=deployAndRunClearInstances]').click()
    await expect(page.locator('.instance')).toHaveCount(0)
    await page.locator('button.runtransaction').click()
    await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
    await expect(page.locator('#journal')).not.toContainText('Deployment blocked: CLZ')
  }
  await info.attach('new-and-legacy-recording', { body: JSON.stringify(scenario), contentType: 'application/json' })
})

test('QA204 linked library containing CLZ-valued string data auto-deploys and executes', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  const text = 'LIBRARY-DATA-'.repeat(25) + '\\x1e END'
  await compile(page, 'WithLibrary', 'pragma solidity ^0.8.0; library LibU {function text() external pure returns(string memory) {return "' + text + '";}} contract WithLibrary {function text() external view returns(string memory) {return LibU.text();}}')
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#runTabView select[class^=contractNames]').selectOption('WithLibrary')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
  await page.locator('[data-id=universalDappUiTitleExpander]').click()
  await page.locator('.instance').getByRole('button', { name: 'text', exact: true }).click()
  await expect(page.locator('.instance')).toContainText('LIBRARY-DATA-')
  await expect(page.locator('#journal')).not.toContainText('Error deploying required libraries')
})
