import { test, expect } from '@playwright/test'
import { toolResultSummary, readSavedFile } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'
import { deploy } from './fixtures/modular-r5-handoff'
import { TronWeb } from 'tronweb'
import fs from 'node:fs'

const gateway = 'https://qa232-interfaces.invalid'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

test('QA232 I-5 @gate: same-named compiled interfaces allow AI read/write and DApp generation without explicit ABI', async ({ page }, info) => {
  test.setTimeout(120000)
  // Only AI replies are synthetic. The compiler, VM, approvals and generated
  // files use public UI. Nile is a generated-project binding, not a live deploy.
  await deploy(page, {
    'A.sol': 'pragma solidity ^0.8.0; interface Shared { function value() external view returns(uint amount); function set(uint value) external; }',
    'B.sol': 'pragma solidity ^0.8.0; interface Shared { function value() external view returns(uint result); function set(uint newValue) external; }',
    'Main.sol': 'pragma solidity ^0.8.0; import {Shared as A} from "./A.sol"; import {Shared as B} from "./B.sol"; contract Actual { uint public value; function set(uint value_) external {value=value_;} }'
  }, 'Main.sol', 'Actual')
  // The deployment event intentionally collapses AI settings. Wait for that
  // public hand-off before opening them, rather than racing its late render.
  await expect(page.getByRole('region', { name: 'AI deployment next steps' })).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss deployment next steps' }).click()
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
  const options = await page.locator('#runTabView select[class^="contractNames"] option').allTextContents()
  expect(options.filter(name => /^Shared - /.test(name))).toHaveLength(2)
  const hex = (await page.locator('.instance').first().getAttribute('id'))!.replace(/^instance0x/, '')
  expect(hex).toMatch(/^[0-9a-fA-F]{40}$/)
  const address = TronWeb.address.fromHex('41' + hex)
  const common = { address, contract_name: 'Shared' }
  const plan = [
    { name: 'read_contract', input: { ...common, method: 'value()', args: [] } },
    { name: 'preflight_transaction', input: { ...common, operation: 'write', method: 'set(uint256)', args: ['42'] } },
    { name: 'write_contract', input: { ...common, method: 'set(uint256)', args: ['42'] } },
    { name: 'read_contract', input: { ...common, method: 'value()', args: [] } },
    { name: 'preview_dapp_project', input: { ...common, network: 'nile' } },
    { name: 'generate_dapp_project', input: { ...common, network: 'nile', dir: 'qa232-dapp' } },
    { name: 'inspect_dapp_project', input: { dir: 'qa232-dapp' } }
  ]
  const results: string[] = []; const advertised: string[][] = []; let next = 0
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const sent = route.request().postDataJSON()
    const message = [...(sent.messages || [])].reverse().find(item => Array.isArray(item.content) && item.content.some(block => block.type === 'tool_result'))
    const result = message?.content.find(block => block.type === 'tool_result')
    if (result) results.push(toolResultSummary(result.content))
    const step = plan[next++]
    advertised.push((sent.tools || []).map(tool => tool.name))
    fs.writeFileSync(info.outputPath('observations.json'), JSON.stringify({ address, options, plan, results, advertised }, null, 2))
    const content = step ? [{ type: 'tool_use', id: 'qa232-interface-' + next, name: step.name, input: step.input }] : [{ type: 'text', text: 'QA232-INTERFACE-DONE' }]
    await route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: 'qa232-message-' + next, type: 'message', role: 'assistant', model: sent.model, content, stop_reason: step ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-qa232-no-secret')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await verifySyntheticToolCapabilities(page, gateway)
  await page.locator('.textarea-wrapper textarea').fill('Use the compiled Shared interface to inspect and change the local VM contract, then generate its DApp project.')
  await page.locator('.textarea-wrapper textarea').press('Enter')
  const write = page.locator('.ant-modal-confirm').filter({ hasText: /send Shared\.set/ })
  await expect(write).toBeVisible({ timeout: 20000 }); await write.locator('.ant-btn-primary').click()
  const generate = page.locator('.ant-modal-confirm').filter({ hasText: 'AI wants to generate a TRON DApp project' })
  await expect(generate).toBeVisible({ timeout: 20000 }); await generate.locator('.ant-btn-primary').click()
  await expect(page.getByText('QA232-INTERFACE-DONE').first()).toBeVisible({ timeout: 30000 })
  expect(results).toHaveLength(plan.length)
  for (let index = 0; index < plan.length; index++) expect(advertised[index]).toContain(plan[index].name)
  expect(results[0]).toMatch(/Shared\.value.*\b0\b/)
  expect(results[1]).toContain('Preflight READY')
  expect(results[2]).toMatch(/Sent Shared\.set.*transaction 0x[0-9a-fA-F]{64}/)
  expect(results[3]).toMatch(/Shared\.value.*\b42\b/)
  expect(results[4]).toContain('value (read)')
  expect(results[4]).toContain('set (write)')
  expect(results[5]).toContain('Generated 6 local DApp files')
  expect(results[6]).toContain('DApp project VALID')
  const manifest = JSON.parse(await readSavedFile(page, 'qa232-dapp/dapp-manifest.json'))
  expect(manifest.contract.address).toBe(address)
  expect(manifest.contract.network).toBe('nile')
  expect(manifest.contract.abi.map(entry => entry.name).sort()).toEqual(['set', 'value'])
  for (const file of ['index.html', 'app.js', 'styles.css', 'preview.html', 'README.md']) expect((await readSavedFile(page, 'qa232-dapp/' + file)).length).toBeGreaterThan(0)
  fs.writeFileSync(info.outputPath('generated-manifest.json'), JSON.stringify(manifest, null, 2))
  await page.screenshot({ path: info.outputPath('equivalent-interface.png') })
})
