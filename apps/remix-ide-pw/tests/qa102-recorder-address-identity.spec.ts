import fs from 'node:fs'
import { test, expect, Locator, Page } from '@playwright/test'
import { dismissWelcomeModal, ensureSidePanel, readSavedFile } from './helpers'

const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
contract Target {
  uint256 public value;
  function set(uint256 nextValue) external { value = nextValue; }
}
contract Router {
  Target public target;
  constructor(address targetAddress) { target = Target(targetAddress); }
  function forward(uint256 nextValue) external { target.set(nextValue); }
}`
const base58Pattern = /T[1-9A-HJ-NP-Za-km-z]{33}/
const scenarioPath = 'recorded-addresses.json'
test.setTimeout(180000)
test.use({ actionTimeout: 15000 })

async function expandInstance (instance: Locator) {
  const toggle = instance.locator('[data-id="universalDappUiTitleExpander"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}

async function readValue (instance: Locator, name: string) {
  await expandInstance(instance)
  await instance.getByRole('button', { name, exact: true }).click()
  const result = instance.locator('[data-contract-call-result="read"]')
  await expect(result).toContainText(name === 'target' ? /address:/ : /uint256:/)
  return (await result.innerText()).trim()
}

async function compileVM (page: Page) {
  // Isolate only unrelated compiler catalog/CDN. No wallet, chain, Recorder,
  // filesystem mutation or transaction implementation is mocked.
  await page.route(/https:\/\/(binaries\.soliditylang\.org|solc-bin\.ethereum\.org|tron-us\.github\.io)\//, route => route.abort())
  await page.goto('/#code=' + encodeURIComponent(Buffer.from(source).toString('base64')), { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  const selector = page.locator('#versionSelector')
  await expect(selector).toBeEnabled({ timeout: 30000 })
  if (await selector.inputValue() !== 'builtin') await selector.selectOption('builtin')
  const compile = page.locator('[data-id="compilerContainerCompileBtn"]')
  await expect(compile.locator('[aria-label="compiler is loading"]')).toHaveCount(0, { timeout: 45000 })
  await expect(compile).toBeEnabled({ timeout: 45000 })
  await compile.click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Router', { timeout: 60000 })
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText('JavaScript VM (Tron)')
}

for (const variant of ['hex-control', 'base58', 'tron-hex', 'raw-address']) {
  test('Recorder public address-reference identity ' + variant, { tag: '@gate' }, async ({ page }, info) => {
    const errors: string[] = []
    const observation: any = { variant, stage: 'preparing', evidenceLayer: 'actual public UI and local TVM; no private Recorder calls', errors }
    const persist = () => fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify(observation, null, 2))
    page.on('pageerror', error => errors.push(String(error)))
    const version = async () => {
      const response = await page.request.get('/ver.txt')
      return { status: response.status(), text: (await response.text()).trim().slice(0, 100) }
    }
    observation.versionBefore = await version()
    try {
      await compileVM(page)
      const contracts = page.locator('#runTabView select[class^="contractNames"]')
      await contracts.selectOption('Target')
      await page.getByRole('button', { name: 'Deploy', exact: true }).click()
      await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
      const oldTarget = page.locator('.instance').nth(0)
      await expect(oldTarget).toContainText('Target at')
      const originalHex = String(await oldTarget.getAttribute('id')).replace(/^instance/, '')
      expect(originalHex).toMatch(/^0x[\da-fA-F]{40}$/)
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      await oldTarget.locator('[data-id="copyToClipboardCopyIcon"]').first().click()
      const copiedBase58 = await page.evaluate(() => navigator.clipboard.readText())
      expect(copiedBase58).toMatch(/^T[1-9A-HJ-NP-Za-km-z]{33}$/)
      observation.originalTarget = { hex: originalHex, copiedBase58 }
      observation.argument = variant === 'raw-address' ? 'raw:0x' + originalHex.slice(2).padStart(64, '0') : variant === 'hex-control' ? originalHex : variant === 'base58' ? copiedBase58 : '41' + originalHex.slice(2).toUpperCase()
      await contracts.selectOption('Router')
      await page.locator('#runTabView input[title="address targetAddress"]').fill(observation.argument)
      await page.getByRole('button', { name: 'Deploy', exact: true }).click()
      await expect(page.locator('.instance')).toHaveCount(2)
      const oldRouter = page.locator('.instance').nth(1)
      await expect(oldRouter).toContainText('Router at')
      observation.originalRouterTarget = await readValue(oldRouter, 'target')
      expect(observation.originalRouterTarget).toContain(copiedBase58)

      // Source inspection confirms recording is automatic in the public UI:
      // only Save Transactions and Replay current JSON file exist, not a
      // start/stop-recording button. Do not invent or call a private toggle.
      const card = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
      const save = card.locator('button.savetransaction')
      if (!await save.isVisible()) await card.locator('i[class*="arrow"]').first().click()
      await expect(save).toBeVisible()
      await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('2')
      await save.click()
      await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText('Save transaction recording')
      await page.getByRole('textbox', { name: 'Save transaction recording', exact: true }).fill('/' + scenarioPath)
      await page.locator('#modal-footer-ok').click()
      await expect(page.getByRole('textbox', { name: 'Code editor: ' + scenarioPath, exact: true })).toBeVisible()
      await expect.poll(() => readSavedFile(page, scenarioPath)).not.toBe('')
      const saved = await readSavedFile(page, scenarioPath)
      fs.writeFileSync(info.outputPath('actual-scenario.json'), saved)
      const scenario = JSON.parse(saved)
      expect(scenario.transactions).toHaveLength(2)
      if (variant === 'raw-address') {
        expect(scenario.transactions[1].record.parameters).toEqual([`created{${scenario.transactions[0].timestamp}}`])
        expect(scenario.transactions[1].record.rawConstructorArgs).toBeUndefined()
      }
      observation.savedTransactions = scenario.transactions
      observation.stage = 'real producer saved; ready for actual replay consumer'
      persist()
      await page.screenshot({ path: info.outputPath('saved-scenario.png') })
      // Keep the original instances and chain state: the new Router must refer
      // to the new replayed Target, not silently reuse the prior deployment.
      const replay = card.locator('button.runtransaction')
      await expect(replay).toBeEnabled()
      await replay.click()
      await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(2, { timeout: 30000 })
      await expect(page.locator('.instance')).toHaveCount(4)
      const newTarget = page.locator('.instance').nth(2)
      const newRouter = page.locator('.instance').nth(3)
      await expect(newTarget).toContainText('Target at')
      await expect(newRouter).toContainText('Router at')
      observation.newTargetHex = String(await newTarget.getAttribute('id')).replace(/^instance/, '')
      expect(observation.newTargetHex).not.toBe(originalHex)
      const targets = page.locator('[data-id="recorderAddressBookEntry"]').filter({ hasText: 'Target' })
      await expect(targets).toHaveCount(2)
      observation.newTargetBase58 = (await targets.last().locator('[data-id="recorderAddressBookAddress"]').innerText()).trim()
      expect(observation.newTargetBase58).toMatch(base58Pattern)
      observation.replayedRouterTarget = await readValue(newRouter, 'target')
      observation.stage = 'real replay completed; executing forward consumer'
      persist()
      await newRouter.locator('input[title="uint256 nextValue"]').fill('73')
      await newRouter.getByRole('button', { name: 'forward', exact: true }).click()
      await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toContainText('Router.forward')
      await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
      observation.oldTargetValue = await readValue(oldTarget, 'value')
      observation.newTargetValue = await readValue(newTarget, 'value')
      observation.stage = 'consumer readback complete'
      persist()
      await page.screenshot({ path: info.outputPath('consumer-readback.png') })
      // Keep all independent consumer evidence before marking the business
      // oracle red. Equivalent address spellings are one identity invariant.
      expect.soft(observation.replayedRouterTarget, 'Replayed Router must point at the new Target').toContain(observation.newTargetBase58)
      expect.soft(observation.oldTargetValue, 'Forward must leave the original Target untouched').toMatch(/uint256:\s*0(?:\D|$)/)
      expect.soft(observation.newTargetValue, 'Forward must write to the replayed Target').toMatch(/uint256:\s*73(?:\D|$)/)
    } finally {
      observation.versionAfter = await version().catch(error => ({ error: String(error) }))
      observation.visibleJournal = await page.locator('#journal').innerText().catch(() => '')
      persist()
    }
  })
}
