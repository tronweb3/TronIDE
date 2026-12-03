import { test, expect } from '@playwright/test'
import { gotoHome, dismissWelcomeModal, ensureSidePanel, ensureFilePanel, useBuiltinCompiler, readSavedFile, toolResultSummary } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'
import { createWorkspaceBundle } from '../../../libs/remix-code-reader/src/services/tron-workspace-bundle'
import fs from 'node:fs'

const gateway = 'https://qa232-deploy-source.invalid'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

test('QA232 I-7 @gate: duplicate names are discoverable and explicit source approvals deploy the correct VM bytecode', async ({ page }, info) => {
  test.setTimeout(120000)
  const files = {
    'v1/Pool.sol': 'pragma solidity ^0.8.0; contract Pool { uint public value=17; }',
    'v2/Pool.sol': 'pragma solidity ^0.8.0; contract Pool { uint public value=29; }',
    'Entry.sol': 'pragma solidity ^0.8.0; import {Pool as A} from "./v1/Pool.sol"; import {Pool as B} from "./v2/Pool.sol";'
  }
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-id="landingWorkspaceBundleImport"]').click()
  await (await chooser).setFiles({ name: 'same-named-contracts.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(createWorkspaceBundle({ workspaceName: 'qa232-deploy-source', files }))) })
  await expect(page.locator('[data-id="landingWorkspaceBundlePreview"]')).toBeVisible()
  await page.locator('#modal-footer-ok').click()
  for (const [name, content] of Object.entries(files)) await expect.poll(() => readSavedFile(page, name)).toBe(content)
  await ensureFilePanel(page)
  await page.locator('[data-id="treeViewLitreeViewItemEntry.sol"]').click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toBeVisible({ timeout: 30000 })
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  const plan = [
    { name: 'compile_contract', input: { path: 'Entry.sol' } },
    { name: 'list_deployable_contracts', input: {} },
    { name: 'preflight_transaction', input: { operation: 'deploy', contract_name: 'Pool' } },
    { name: 'deploy_contract', input: { contract_name: 'Pool' } },
    { name: 'preflight_transaction', input: { operation: 'deploy', contract_name: 'Pool', source_file: 'v1/Pool.sol' } },
    { name: 'deploy_contract', input: { contract_name: 'Pool', source_file: 'v1/Pool.sol' } },
    { name: 'read_contract', input: { address: '__ADDR__', contract_name: 'Pool', method: 'value()', args: [] } },
    { name: 'deploy_contract', input: { contract_name: 'Pool', source_file: 'v2/Pool.sol' } },
    { name: 'read_contract', input: { address: '__ADDR__', contract_name: 'Pool', method: 'value()', args: [] } }
  ]
  const results: string[] = []; const approvals: string[] = []; let address = ''; let next = 0
  const save = () => fs.writeFileSync(info.outputPath('observations.json'), JSON.stringify({ plan, results, approvals, address }, null, 2))
  // Only the AI response transport is synthetic. Actual compile tool, public
  // lists, preflight, approvals, VM deployment and state reads run end to end.
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const sent = route.request().postDataJSON()
    const message = [...(sent.messages || [])].reverse().find(item => Array.isArray(item.content) && item.content.some(block => block.type === 'tool_result'))
    const result = message?.content.find(block => block.type === 'tool_result')
    if (result) {
      const summary = toolResultSummary(result.content); results.push(summary)
      if ([6, 8].includes(next)) address = summary.match(/at (0x[0-9a-fA-F]{40}|T[1-9A-HJ-NP-Za-km-z]{33})/)?.[1] || ''
    }
    save()
    const step = plan[next++]
    const content = step ? [{ type: 'tool_use', id: 'qa232-source-' + next, name: step.name, input: JSON.parse(JSON.stringify(step.input).replace(/__ADDR__/g, address)) }] : [{ type: 'text', text: 'QA232-DEPLOY-SOURCE-DONE' }]
    await route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: 'qa232-source-message-' + next, type: 'message', role: 'assistant', model: sent.model, content, stop_reason: step ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  // The AI panel may finish loading its first-visit dialog after compilation.
  await dismissWelcomeModal(page)
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-qa232-no-secret')
  await verifySyntheticToolCapabilities(page, gateway)
  await page.locator('.textarea-wrapper textarea').fill('Compile and list the two Pool contracts, inspect ambiguous requests without sending, then request approval to deploy each exact source and read its distinct value.')
  await page.locator('.textarea-wrapper textarea').press('Enter')
  const approvalsForPool = page.locator('.ant-modal-confirm').filter({ hasText: 'DEPLOY Pool' })
  const approval = approvalsForPool.filter({ hasText: 'Source file: v1/Pool.sol' })
  await expect(approval).toBeVisible({ timeout: 30000 })
  expect(results).toHaveLength(5)
  await expect(page.locator('.instance')).toHaveCount(0)
  for (const index of [0, 1, 2, 3]) for (const source of ['v1/Pool.sol', 'v2/Pool.sol']) expect(results[index]).toContain(source)
  for (const index of [0, 1]) for (const source of ['v1/Pool.sol', 'v2/Pool.sol']) expect(results[index]).toContain(`Pool (${source})`)
  expect(results[2]).toContain('Preflight BLOCKED')
  expect(results[3]).toContain('Deployment blocked by preflight')
  expect(results[4]).toContain('Preflight READY')
  await expect(approval.locator('[data-id="ai-tool-approval-body"]')).toContainText('Source file: v1/Pool.sol')
  approvals.push(await approval.innerText()); save()
  await approval.locator('.ant-btn-primary').click()
  const secondApproval = approvalsForPool.filter({ hasText: 'Source file: v2/Pool.sol' })
  await expect(secondApproval).toBeVisible({ timeout: 30000 })
  expect(results[6]).toMatch(/Pool\.value.*\b17\b/)
  approvals.push(await secondApproval.innerText()); save()
  await secondApproval.locator('.ant-btn-primary').click()
  await expect(page.getByText('QA232-DEPLOY-SOURCE-DONE').first()).toBeVisible({ timeout: 30000 })
  expect(results).toHaveLength(9)
  expect(results[5]).toContain('Deployed Pool at ')
  expect(results[7]).toContain('Deployed Pool at ')
  expect(results[8]).toMatch(/Pool\.value.*\b29\b/)
  await expect(page.locator('.instance')).toHaveCount(2)
  save()
  await page.screenshot({ path: info.outputPath('source-bound-deployments.png') })
})
