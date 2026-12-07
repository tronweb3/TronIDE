import { test, expect } from '@playwright/test'
import { gotoHome, setEditorText } from './helpers'
import { MOCK_FULLNODE, SUCCESS_TX, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const gateway = 'https://qa258-wallet.invalid'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
for (const operation of ['deploy', 'write', 'deploy-library']) for (const phase of ['signature', 'broadcast']) test(`QA258 ${operation} ${phase} refusal preserves the correct same-task write policy`, { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(90000)
  await page.addInitScript({ content: MOCK_FULLNODE })
  await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await compileStorageOnInjected(page)
  if (operation === 'deploy-library') {
    await setEditorText(page, 'pragma solidity ^0.8.0; library WalletLibrary { function initial() external pure returns(uint) { return 7; } } contract Storage { uint public value; constructor() { value=WalletLibrary.initial(); } }')
    await page.locator('#icon-panel div[plugin="solidity"]').click()
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('WalletLibrary', { timeout: 30000 })
    await page.locator('#icon-panel div[plugin="udapp"]').click()
  }
  await page.evaluate(({ hash, phase, library }) => {
    const w = window as any
    const s = w.__fullNodeStatusFixture
    s.release(hash, 'SUCCESS')
    s.release('2'.repeat(64), 'SUCCESS')
    w.tronWeb.transactionBuilder.deployConstantContract = async () => ({ result: { result: true }, energy_required: 123 })
    w.tronWeb.transactionBuilder.triggerConstantContract = async () => ({ result: { result: true }, energy_used: 123, constant_result: [] })
    w.tronWeb.trx.getAccountResources = async () => ({ EnergyLimit: 10000, EnergyUsed: 0 })
    w.tronWeb.trx.getAccount = async () => ({ balance: 1000000000 })
    w.tronWeb.trx.sign = async transaction => {
      s.signCalls++
      if (phase === 'signature' && s.signCalls === 1) throw Object.assign(new Error('User rejected the request.'), { code: 'USER_REJECTED' })
      return { ...transaction, txID: library && s.broadcasts > 0 ? '2'.repeat(64) : hash, signature: ['synthetic'] }
    }
    w.tronWeb.trx.sendRawTransaction = async transaction => {
      s.broadcasts++
      if (phase === 'broadcast') throw Object.assign(new Error('User rejected the request.'), { code: 'USER_REJECTED' })
      return { result: true, transaction }
    }
  }, { hash: SUCCESS_TX, phase, library: operation === 'deploy-library' })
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
    results.length = 0
    for (const message of body.messages || []) for (const block of Array.isArray(message.content) ? message.content : []) if (block.type === 'tool_result') results.push(JSON.parse(block.content).result)
    const tool = operation.startsWith('deploy') ? 'deploy_contract' : 'write_contract'
    const input = operation.startsWith('deploy') ? { contract_name: 'Storage', args: [] } : { address: 'TVm22VuHmhxAuxN9f1LfpmrJTWS8aAYG9R', contract_name: 'Storage', method: 'store', args: ['7'] }
    const content = turn < 2 ? [{ type: 'tool_use', id: 'attempt-' + turn, name: tool, input }] : [{ type: 'text', text: 'QA258-DONE' }]
    turn++
    return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content, stop_reason: turn <= 2 ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  await page.locator('.textarea-wrapper textarea').fill('Use ' + (operation.startsWith('deploy') ? 'deploy' : 'write') + '_contract on Nile. Only try again after explicit fresh approval.')
  await page.locator('[data-id="aiSendButton"]').click()
  const modal = page.locator('.ant-modal-confirm:visible:not(.ant-zoom-leave)').filter({ hasText: operation.startsWith('deploy') ? 'AI wants to DEPLOY Storage' : 'AI wants to send Storage.store' })
  await expect(modal).toBeVisible({ timeout: 30000 })
  await modal.locator('.ant-btn-primary').click()
  if (phase === 'signature') {
    await expect.poll(() => results[0]?.code).toBe('USER_REJECTED')
    await expect(modal).toBeVisible({ timeout: 30000 })
    await expect(page.locator('.chat-content-wrapper')).not.toContainText('State uncertain')
    await modal.locator('.ant-btn-primary').click()
  }
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA258-DONE', { timeout: 30000 })
  const wallet = await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, sends: (window as any).__fullNodeStatusFixture.broadcasts }))
  expect(wallet).toEqual(phase === 'signature' ? operation === 'deploy-library' ? { signs: 3, sends: 2 } : { signs: 2, sends: 1 } : { signs: 1, sends: 1 })
  expect(results).toHaveLength(2)
  if (phase === 'signature') {
    expect(results[0].code).toBe('USER_REJECTED')
    expect(results[0].uncertainty).toBeFalsy()
    expect(results[1].ok).toBe(true)
  } else {
    expect(results[0].code).toBe('TX_UNKNOWN')
    expect(results[1].code).toBe('TX_UNKNOWN')
    expect(results[1].summary).toContain('blocked before approval')
  }
  await info.attach('actual-tool-results-and-wallet-counts', { body: JSON.stringify({ results, wallet }), contentType: 'application/json' })
})
