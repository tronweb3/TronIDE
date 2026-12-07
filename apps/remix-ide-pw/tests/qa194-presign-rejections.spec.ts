import { test, expect } from '@playwright/test'
import { gotoHome } from './helpers'
import { MOCK_FULLNODE, SUCCESS_TX, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const gateway = 'https://qa194-presign.invalid'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
for (const mode of ['control', 'expired', 'network', 'account']) test(`QA194 approval rejects before signing without false uncertainty: ${mode}`, { tag: '@gate' }, async ({ page }, info) => {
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
  let turn = 0
  const results: any[] = []
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const body = route.request().postDataJSON()
    for (const message of body.messages || []) for (const block of Array.isArray(message.content) ? message.content : []) if (block.type === 'tool_result') results.push(JSON.parse(block.content).result)
    const content = turn++ === 0 ? [{ type: 'tool_use', id: 'deploy', name: 'deploy_contract', input: { contract_name: 'Storage', args: [] } }] : [{ type: 'text', text: 'QA194-DONE' }]
    return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content, stop_reason: turn === 1 ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  await page.locator('.textarea-wrapper textarea').fill('Deploy Storage on Nile using deploy_contract only. Ask for explicit approval.')
  await page.locator('[data-id="aiSendButton"]').click()
  const modal = page.locator('.ant-modal-confirm:visible').filter({ hasText: 'AI wants to DEPLOY Storage' })
  await expect(modal).toBeVisible({ timeout: 30000 })
  if (mode === 'expired') {
    await expect(modal).toContainText('Estimate validity')
    await page.clock.install()
    await page.clock.fastForward(40000)
  } else if (mode === 'network') {
    await page.evaluate(() => {
      const w = window as any
      w.tronWeb.fullNode.host = 'https://api.shasta.trongrid.io'
      w.tronWeb.trx.getBlock = async () => ({ blockID: '0000000000000000de1aa88295e1fcf982742f773e0419c5a9c134c994a9059e', block_header: { raw_data: {} } })
    })
  } else if (mode === 'account') {
    await page.evaluate(() => { (window as any).tronWeb.defaultAddress.base58 = 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN' })
  }
  await modal.locator('.ant-btn-primary').click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA194-DONE', { timeout: 20000 })
  const wallet = await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, sends: (window as any).__fullNodeStatusFixture.broadcasts }))
  if (mode === 'control') {
    expect(wallet).toEqual({ signs: 1, sends: 1 })
    expect(results[results.length - 1].ok).toBe(true)
  } else {
    expect(wallet).toEqual({ signs: 0, sends: 0 })
    expect(results[results.length - 1].ok).toBe(false)
    expect(results[results.length - 1].code).not.toBe('TX_UNKNOWN')
    expect(results[results.length - 1].uncertainty).toBeFalsy()
    expect(results[results.length - 1].summary).toMatch(/nothing was sent|changed|before.*sign/i)
  }
  await info.attach('actual-tool-result-and-wallet-counts', { body: JSON.stringify({ results, wallet }), contentType: 'application/json' })
})
