import { test, expect } from '@playwright/test'
import { toolResultSummary } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'
import { deploy } from './fixtures/modular-r5-handoff'
import fs from 'node:fs'

const gateway = 'https://qa232-energy.invalid'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

for (const operation of ['write', 'deploy']) {
  test(`QA232 I-6 @gate: optional energy chunk failure is advisory for ${operation} and retries without reload`, async ({ page }, info) => {
    test.setTimeout(120000)
    // Manual deployment also consults this advisory estimator. Keep it offline
    // through that setup and the first AI preflight, then restore the real
    // artifact. AI replies are synthetic; compiler, VM, approvals and reads
    // use public product paths in a new browser context.
    const chunkRequests: string[] = []
    await page.route(/\/ai-energy-estimates[^/]*\.js(?:\?|$)/, async route => {
      chunkRequests.push(route.request().url())
      if (chunkRequests.length <= 2) await route.abort('failed')
      else await route.continue()
    })
    await deploy(page)
    await expect(page.getByRole('region', { name: 'AI deployment next steps' })).toBeVisible()
    await page.getByRole('button', { name: 'Dismiss deployment next steps' }).click()
    const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
    expect(chunkRequests).toHaveLength(1)
    let address = (await page.locator('.instance').first().getAttribute('id'))!.replace(/^instance/, '')
    const input = operation === 'write'
      ? { contract_name: 'R5', address, method: 'set(uint256)', args: ['42'] }
      : { contract_name: 'R5', args: [] }
    const plan = [
      { name: 'preflight_transaction', input: { ...input, operation } },
      { name: 'preflight_transaction', input: { ...input, operation } },
      { name: 'read_contract', input: { contract_name: 'R5', address: '__ADDR__', method: 'value()', args: [] } },
      { name: operation === 'write' ? 'write_contract' : 'deploy_contract', input },
      { name: 'read_contract', input: { contract_name: 'R5', address: '__ADDR__', method: 'value()', args: [] } }
    ]
    const results: string[] = []; let next = 0
    const save = () => fs.writeFileSync(info.outputPath('observations.json'), JSON.stringify({ operation, chunkRequests, results, address }, null, 2))
    await page.route(gateway + '/**', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      const sent = route.request().postDataJSON()
      const message = [...(sent.messages || [])].reverse().find(item => Array.isArray(item.content) && item.content.some(block => block.type === 'tool_result'))
      const result = message?.content.find(block => block.type === 'tool_result')
      if (result) {
        const summary = toolResultSummary(result.content); results.push(summary)
        if (operation === 'deploy' && next === 4) address = summary.match(/at (0x[0-9a-fA-F]{40}|T[1-9A-HJ-NP-Za-km-z]{33})/)?.[1] || ''
      }
      save()
      const step = plan[next++]
      const content = step ? [{ type: 'tool_use', id: 'qa232-energy-' + next, name: step.name, input: JSON.parse(JSON.stringify(step.input).replace(/__ADDR__/g, address)) }] : [{ type: 'text', text: 'QA232-ENERGY-DONE' }]
      await route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: 'qa232-energy-message-' + next, type: 'message', role: 'assistant', model: sent.model, content, stop_reason: step ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
    })
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-qa232-no-secret')
    await verifySyntheticToolCapabilities(page, gateway)
    await page.locator('.textarea-wrapper textarea').fill('Preflight twice, inspect the local VM state, then request approval for the transaction and read its result.')
    await page.locator('.textarea-wrapper textarea').press('Enter')
    const approval = page.locator('.ant-modal-confirm').filter({ hasText: operation === 'write' ? 'send R5.set' : 'DEPLOY R5' })
    await expect(approval).toBeVisible({ timeout: 30000 })
    await expect(page.locator('.instance')).toHaveCount(1)
    expect(results).toHaveLength(3)
    expect(results[2]).toMatch(/R5\.value.*\b0\b/)
    await approval.locator('.ant-btn-primary').click()
    await expect(page.getByText('QA232-ENERGY-DONE').first()).toBeVisible({ timeout: 30000 })
    save()
    expect(results).toHaveLength(5)
    expect(results[0]).toContain('Preflight READY')
    expect(results[0]).toContain('Energy estimation could not be loaded.')
    expect(results[0]).not.toMatch(/TRANSACTION_INVALID|No estimator was run/)
    expect(results[1]).toContain('Preflight READY')
    expect(results[1]).toContain('JavaScript VM')
    expect(results[1]).not.toContain('could not be loaded')
    expect(chunkRequests).toHaveLength(3)
    expect(chunkRequests[1]).toBe(chunkRequests[0])
    expect(chunkRequests[2]).toBe(chunkRequests[0])
    expect(results[3]).toMatch(operation === 'write' ? /Sent R5\.set.*transaction 0x[0-9a-fA-F]{64}/ : /Deployed R5 at /)
    expect(results[4]).toMatch(operation === 'write' ? /R5\.value.*\b42\b/ : /R5\.value.*\b0\b/)
    await expect(page.locator('.instance')).toHaveCount(operation === 'write' ? 1 : 2)
    await page.screenshot({ path: info.outputPath('energy-recovery.png') })
  })
}
