import { test, expect } from '@playwright/test'
import { gotoHome, dismissAnalyticsConsent } from './helpers'
import fs from 'node:fs/promises'
import { MOCK_FULLNODE, SUCCESS_TX, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const gateway = 'https://qa250-task-recovery.invalid'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
for (const mode of ['retry', 'unrelated-read', 'runtime-unavailable', 'runtime-stopped']) {
  test(`QA250 #61 task status after expired pre-sign approval: ${mode}`, async ({ page }, info) => {
    test.setTimeout(90000)
    await page.addInitScript({ content: MOCK_FULLNODE })
    await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await gotoHome(page)
    await compileStorageOnInjected(page)
    await page.evaluate(hash => {
      const w = window as any
      w.__fullNodeStatusFixture.release(hash, 'SUCCESS')
      w.tronWeb.transactionBuilder.deployConstantContract = async () => ({ result: { result: true }, energy_required: 123 })
      w.tronWeb.trx.getAccountResources = async () => ({ EnergyLimit: 10000, EnergyUsed: 0 })
      w.tronWeb.trx.getAccount = async () => ({ balance: 1000000000 })
    }, SUCCESS_TX)
    const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-no-paid-key')
    await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
    await page.locator('[data-id="aiStreamingToggle"]').uncheck()
    await verifySyntheticToolCapabilities(page, gateway)
    let recoveredLoad = false
    let chunkFailures = 0
    let releaseChunk = () => {}
    const heldChunk = new Promise<void>(resolve => { releaseChunk = resolve })
    let chunkRequested = false
    if (mode === 'runtime-stopped') await page.route(/ai-tool-step\.[0-9a-f]+\.js$/, async route => { chunkRequested = true; await heldChunk; await route.continue().catch(() => {}) })
    if (mode === 'runtime-unavailable') await page.route(/ai-tool-step\.[0-9a-f]+\.js$/, route => { chunkFailures++; return route.abort() })
    let turn = 0
    const results: any[] = []
    await page.route(gateway + '/**', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      const body = route.request().postDataJSON()
      const latest = [...(body.messages || [])].reverse().find(message => Array.isArray(message.content) && message.content.some(block => block.type === 'tool_result'))
      if (latest) results.push(JSON.parse(latest.content.find(block => block.type === 'tool_result').content).result)
      const current = turn++
      const lastTool = mode === 'runtime-unavailable' ? 1 : 2
      const content = current < lastTool ? [{ type: 'tool_use', id: 'deploy-' + current, name: (current === 1 && mode === 'unrelated-read') || recoveredLoad ? 'get_environment' : 'deploy_contract', input: (current === 1 && mode === 'unrelated-read') || recoveredLoad ? {} : { contract_name: 'Storage', args: [] } }] : [{ type: 'text', text: 'QA250-RECOVERY-DONE' }]
      return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content, stop_reason: current < lastTool ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
    })
    await page.locator('.textarea-wrapper textarea').fill('Deploy Storage on Nile using deploy_contract only. Ask for explicit approval.')
    await page.locator('[data-id="aiSendButton"]').click()
    if (mode === 'runtime-stopped') {
      try {
        await expect.poll(() => chunkRequested).toBe(true)
        await page.locator('[data-id="aiStopButton"]').click()
        const timeline = page.locator('[data-id="aiTaskTimeline"]')
        if (await timeline.getAttribute('open') === null) await timeline.locator(':scope > summary').click()
        await expect(timeline.locator('details[data-task-status]').first()).toHaveAttribute('data-task-status', 'cancelled', { timeout: 5000 })
        await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
        const loaded = page.waitForResponse(/ai-tool-step\.[0-9a-f]+\.js$/)
        releaseChunk(); await loaded
        await expect(page.locator('.ant-modal-confirm:visible')).toHaveCount(0)
        expect(await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, sends: (window as any).__fullNodeStatusFixture.broadcasts }))).toEqual({ signs: 0, sends: 0 })
        expect(turn).toBe(1)
        await expect(timeline.locator('details[data-task-status]').first()).toHaveAttribute('data-task-status', 'cancelled')
        await fs.writeFile(info.outputPath('cold-load-cancellation.json'), JSON.stringify({ chunkRequested, providerCalls: turn, signs: 0, sends: 0 }))
      } finally { releaseChunk() }
      return
    }
    if (mode === 'runtime-unavailable') {
      await expect(page.locator('.chat-content-wrapper')).toContainText('QA250-RECOVERY-DONE', { timeout: 20000 })
      expect(chunkFailures).toBe(1)
      expect(results).toHaveLength(1)
      expect(results[0].code).toBe('INTERNAL_ERROR')
      expect(results[0].summary).toContain('No tool was executed')
      await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
      await expect(page.locator('.ant-modal-confirm:visible')).toHaveCount(0)
      const timeline = page.locator('[data-id="aiTaskTimeline"]')
      if (await timeline.getAttribute('open') === null) await timeline.locator(':scope > summary').click()
      await expect(timeline.locator('details[data-task-status]').first()).toHaveAttribute('data-task-status', 'failed')
      const failed = results[0]
      recoveredLoad = true; turn = 0; results.length = 0
      await page.unroute(/ai-tool-step\.[0-9a-f]+\.js$/)
      await page.locator('.textarea-wrapper textarea').fill('Retry only the read-only get_environment tool now; do not deploy.')
      await page.locator('[data-id="aiSendButton"]').click()
      await expect.poll(() => results.length).toBe(1)
      expect(results[0].ok).toBe(true)
      await expect(timeline.locator('details[data-task-status]').first()).toHaveAttribute('data-task-status', 'succeeded')
      expect(await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, sends: (window as any).__fullNodeStatusFixture.broadcasts }))).toEqual({ signs: 0, sends: 0 })
      await fs.writeFile(info.outputPath('chunk-failure-recovery.json'), JSON.stringify({ failed, recovered: results[0], chunkFailures }, null, 2))
      return
    }
    const modal = page.locator('.ant-modal-confirm:visible:not(.ant-zoom-leave)').filter({ hasText: 'AI wants to DEPLOY Storage' })
    await expect(modal).toBeVisible({ timeout: 30000 })
    await expect(modal).toContainText('Estimate validity')
    await page.clock.install()
    await page.clock.fastForward(40000)
    await modal.locator('.ant-btn-primary').click()
    await expect.poll(() => results.length).toBe(1)
    expect(results[0].code).toBe('NOT_READY')
    expect(results[0].uncertainty).toBeFalsy()
    expect(await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, sends: (window as any).__fullNodeStatusFixture.broadcasts }))).toEqual({ signs: 0, sends: 0 })
    if (mode === 'retry') {
      await expect(modal).toBeVisible()
      await modal.locator('.ant-btn-primary').click()
    }
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA250-RECOVERY-DONE', { timeout: 20000 })
    const wallet = await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, sends: (window as any).__fullNodeStatusFixture.broadcasts }))
    expect(results).toHaveLength(2)
    expect(results[1].ok).toBe(true)
    expect(wallet).toEqual(mode === 'retry' ? { signs: 1, sends: 1 } : { signs: 0, sends: 0 })
    expect(turn).toBe(3)
    await fs.writeFile(info.outputPath('tool-results-and-wallet-counts.json'), JSON.stringify({ results, wallet }, null, 2))
    const timeline = page.locator('[data-id="aiTaskTimeline"]')
    if (await timeline.getAttribute('open') === null) await timeline.locator(':scope > summary').click()
    const task = timeline.locator('details[data-task-status]').first()
    await expect(task).toHaveAttribute('data-task-status', mode === 'retry' ? 'succeeded' : 'waiting_for_user')
    if (await task.getAttribute('open') === null) await task.locator(':scope > summary').click()
    await expect(task.locator('ol > li')).toHaveCount(2)
    await expect(task.locator('ol > li').first()).toContainText('Waiting for input')
    await expect(task.locator('ol > li').last()).toContainText('Succeeded')
    await page.screenshot({ path: info.outputPath('task-recovery.png'), fullPage: true })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await dismissAnalyticsConsent(page)
    if (await settings.getAttribute('aria-expanded') === 'true') await settings.click()
    if (await timeline.getAttribute('open') === null) await timeline.locator(':scope > summary').click()
    await expect(timeline.locator('details[data-task-status]').first()).toHaveAttribute('data-task-status', mode === 'retry' ? 'succeeded' : 'waiting_for_user')
  })
}
