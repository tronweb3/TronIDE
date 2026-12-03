import { test, expect, Route } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile } from './helpers'

const address = 'TEwY6oE1BFCg3JsdTVoRrxx4gVLQgZxUHG'
const source = 'pragma solidity ^0.8.0; contract Probe78 { function value() external pure returns(uint) { return 78; } }'
const gateway = 'https://qa78-provider.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
for (const mode of ['exact', 'mismatch', 'node failure', 'unknown target', 'cleared address']) {
  test(`QA250 #78 ${mode} preserves AI outcome and refreshes the open verification history`, async ({ page }, info) => {
    test.setTimeout(120000)
    let chain = '0x'; let reads = 0; let recovered = false; let turns = 0
    let held: Route | undefined
    const results: any[] = []; const requests: any[] = []
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await page.route('https://nile.trongrid.io/jsonrpc', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      reads++
      if (mode === 'cleared address') { held = route; return }
      const id = route.request().postDataJSON().id
      return route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify(mode === 'node failure' && !recovered ? { jsonrpc: '2.0', id, error: { code: -32000, message: 'QA78 node unavailable' } } : { jsonrpc: '2.0', id, result: mode === 'mismatch' ? '0x60006000' : chain }) })
    })
    await page.route(gateway + '/**', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      const request = route.request().postDataJSON(); requests.push(request)
      const resultMessage = [...(request.messages || [])].reverse().find(message => Array.isArray(message.content) && message.content.some(block => block.type === 'tool_result'))
      if (turns % 2 === 1 && resultMessage) results.push(JSON.parse(resultMessage.content.find(block => block.type === 'tool_result').content).result)
      const tool = turns++ % 2 === 0
      return route.fulfill({
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'qa78-' + turns,
          type: 'message',
          role: 'assistant',
          model: request.model,
          stop_reason: tool ? 'tool_use' : 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 },
          content: tool ? [{ type: 'tool_use', id: 'check-' + turns, name: 'check_verification', input: { address, network: 'nile', contract_name: mode === 'unknown target' ? 'Missing78' : 'Probe78', source_file: 'Probe78.sol' } }] : [{ type: 'text', text: 'QA78-DONE-' + turns }]
        })
      })
    })
    await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Probe78.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await page.locator('[data-id="treeViewLitreeViewItemProbe78.sol"]').click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]'); await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Probe78')
    if (!await page.locator('#icon-panel div[plugin="contractVerification"]').count()) {
      await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentSearchInput"]')
      await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
    }
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
    await page.locator('[data-id="contractVerificationNetworkSelect"]').selectOption('nile')
    await page.locator('[data-id="contractVerificationAddressInput"]').fill(address)
    await page.locator('[data-id="contractVerificationGeneratePackage"]').click()
    const packageData = JSON.parse(await page.locator('[data-id="contractVerificationMetadataText"]').inputValue())
    chain = '0x' + packageData.runtimeBytecode
    const history = page.locator('[data-id="contractVerificationTaskHistoryEntry"]')
    await expect(history).toHaveCount(1); await expect(history).toHaveAttribute('data-status', 'pending')
    const storedBefore = await page.evaluate(() => localStorage.getItem('tronide.contractVerification.tasks.v1'))
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-not-a-key')
    // Default read-only model gate; no private plugin calls, capability state,
    // fabricated history or wallet. Only model and FullNode responses mocked.
    await page.locator('.textarea-wrapper textarea').fill('Check the compiled contract at the explicit Nile address.')
    await page.locator('.textarea-wrapper textarea').press('Enter')
    if (mode === 'cleared address') {
      await expect.poll(() => !!held).toBe(true)
      await page.locator('[data-id="contractVerificationAddressInput"]').fill('')
      await held!.fulfill({ headers, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: held!.request().postDataJSON().id, result: chain }) })
    }
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA78-DONE-2')
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    const failed = mode === 'unknown target' || mode === 'node failure' || mode === 'cleared address'
    expect(results).toHaveLength(1); expect(results[0].ok).toBe(!failed)
    const timeline = page.locator('[data-id="aiTaskTimeline"]')
    if (await timeline.getAttribute('open') === null) await timeline.locator(':scope > summary').click()
    const task = timeline.locator('details[data-task-status]').first()
    // NOT_READY is an unsuccessful tool result that the existing runtime keeps
    // resumable (waiting_for_user), not a successfully completed task.
    if (failed) expect(results[0].code).toBe('NOT_READY')
    await expect(task).toHaveAttribute('data-task-status', failed ? 'waiting_for_user' : 'succeeded')
    await expect(page.locator('[data-id="contractVerificationPlugin"]')).toBeVisible()
    if (mode === 'unknown target' || mode === 'cleared address') {
      expect(results[0].summary).toContain(mode === 'unknown target' ? 'No compiled contract matches' : 'Verification finished after')
      expect(reads).toBe(mode === 'unknown target' ? 0 : 1)
      expect(await page.evaluate(() => localStorage.getItem('tronide.contractVerification.tasks.v1'))).toBe(storedBefore)
      await expect(history).toHaveAttribute('data-status', 'pending')
    } else {
      const status = mode === 'exact' ? 'verified' : mode === 'mismatch' ? 'failed' : 'unknown'
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.contractVerification.tasks.v1') || '[]'))
      expect(stored).toHaveLength(1); expect(stored[0].status).toBe(status)
      await expect(history).toHaveAttribute('data-status', status)
      expect(reads).toBe(1)
      if (mode === 'node failure') {
        recovered = true
        await page.locator('.textarea-wrapper textarea').fill('Retry the same explicit verification after node recovery.')
        await page.locator('.textarea-wrapper textarea').press('Enter')
        await expect(page.locator('.chat-content-wrapper')).toContainText('QA78-DONE-4')
        expect(results).toHaveLength(2); expect(results[1].ok).toBe(true)
        await expect(history).toHaveCount(1); await expect(history).toHaveAttribute('data-status', 'verified'); expect(reads).toBe(2)
      }
    }
    expect(await readSavedFile(page, 'Probe78.sol')).toBe(source)
    await info.attach('verification-outcomes', { body: JSON.stringify({ mode, reads, results, packageRuntime: packageData.runtimeBytecode, storedBefore, history: await page.evaluate(() => localStorage.getItem('tronide.contractVerification.tasks.v1')), requests }), contentType: 'application/json' })
  })
}
