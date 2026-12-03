import { test, expect } from '@playwright/test'
import { gotoHome, toolResultSummary, useBuiltinCompiler, ensureSidePanel, ensureFilePanel, readSavedFile } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'
import fs from 'node:fs'
import { deploy } from './fixtures/modular-r5-handoff'

const gateway = 'https://qa232-abi.invalid'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

// The AI transport is synthetic and capability detection is explicitly run
// through Settings. All compilation, approvals, VM transactions and readback
// use the actual application; no wallet, provider override or plugin calls.
for (const duplicate of [false, true]) {
  test(`QA232 I-4 @gate: explicit ABI with omitted inputs${duplicate ? ' and repeated signatures' : ''} works through AI preflight/write/read`, async ({ page }, info) => {
    test.setTimeout(120000)
    const retrieve = { type: 'function', name: 'retrieve', stateMutability: 'view', outputs: [{ type: 'uint256' }] }
    const store = { type: 'function', name: 'store', inputs: [{ type: 'uint256', name: 'value' }], outputs: [], stateMutability: 'nonpayable' }
    const abi = [retrieve, store, ...(duplicate ? [{ ...retrieve, inputs: [] }, { ...store, inputs: [{ type: 'uint256', name: 'renamedValue' }] }] : [])]
    const common = { address: '__ADDR__', contract_name: 'ExplicitABI', abi }
    const plan = [
      { name: 'deploy_contract', input: { contract_name: 'Storage', args: [] } },
      { name: 'read_contract', input: { ...common, method: 'retrieve()', args: [] } },
      { name: 'preflight_transaction', input: { ...common, operation: 'write', method: 'store(uint256)', args: ['42'] } },
      { name: 'write_contract', input: { ...common, method: 'store(uint256)', args: ['42'] } },
      { name: 'read_contract', input: { ...common, method: 'retrieve()', args: [] } }
    ]
    const results: string[] = []
    let deployed = ''; let next = 0
    await page.route(gateway + '/**', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      const sent = route.request().postDataJSON()
      const message = [...(sent.messages || [])].reverse().find(item => Array.isArray(item.content) && item.content.some(block => block.type === 'tool_result'))
      const result = message?.content.find(block => block.type === 'tool_result')
      if (result) {
        const summary = toolResultSummary(result.content)
        results.push(summary)
        if (next === 1) deployed = summary.match(/at (0x[0-9a-fA-F]{40}|T[1-9A-HJ-NP-Za-km-z]{33})/)?.[1] || ''
        fs.writeFileSync(info.outputPath('tool-results.json'), JSON.stringify({ abi, deployed, results }, null, 2))
      }
      const step = plan[next++]
      const content = step ? [{ type: 'tool_use', id: 'qa232-' + next, name: step.name, input: JSON.parse(JSON.stringify(step.input).replace(/__ADDR__/g, deployed)) }] : [{ type: 'text', text: 'QA232-ABI-DONE' }]
      await route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: 'qa232-msg-' + next, type: 'message', role: 'assistant', model: sent.model, content, stop_reason: step ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
    })
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await gotoHome(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'QA232ABI.sol', mimeType: 'text/plain', buffer: Buffer.from('pragma solidity ^0.8.0; contract Storage { uint internal number; function store(uint value) public { number = value; } function retrieve() public view returns(uint) { return number; } }') })
    await page.locator('[data-id="treeViewLitreeViewItemQA232ABI.sol"]').click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
    await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 30000 })
    await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
    const vm = await page.locator('#selectExEnvOptions option').evaluateAll(options => options.find(option => /JavaScript VM/i.test(option.textContent || ''))?.getAttribute('value'))
    expect(vm).toBeTruthy()
    await page.locator('#selectExEnvOptions').selectOption(vm!)
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-qa232-no-secret')
    await verifySyntheticToolCapabilities(page, gateway)
    await page.locator('.textarea-wrapper textarea').fill('Deploy the test contract on the local VM, then inspect and change its state using this explicit ABI.')
    await page.locator('.textarea-wrapper textarea').press('Enter')
    const deploy = page.locator('.ant-modal-confirm').filter({ hasText: 'DEPLOY Storage' })
    await expect(deploy).toBeVisible({ timeout: 30000 }); await deploy.locator('.ant-btn-primary').click()
    const write = page.locator('.ant-modal-confirm').filter({ hasText: /send ExplicitABI\.store/ })
    await expect(write).toBeVisible({ timeout: 30000 }); await write.locator('.ant-btn-primary').click()
    await expect(page.getByText('QA232-ABI-DONE').first()).toBeVisible({ timeout: 30000 })
    fs.writeFileSync(info.outputPath('tool-results.json'), JSON.stringify({ abi, deployed, results }, null, 2))
    expect(results).toHaveLength(5)
    expect(results[0]).toContain('Deployed Storage at ')
    expect(results[1]).toMatch(/ExplicitABI\.retrieve.*\b0\b/)
    expect(results[2]).toContain('Preflight READY')
    expect(results[3]).toMatch(/Sent ExplicitABI\.store.*transaction 0x[0-9a-fA-F]{64}/)
    expect(results[4]).toMatch(/ExplicitABI\.retrieve.*\b42\b/)
    for (const result of results) expect(result).not.toMatch(/Cannot read properties|overloaded|INTERNAL_ERROR|Transaction blocked/)
    await page.screenshot({ path: info.outputPath('explicit-abi.png') })
  })
}
test('QA232 I-4 @gate: At Address ABI omitting inputs records and replays zero- and one-argument methods', async ({ page }, info) => {
  test.setTimeout(120000)
  await deploy(page, { 'QA232Recorder.sol': 'pragma solidity ^0.8.0; contract RecorderABI { uint public value; function bump() external {value++;} function set(uint v) external {value=v;} }' }, 'QA232Recorder.sol', 'RecorderABI')
  const address = (await page.locator('.instance').first().getAttribute('id'))!.replace(/^instance/, '')
  await page.locator('[data-id="deployAndRunClearInstances"]').click()
  await expect(page.locator('.instance')).toHaveCount(0)
  const abi = [
    { name: 'value', outputs: [{ type: 'uint256' }], type: 'function', stateMutability: 'view' },
    { name: 'bump', outputs: [], type: 'function', stateMutability: 'nonpayable' },
    { name: 'set', inputs: [{ type: 'uint256', name: 'v' }], outputs: [], type: 'function', stateMutability: 'nonpayable' }
  ]
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'QA232Recorder.abi', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(abi)) })
  async function attach () {
    await ensureFilePanel(page)
    await page.locator('[data-id="treeViewLitreeViewItemQA232Recorder.abi"]').click()
    await ensureSidePanel(page, 'udapp', '#runTabView')
    await page.locator('input.ataddressinput').fill(address)
    await page.locator('#runAndDeployAtAdressButton').click()
    await page.locator('#modal-footer-ok').click()
    const instance = page.locator('.instance').first()
    await expect(instance).toBeVisible()
    await instance.locator('[data-id="universalDappUiTitleExpander"]').click()
    return instance
  }
  let instance = await attach()
  await instance.getByRole('button', { name: 'bump', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
  await instance.locator('input[title="uint256 v"]').fill('42')
  await instance.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.locator('[title="The number of recorded transactions"]')).toHaveText('2')
  const recorder = page.locator('div[class*="cardContainer"]').filter({ hasText: 'Transactions recorded' })
  await recorder.locator('i[class*="arrow"]').first().click()
  await recorder.locator('button.savetransaction').click()
  await page.locator('#modal-footer-ok').click()
  await expect.poll(async () => {
    try { return JSON.parse(await readSavedFile(page, 'scenario.json')).transactions.length } catch { return 0 }
  }).toBe(2)
  const scenario = JSON.parse(await readSavedFile(page, 'scenario.json'))
  fs.writeFileSync(info.outputPath('recorded-no-inputs.json'), JSON.stringify(scenario, null, 2))
  expect(scenario.transactions.map(item => item.record.name)).toEqual(['bump', 'set'])
  const used = scenario.abis[scenario.transactions[0].record.abi]
  expect(used.find(item => item.name === 'bump').inputs).toBeUndefined()
  expect(used.find(item => item.name === 'value').inputs).toBeUndefined()
  // Change the existing VM state after saving. Replaying the saved two-step
  // scenario must restore 42, not merely render a successful replay toast.
  await instance.locator('input[title="uint256 v"]').locator('..').getByRole('button', { name: 'Expand parameters' }).click()
  await instance.locator('[data-id="multiParamManagerInputv"]').fill('7')
  await instance.getByRole('button', { name: 'transact', exact: true }).click()
  await instance.getByRole('button', { name: 'value', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('7')
  await page.locator('[data-id="deployAndRunClearInstances"]').click()
  await expect(page.locator('.instance')).toHaveCount(0)
  await recorder.locator('button.runtransaction').click()
  await expect(page.locator('[data-id="recorderDeployFlowStep"][data-status="success"]')).toHaveCount(2)
  instance = await attach()
  await instance.getByRole('button', { name: 'value', exact: true }).click()
  await expect(instance.locator('[data-contract-call-result="read"]')).toContainText('42')
  await page.screenshot({ path: info.outputPath('replayed-no-inputs.png') })
})
