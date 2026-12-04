import fs from 'node:fs'
import { test, expect, Page, Locator } from '@playwright/test'
import { dismissWelcomeModal, ensureSidePanel, readSavedFile } from './helpers'

const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
contract TupleBox {
  struct Entry { uint256 amount; bool enabled; }
  uint256 public value;
  function setPlain(uint256 amount, bool enabled) external { value = enabled ? amount : 0; }
  function setTuple(Entry calldata entry) external { value = entry.enabled ? entry.amount : 0; }
}
contract RawBox {
  uint256 public value;
  constructor(uint256 initial) { value = initial; }
}
contract OutputBox {
  function zero() external pure returns (uint256) { return 0; }
  function falseValue() external pure returns (bool) { return false; }
  function nothing() external pure {}
  function emptyNumber() external pure returns (uint256) { assembly { return(0, 0) } }
  function emptyFlag() external pure returns (bool) { assembly { return(0, 0) } }
}`
test.setTimeout(150000)
test.use({ actionTimeout: 15000 })

async function compileVM (page: Page, name: string) {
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
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText(name, { timeout: 60000 })
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#selectExEnvOptions').selectOption({ label: 'JavaScript VM (Tron)' })
  await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText('JavaScript VM (Tron)')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption(name)
}

async function expand (instance: Locator) {
  const toggle = instance.locator('[data-id="universalDappUiTitleExpander"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}

async function readOutput (instance: Locator, name: string) {
  await expand(instance)
  const button = instance.getByRole('button', { name, exact: true })
  const result = button.locator('xpath=ancestor::div[./div[@data-contract-call-result]][1]').locator('[data-contract-call-result="read"]')
  await button.click()
  await expect(result.locator('[data-id="treeViewUl"]')).toHaveCount(1, { timeout: 10000 })
  return (await result.innerText()).trim()
}

async function saveRecording (page: Page, filename: string) {
  const card = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
  const save = card.locator('button.savetransaction')
  if (!await save.isVisible()) await card.locator('i[class*="arrow"]').first().click()
  await save.click()
  await page.getByRole('textbox', { name: 'Save transaction recording', exact: true }).fill('/' + filename)
  await page.locator('#modal-footer-ok').click()
  await expect(page.getByRole('textbox', { name: 'Code editor: ' + filename, exact: true })).toBeVisible()
  await expect.poll(() => readSavedFile(page, filename)).not.toBe('')
  return { card, saved: await readSavedFile(page, filename) }
}

async function replayAndObserve (page: Page, card: Locator) {
  await card.locator('button.runtransaction').click()
  const steps = page.locator('[data-id="recorderDeployFlowStep"]')
  await expect.poll(async () => {
    const states = await steps.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-status')))
    return states.length > 0 && (states.includes('failed') || states.every(state => state === 'success'))
  }, { timeout: 30000 }).toBe(true)
  const states = await steps.evaluateAll(nodes => nodes.map(node => ({ status: node.getAttribute('data-status'), text: node.textContent })))
  let dialog = ''
  if (await page.locator('#modal-footer-ok').isVisible()) {
    dialog = await page.locator('[data-id="modalDialogContainer"]').innerText()
    await page.locator('#modal-footer-ok').click()
  }
  return { states, dialog, instances: await page.locator('.instance').count() }
}

async function version (page: Page) {
  const response = await page.request.get('/ver.txt')
  return { status: response.status(), text: (await response.text()).trim().slice(0, 100) }
}

for (const family of ['tuple-function', 'raw-constructor']) {
  for (const variant of ['control', 'regression']) {
    test(family + ' public producer-consumer ' + variant, { tag: '@gate' }, async ({ page }, info) => {
      const observation: any = { family, variant, stage: 'preparing', errors: [] }
      const persist = () => fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify(observation, null, 2))
      page.on('pageerror', error => observation.errors.push(String(error)))
      observation.versionBefore = await version(page)
      try {
        const name = family === 'tuple-function' ? 'TupleBox' : 'RawBox'
        await compileVM(page, name)
        if (family === 'raw-constructor') {
          observation.argument = variant === 'control' ? '73' : 'raw:0x' + '49'.padStart(64, '0')
          await page.locator('#runTabView input[title="uint256 initial"]').fill(observation.argument)
        }
        await page.getByRole('button', { name: 'Deploy', exact: true }).click()
        await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
        const original = page.locator('.instance').first()
        await expand(original)
        if (family === 'tuple-function') {
          const plain = variant === 'control'
          const method = plain ? 'setPlain' : 'setTuple'
          observation.argument = plain ? '73,true' : '[73,true]'
          await original.locator('input[title="' + (plain ? 'uint256 amount, bool enabled' : 'tuple entry') + '"]').fill(observation.argument)
          await original.getByRole('button', { name: method, exact: true }).click()
          await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
        }
        observation.originalValue = await readOutput(original, 'value')
        expect(observation.originalValue).toMatch(/uint256:\s*73(?:\D|$)/)
        observation.stage = 'original consumer successful'
        const filename = family + '.json'
        const { card, saved } = await saveRecording(page, filename)
        fs.writeFileSync(info.outputPath('actual-scenario.json'), saved)
        observation.scenario = JSON.parse(saved)
        observation.stage = 'actual recording saved'
        persist()
        await page.screenshot({ path: info.outputPath('saved-scenario.png') })
        observation.replay = await replayAndObserve(page, card)
        if (observation.replay.instances > 1) observation.replay.value = await readOutput(page.locator('.instance').nth(1), 'value')
        observation.stage = 'actual replay consumer settled'
        persist()
        await page.screenshot({ path: info.outputPath('consumer-result.png') })
        expect.soft(observation.replay.states.every((step: any) => step.status === 'success'), 'all saved transactions should replay').toBe(true)
        expect.soft(observation.replay.instances, 'recorded deployment should recreate an instance').toBe(2)
        expect.soft(String(observation.replay.value ?? ''), 'replayed state must match original state').toMatch(/uint256:\s*73(?:\D|$)/)
      } finally {
        observation.versionAfter = await version(page).catch(error => ({ error: String(error) }))
        observation.journal = await page.locator('#journal').innerText().catch(() => '')
        persist()
      }
    })
  }
}

test('empty ABI output reports decoding failure while zero, false and void remain valid', { tag: '@gate' }, async ({ page }, info) => {
  const observation: any = { stage: 'preparing', errors: [], outputs: {} }
  const persist = () => fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify(observation, null, 2))
  page.on('pageerror', error => observation.errors.push(String(error)))
  observation.versionBefore = await version(page)
  try {
    await compileVM(page, 'OutputBox')
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect(page.locator('.instance')).toHaveCount(1, { timeout: 30000 })
    const instance = page.locator('.instance').first()
    for (const name of ['zero', 'falseValue', 'nothing', 'emptyNumber', 'emptyFlag']) observation.outputs[name] = await readOutput(instance, name)
    observation.stage = 'actual VM call consumers settled'
    persist()
    await page.screenshot({ path: info.outputPath('output-consumers.png') })
    expect(observation.outputs.zero, 'real ABI-encoded zero remains a valid normal result').toMatch(/uint256:\s*0(?:\D|$)/)
    expect(observation.outputs.falseValue).toMatch(/bool:\s*false(?:\D|$)/)
    expect(observation.outputs.nothing).toBe('')
    expect.soft(observation.outputs.emptyNumber, 'empty bytes are not an encoded zero').toContain('Failed to decode output:')
    expect.soft(observation.outputs.emptyFlag, 'empty bytes are not an encoded false').toContain('Failed to decode output:')
  } finally {
    observation.versionAfter = await version(page).catch(error => ({ error: String(error) }))
    observation.journal = await page.locator('#journal').innerText().catch(() => '')
    persist()
  }
})
