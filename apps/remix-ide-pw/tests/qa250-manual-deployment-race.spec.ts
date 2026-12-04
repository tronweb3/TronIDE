import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile } from './helpers'
import { MOCK_FULLNODE, SUCCESS_TX } from './fixtures/qa100-pending-wallet'

const source = 'pragma solidity ^0.8.20; contract OneIntent { function value() external pure returns(uint) { return 239; } }'
async function setup (page: Page, injected: boolean) {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  if (injected) await page.addInitScript(MOCK_FULLNODE)
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#selectExEnvOptions').selectOption(injected ? 'injected' : 'vm-tron')
  await expect.poll(() => page.locator('#txorigin option').count()).toBeGreaterThan(0)
  await ensureSidePanel(page, 'settings', '[data-id="settingsTabGenerateContractMetadata"]')
  if (!await page.locator('[data-id="settingsTabGenerateContractMetadata"]').isChecked()) await page.locator('[data-id="settingsTabGenerateContractMetadataLabel"]').click()
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'OneIntent.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
  await page.locator('[data-id="treeViewLitreeViewItemOneIntent.sol"]').click()
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('OneIntent', { timeout: 45000 })
  await expect.poll(() => readSavedFile(page, 'artifacts/OneIntent.json'), { timeout: 30000 }).toContain('bytecode')
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('OneIntent')
}
test('QA250239 repeated Deploy during metadata read creates exactly one realVM contract @gate', async ({ page }, info) => {
  test.setTimeout(120000)
  await setup(page, false)
  await page.evaluate(() => {
    const w = window as any; const fs = w.remixFileSystem; const original = fs.readFile.bind(fs)
    w.qa239 = { callbacks: [], entered: 0, released: false }
    fs.readFile = (path: any, ...args: any[]) => {
      if (String(path).endsWith('/artifacts/OneIntent.json')) {
        const cb = args.at(-1); w.qa239.entered++
        args[args.length - 1] = (...result: any[]) => w.qa239.released ? cb(...result) : w.qa239.callbacks.push(() => cb(...result))
      }
      return original(path, ...args)
    }
    w.qa239.restore = () => { w.qa239.released = true; fs.readFile = original; w.qa239.callbacks.splice(0).forEach((cb: any) => cb()) }
  })
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).qa239.callbacks.length)).toBe(1)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await page.evaluate(() => (window as any).qa239.restore())
  await expect(page.locator('.instance').first()).toBeVisible({ timeout: 30000 })
  // Fixed, bounded negative observation after the actual metadata callbacks,
  // not a relaxed deployment preparation timeout or an assertion on a toast.
  await page.waitForTimeout(1200)
  await info.attach('request-observations', { body: JSON.stringify({ metadataReads: await page.evaluate(() => (window as any).qa239.entered), instances: await page.locator('.instance').count(), terminal: await page.locator('[data-id="terminalJournal"]').textContent() }), contentType: 'application/json' })
  await expect(page.locator('.instance')).toHaveCount(1)
  await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(1)
  await expect(page.getByText('Wait for the current deployment to finish before starting another one. No additional transaction was sent.', { exact: true })).toBeVisible()
  await page.locator('#modal-footer-ok').click()
  const instance = page.locator('.instance')
  await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
  await instance.getByRole('button', { name: 'value', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('239')
  expect(await readSavedFile(page, 'OneIntent.sol')).toBe(source)
})
for (const [locale, message] of [
  ['en', 'Wait for the current deployment to finish before starting another one. No additional transaction was sent.'],
  ['zh-CN', '请等待当前部署结束后再开始新的部署。本次没有发送额外交易。'],
  ['zh-TW', '請等待目前部署結束後再開始新的部署。本次沒有傳送額外交易。']
]) {
  test(`QA250239 ${locale} pending wallet signature cannot be duplicated; settled request can be deployed again @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    await setup(page, true)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await page.evaluate(() => { (window as any).__fullNodeStatusFixture.holdSign = true })
    const deploy = page.getByRole('button', { name: locale === 'en' ? 'Deploy' : '部署', exact: true })
    await deploy.click()
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(1)
    await deploy.click(); await page.waitForTimeout(1200)
    const observed = await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, broadcasts: (window as any).__fullNodeStatusFixture.broadcasts }))
    await info.attach('pending-wallet-observations', { body: JSON.stringify(observed), contentType: 'application/json' })
    expect(observed).toEqual({ signs: 1, broadcasts: 0 })
    await expect(page.getByText(message, { exact: true })).toBeVisible()
    await page.locator('#modal-footer-ok').click()
    await page.evaluate(id => {
      const f = (window as any).__fullNodeStatusFixture
      f.holdSign = false; f.release(id, 'SUCCESS'); f.finishSign()
    }, SUCCESS_TX)
    await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
    await page.evaluate(() => (window as any).__fullNodeStatusFixture.release('2'.repeat(64), 'SUCCESS'))
    await deploy.click()
    await expect(page.locator('.instance')).toHaveCount(2, { timeout: 30000 })
    expect(await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, broadcasts: (window as any).__fullNodeStatusFixture.broadcasts }))).toEqual({ signs: 2, broadcasts: 2 })
    expect(await readSavedFile(page, 'OneIntent.sol')).toBe(source)
  })
}

for (const changed of [false, true]) {
  test(`QA250239 real recompilation changed=${changed} while deployment metadata waits respects exact compiler content @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    await setup(page, false)
    await page.evaluate(() => {
      const w = window as any; const fs = w.remixFileSystem
      const read = fs.readFile.bind(fs)
      w.qa239Compile = { held: false, release: null, original: w.__compilersArtefacts.__last }
      fs.readFile = (path: any, ...args: any[]) => {
        if (String(path).endsWith('/artifacts/OneIntent.json') && !w.qa239Compile.held) {
          w.qa239Compile.held = true; const cb = args.at(-1)
          args[args.length - 1] = (...result: any[]) => { w.qa239Compile.release = () => cb(...result) }
        }
        return read(path, ...args)
      }
      w.qa239Compile.restore = () => { fs.readFile = read; w.qa239Compile.release() }
    })
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect.poll(() => page.evaluate(() => typeof (window as any).qa239Compile.release)).toBe('function')
    if (changed) await page.locator('#input').evaluate((el: any, code) => el.editor.session.setValue(code), source.replace('239', '240'))
    await ensureSidePanel(page, 'solidity', '#versionSelector')
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    // Observe the existing read-only compilation handle. Artifact persistence
    // is queued behind the held metadata read; waiting for its write instead
    // would trigger the plugin's timeout, not the intended compilation race.
    await expect.poll(() => page.evaluate(() => {
      const w = window as any
      return w.__compilersArtefacts.__last !== w.qa239Compile.original
    }), { timeout: 30000 }).toBe(true)
    const compilations = await page.evaluate(() => {
      const w = window as any; const a = w.qa239Compile.original; const b = w.__compilersArtefacts.__last
      return { before: [a.languageversion, a.getData(), a.getSourceCode()], after: [b.languageversion, b.getData(), b.getSourceCode()] }
    })
    await info.attach('real-compilation-data', { body: JSON.stringify(compilations), contentType: 'application/json' })
    // The compiler's monotonic scheduling generation is not source content.
    // Keep the actual generation in evidence but compare all semantic fields.
    const content = (value: any[]) => { const { generation, ...source } = value[2]; return [value[0], value[1], source] }
    expect(JSON.stringify(content(compilations.before)) === JSON.stringify(content(compilations.after))).toBe(!changed)
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await page.evaluate(() => (window as any).qa239Compile.restore())
    if (changed) {
      await expect(page.getByText('Deployment settings changed. Check the current settings and click Deploy again.', { exact: true })).toBeVisible()
      await expect(page.locator('.instance')).toHaveCount(0)
      await page.locator('#modal-footer-ok').click()
      await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    }
    await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
    const instance = page.locator('.instance')
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    await instance.getByRole('button', { name: 'value', exact: true }).click()
    await expect(instance.locator('[data-contract-call-result="read"]')).toContainText(changed ? '240' : '239')
    await info.attach('recompilation-observations', { body: JSON.stringify({ changed, terminal: await page.locator('[data-id="terminalJournal"]').textContent() }), contentType: 'application/json' })
  })
}
