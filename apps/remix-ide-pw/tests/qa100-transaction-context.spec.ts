import { test, expect, Page } from '@playwright/test'
import { dismissWelcomeModal, toolResultSummary, useBuiltinCompiler } from './helpers'
import { ask, cors, GW, setKeyAndGateway, verifyMockToolCapability } from './fixtures/modular-r5-ai'
import { ACCOUNT, compileStorageOnInjected, MOCK_FULLNODE, SUCCESS_TX } from './fixtures/qa100-pending-wallet'

async function boot (page: Page) {
  await page.addInitScript(MOCK_FULLNODE)
  await page.goto('/')
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
  await compileStorageOnInjected(page)
  await expect(page.locator('#txorigin')).toHaveValue(ACCOUNT)
}

async function waitForBroadcast (page: Page) {
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
  await expect.poll(() => page.evaluate((id) => (window as any).__fullNodeStatusFixture.statusCalls(id), SUCCESS_TX)).toBeGreaterThan(0)
  await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveAttribute('data-status', 'pending')
}

async function switchToVM (page: Page) {
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
}

async function finishReceipt (page: Page) {
  await page.evaluate((id) => (window as any).__fullNodeStatusFixture.release(id, 'SUCCESS'), SUCCESS_TX)
  await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveAttribute('data-status', 'success', { timeout: 20_000 })
  const history = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]'))
  expect(history).toEqual(expect.arrayContaining([expect.objectContaining({ hash: SUCCESS_TX, provider: 'injected', status: 'success' })]))
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
}

async function mockDeployTask (page: Page) {
  const results: string[] = []
  await page.route(GW + '/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const body = route.request().postDataJSON()
    const message = [...(body.messages || [])].reverse().find((item: any) => item.content?.some?.((block: any) => block.type === 'tool_result'))
    const result = message?.content.find((block: any) => block.type === 'tool_result')
    if (result) results.push(toolResultSummary(result.content))
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'context-test', type: 'message', role: 'assistant', model: body.model,
        content: result
          ? [{ type: 'text', text: 'AI-DEPLOY-DONE' }]
          : [{ type: 'tool_use', id: 'deploy', name: 'deploy_contract', input: { contract_name: 'Storage', args: [] } }],
        stop_reason: result ? 'end_turn' : 'tool_use',
        usage: { input_tokens: 1, output_tokens: 1 }
      })
    })
  })
  return results
}

for (const scenario of ['same-context', 'switch-vm', 'switch-back']) {
  test(`EX-05: public AI deploy settles its original receipt (${scenario})`, async ({ page }) => {
    test.setTimeout(120_000)
    await boot(page)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(String(error)))
    await setKeyAndGateway(page)
    await verifyMockToolCapability(page)
    const results = await mockDeployTask(page)
    await ask(page, 'Deploy the compiled Storage contract on the selected Nile wallet. Synthetic provider only.')
    const confirmation = page.locator('.ant-modal-confirm')
    await expect(confirmation).toContainText('DEPLOY Storage')
    await confirmation.locator('.ant-btn-primary').click()
    await waitForBroadcast(page)
    if (scenario !== 'same-context') {
      await switchToVM(page)
      if (scenario === 'switch-back') {
        await page.locator('#selectExEnvOptions').selectOption('injected')
        await expect(page.locator('#txorigin')).toHaveValue(ACCOUNT)
      }
    }
    await finishReceipt(page)
    await expect(page.getByText('AI-DEPLOY-DONE').first()).toBeVisible()
    expect(results).toHaveLength(1)
    expect(results[0]).toMatch(/Deployed Storage at /)
    expect(errors).toEqual([])
    await expect(page.locator('.instance')).toHaveCount(scenario === 'same-context' ? 1 : 0)
  })
}

for (const changeContext of [false, true]) {
  test(`EX-05: manual deploy preserves receipt and context (${changeContext ? 'changed' : 'unchanged'})`, async ({ page }) => {
    test.setTimeout(120_000)
    await boot(page)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(String(error)))
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await waitForBroadcast(page)
    if (changeContext) await switchToVM(page)
    await finishReceipt(page)
    await expect(page.locator('.instance')).toHaveCount(changeContext ? 0 : 1)
    expect(errors).toEqual([])
  })
}

test('EX-05: provider switch before signature completion prevents broadcast', async ({ page }) => {
  test.setTimeout(120_000)
  await boot(page)
  await page.evaluate(() => { (window as any).__fullNodeStatusFixture.holdSign = true })
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(1)
  await switchToVM(page)
  await page.evaluate(() => (window as any).__fullNodeStatusFixture.finishSign())
  await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveAttribute('data-status', 'error')
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(0)
  await expect(page.locator('.instance')).toHaveCount(0)
})

test('EX-05: stale implementation receipt does not start a second proxy transaction', async ({ page }) => {
  test.setTimeout(120_000)
  const source = [
    '// SPDX-License-Identifier: MIT',
    'pragma solidity ^0.8.0;',
    'abstract contract UUPSUpgradeable { function upgradeTo(address) external {} }',
    'contract UpgradeTarget is UUPSUpgradeable { function initialize() external {} }'
  ].join('\n')
  await page.addInitScript(MOCK_FULLNODE)
  await page.goto(`/#code=${encodeURIComponent(Buffer.from(source).toString('base64'))}&deployProxy=true`)
  await dismissWelcomeModal(page)
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect(page.locator('#txorigin')).toHaveValue(ACCOUNT)
  await page.locator('#icon-panel div[plugin="solidity"]').click()
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('UpgradeTarget', { timeout: 60_000 })
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('UpgradeTarget')
  await expect(page.locator('[data-id="uupsDeployProxyToggle"]')).toBeChecked()
  await page.getByRole('button', { name: 'Deploy with Proxy', exact: true }).click()
  await page.getByRole('button', { name: 'Proceed', exact: true }).click()
  await waitForBroadcast(page)
  await switchToVM(page)
  await finishReceipt(page)
  await expect(page.locator('.instance')).toHaveCount(0)
  await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(1)
})
