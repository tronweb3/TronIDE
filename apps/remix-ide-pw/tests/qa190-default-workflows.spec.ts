import { test, expect } from '@playwright/test'
import { deploy } from './fixtures/modular-r5-handoff'
import { ensureSidePanel, readSavedFile } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const gateway = 'https://qa190-workflows.invalid'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract Workflow {function answer() public pure returns(uint) {return 42;}}'
const address = 'TEwY6oE1BFCg3JsdTVoRrxx4gVLQgZxUHG'
for (const workflow of ['code-test', 'verification', 'tronbox']) test(`QA190 default non-Git Home workflow completes: ${workflow}`, { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(180000)
  let chain = '0x'
  await page.route('**/nile.trongrid.io/jsonrpc', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: route.request().postDataJSON().id, result: chain }) }))
  await deploy(page, { 'Workflow.sol': source }, 'Workflow.sol', 'Workflow')
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const root = '.workspaces/default_workspace'
    if (!fs.existsSync(root + '/tests')) fs.mkdirSync(root + '/tests')
    fs.writeFileSync(root + '/tests/workflow_test.sol', 'pragma solidity ^0.8.0; import "remix_tests.sol"; import "../Workflow.sol"; contract WorkflowTest {function check() public { Workflow w = new Workflow(); Assert.equal(w.answer(), uint(42), "answer");}}')
  })
  if (workflow === 'verification') {
    if (!await page.locator('#icon-panel div[plugin="contractVerification"]').count()) {
      await page.locator('#icon-panel div[plugin="pluginManager"]').click()
      await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
    }
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationGeneratePackage"]')
    await page.locator('[data-id="contractVerificationNetworkSelect"]').selectOption('nile')
    await page.locator('[data-id="contractVerificationAddressInput"]').fill(address)
    await page.locator('[data-id="contractVerificationGeneratePackage"]').click()
    chain = '0x' + JSON.parse(await page.locator('[data-id="contractVerificationMetadataText"]').inputValue()).runtimeBytecode
  }
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (!await settings.isVisible()) await page.getByRole('button', { name: 'Toggle AI Panel', exact: true }).click()
  if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-no-paid-model')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await verifySyntheticToolCapabilities(page, gateway)
  const plans: Record<string, any[]> = {
    'code-test': [{ name: 'read_file', input: { path: 'Workflow.sol' } }, { name: 'create_file', input: { path: 'Workflow.sol', content: source + '\n// approved workflow edit' } }, { name: 'git_diff', input: {} }, { name: 'compile_contract', input: { path: 'Workflow.sol' } }, { name: 'run_tests', input: { path: 'tests/workflow_test.sol' } }],
    verification: [{ name: 'read_file', input: { path: 'Workflow.sol' } }, { name: 'compile_contract', input: { path: 'Workflow.sol' } }, { name: 'check_verification', input: { address, network: 'nile' } }, { name: 'prepare_verification', input: { address, network: 'nile' } }, { name: 'git_diff', input: {} }],
    tronbox: [{ name: 'get_environment', input: {} }, { name: 'save_recording', input: {} }, { name: 'replay_recording', input: {} }, { name: 'export_tronbox', input: {} }, { name: 'git_diff', input: {} }]
  }
  let turn = 0
  const bodies: any[] = []
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    bodies.push(route.request().postDataJSON())
    const step = plans[workflow][turn++]
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: 'wf-' + turn, type: 'message', role: 'assistant', content: step ? [{ type: 'tool_use', id: 'step-' + turn, ...step }] : [{ type: 'text', text: 'QA190-DONE' }], stop_reason: step ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  try {
    await page.locator('.homeIcon[role="button"]').click()
    const card = { 'code-test': 'landingAiTaskCodeTest', verification: 'landingAiTaskVerification', tronbox: 'landingAiTaskTronBox' }[workflow]
    await page.locator(`[data-id="${card}"]`).click()
    // Each approval is tied to its expected title. Never race an outgoing modal's
    // closing animation or approve an unexpected action from a changed plan.
    const titles: Record<string, RegExp[]> = {
      'code-test': [/^\[R1\] Overwrite Workflow\.sol\?$/],
      verification: [/^\[R1\] AI wants to save verification metadata to /],
      tronbox: [/^\[R1\] AI wants to save the recording to /, /^\[R3\] AI wants to REPLAY /, /^\[R1\] AI wants to export a TronBox project to /]
    }
    for (const title of titles[workflow]) {
      const modal = page.locator('.ant-modal-confirm').filter({ has: page.locator('.ant-modal-confirm-title').filter({ hasText: title }) })
      await expect(modal).toBeVisible({ timeout: 30000 })
      await modal.locator('.ant-btn-primary').click()
      await expect(modal).toBeHidden()
    }
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA190-DONE')
    const timeline = page.locator('[data-id="aiTaskTimeline"]')
    if (await timeline.getAttribute('open') === null) await page.locator('[data-id="aiTaskHistoryToggle"]').click()
    await expect(page.locator('[data-id="aiTaskResultCard"]').first()).toHaveAttribute('data-workflow-status', 'completed')
    expect(JSON.stringify(bodies)).toContain('Git is not initialized')
    if (workflow === 'code-test') expect(await readSavedFile(page, 'Workflow.sol')).toContain('approved workflow edit')
    if (workflow === 'verification') {
      const result = JSON.stringify(bodies)
      expect(result).toContain('Verified locally:')
      expect(result).toContain('Verification package ready')
    }
    expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('.workspaces/default_workspace/.git'))).toBe(false)
  } finally {
    await info.attach('synthetic-plan-requests', { body: JSON.stringify(bodies), contentType: 'application/json' })
  }
})
