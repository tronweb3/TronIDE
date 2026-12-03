import { test, expect, Page } from '@playwright/test'
import { gotoHome, setEditorText, ensureFilePanel } from './helpers'
import { MOCK_FULLNODE, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const hash = (index: number) => String(index).repeat(64)

// Only external transport is synthetic. Public compilation, forms, runner,
// attempt cards, and persisted history are the deployed application code.
async function setup (page: Page) {
  await page.addInitScript({
    content: MOCK_FULLNODE + ';(' + function () {
      const w = window as any
      const state = w.__fullNodeStatusFixture
      state.estimates = []
      state.creations = []
      state.calls = []
      state.refuseNextSign = false
      w.tronWeb.trx.getAccount = async () => ({ balance: 10000000, assetV2: [{ key: '1000001', value: 1000 }] })
      w.tronWeb.trx.getAccountResources = async () => ({ EnergyLimit: 50, freeNetLimit: 600, NetLimit: 0 })
      w.tronWeb.trx.getEnergyPrices = async () => ({ prices: '0:10' })
      w.tronWeb.trx.getBandwidthPrices = async () => ({ prices: '0:2' })
      w.tronWeb.trx.getChainParameters = async () => []
      w.tronWeb.trx.sign = async tx => {
        state.signCalls++
        if (state.refuseNextSign) {
          state.refuseNextSign = false
          throw Object.assign(new Error('User rejected the request.'), { code: 'USER_REJECTED' })
        }
        return { ...tx, signature: ['synthetic-signature'] }
      }
      w.tronWeb.trx.sendRawTransaction = async tx => {
        const id = ++state.broadcasts
        return { result: true, transaction: { ...tx, txID: String(id).repeat(64), contract_address: '41' + String(id).repeat(40) } }
      }
      w.tronWeb.trx.getUnconfirmedTransactionInfo = async txId => {
        state.statusRpcCalls[txId] = (state.statusRpcCalls[txId] || 0) + 1
        const outcome = state.released[txId]
        if (!outcome) return {}
        return { id: txId, blockNumber: 7001, fee: 700, contract_address: '41' + txId[0].repeat(40), contractResult: [''], ...(state.includeLogs ? { log: [{ address: '1'.repeat(40), topics: ['2'.repeat(64)], data: '0'.repeat(64) }] } : {}), receipt: { result: outcome, energy_usage_total: 120 } }
      }
      w.tronWeb.transactionBuilder.createSmartContract = async options => {
        state.creations.push(options)
        return { raw_data: {}, visible: true }
      }
      w.tronWeb.transactionBuilder.triggerSmartContract = async (...args) => {
        state.calls.push(args)
        return { result: { result: true }, transaction: { raw_data: {} } }
      }
      w.tronWeb.transactionBuilder.deployConstantContract = async options => {
        state.estimates.push(options)
        if (state.failEstimate) throw new Error('Synthetic estimator unavailable')
        return { result: { result: true }, energy_required: 100 }
      }
      w.tronWeb.transactionBuilder.estimateEnergy = async (...args) => {
        state.estimates.push(args)
        return { result: { result: true }, energy_required: 100 }
      }
    }.toString() + ')()'
  })
  await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await compileStorageOnInjected(page)
}

async function syntheticAI (page: Page, inputs: Array<{ name: string, input: any }>) {
  const gateway = 'https://qa214-evidence.invalid'
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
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
    const tool = inputs[turn]
    const content = tool ? [{ type: 'tool_use', id: 'qa214-' + turn, ...tool }] : [{ type: 'text', text: 'QA214-EVIDENCE-DONE' }]
    turn++
    return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content, stop_reason: tool ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  await page.locator('.textarea-wrapper textarea').fill('Run the requested QA transaction/history tools. Use the visible approval before any write.')
  await page.locator('[data-id="aiSendButton"]').click()
  return results
}

for (const operation of ['deploy', 'write']) {
  test(`QA214 AI ${operation} preserves the approved estimate in exported receipt history`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    await setup(page)
    let receiptIndex = 1
    if (operation === 'write') {
      await release(page, 1)
      await page.getByRole('button', { name: 'Deploy', exact: true }).click()
      await expect(page.locator('.instance')).toHaveCount(1)
      receiptIndex = 2
    }
    await release(page, receiptIndex)
    const input = operation === 'deploy' ? { contract_name: 'Storage', args: [] } : { address: 'TVm22VuHmhxAuxN9f1LfpmrJTWS8aAYG9R', contract_name: 'Storage', method: 'store', args: ['7'] }
    const results = await syntheticAI(page, [
      { name: operation === 'deploy' ? 'deploy_contract' : 'write_contract', input },
      { name: 'export_transaction_history', input: { format: 'json' } }
    ])
    const modal = page.locator('.ant-modal-confirm:visible:not(.ant-zoom-leave)').filter({ hasText: operation === 'deploy' ? 'AI wants to DEPLOY Storage' : 'AI wants to send Storage.store' })
    await expect(modal).toBeVisible({ timeout: 30000 })
    const approval = await modal.innerText()
    // Do not let a display failure prevent observation of the downstream path.
    await modal.locator('.ant-btn-primary').click()
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA214-EVIDENCE-DONE', { timeout: 30000 })
    expect(results).toHaveLength(2)
    expect(results[0].ok).toBe(true)
    expect(results[1].ok).toBe(true)
    const rows = JSON.parse(results[1].data.content)
    const row = rows.find(row => row.hash === hash(receiptIndex))
    await info.attach('approval-and-real-tool-history', { body: JSON.stringify({ approval, results, row }), contentType: 'application/json' })
    expect(row.resourceEstimate?.energyRequired).toBe('100')
    expect(row.resourceEstimate?.estimatedEnergyCostSun).toBe('500')
    expect(row.resourceEstimate?.estimatedTotalCostSun).toBeNull()
    expect(row.resourceReconciliation?.energyDelta).toBe('20')
    expect(row.resourceReconciliation?.contextMatches).toBe(true)
    expect(row.resourceReconciliation?.feeDeltaSun).toBeNull()
    expect(row.feeLimitSun).toBe('400000000')
    expect(row.tokenId).toBe('0')
    expect(row.tokenValue).toBe('0')
    expect(approval).toContain('Only energy cost is estimated. Bandwidth is not included')
  })
}

test('QA214 real AI CSV export neutralizes adversarial persisted cells without changing JSON', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(90000)
  await setup(page)
  const values = ['=qa-marker', '+qa-marker', '-qa-marker', '@qa-marker', '\tqa-marker', '\rqa-marker']
  // Explicitly synthetic legacy journal data, never represented as a chain
  // receipt. The public AI tool is the only product CSV export entry point.
  await page.evaluate(values => localStorage.setItem('tronide.tron.transaction-history.v1', JSON.stringify(values.map((value, index) => ({ id: 'qa-csv-' + index, provider: 'injected', networkId: 'nile', hash: String(index + 1).repeat(64), status: 'success', lifecycleStatus: 'success', from: value, createdAt: index + 1, updatedAt: index + 1 })))), values)
  const before = await page.evaluate(() => localStorage.getItem('tronide.tron.transaction-history.v1'))
  const results = await syntheticAI(page, [
    { name: 'export_transaction_history', input: { format: 'json' } },
    { name: 'export_transaction_history', input: { format: 'csv' } }
  ])
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA214-EVIDENCE-DONE', { timeout: 30000 })
  expect(results).toHaveLength(2)
  expect(results.every(result => result.ok)).toBe(true)
  const json = JSON.parse(results[0].data.content)
  const csv = results[1].data.content
  await info.attach('public-csv-and-json-tool-results', { body: JSON.stringify(results), contentType: 'application/json' })
  for (const value of values) {
    expect(json.some(row => row.from === value)).toBe(true)
    expect(csv).toContain('"\'' + value + '"')
  }
  expect(await page.evaluate(() => localStorage.getItem('tronide.tron.transaction-history.v1'))).toBe(before)
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(0)
})

async function release (page: Page, index: number, outcome = 'SUCCESS') {
  await page.evaluate(({ id, outcome }) => (window as any).__fullNodeStatusFixture.release(id, outcome), { id: hash(index), outcome })
}

for (const kind of ['deploy', 'write']) {
  for (const order of [[0, 1], [1, 0]]) {
    test(`QA214 concurrent ${kind} owns both outcomes in order ${order}`, { tag: '@gate' }, async ({ page }, info) => {
      test.setTimeout(90000)
      await setup(page)
      let offset = 0
      if (kind === 'write') {
        await release(page, 1)
        await page.getByRole('button', { name: 'Deploy', exact: true }).click()
        await expect(page.locator('.instance')).toHaveCount(1)
        await page.locator('[data-id="universalDappUiTitleExpander"]').click()
        offset = 1
      }
      const groups = page.locator('[data-id="transactionAttemptGroup"]')
      for (const index of [0, 1]) {
        if (kind === 'write') {
          await page.locator('.instance input[title="uint256 num"]').fill(String(index + 7))
          await page.locator('.instance').getByRole('button', { name: 'store', exact: true }).click()
        } else await page.getByRole('button', { name: 'Deploy', exact: true }).click()
        await expect(groups).toHaveCount(offset + index + 1)
        await expect(groups.nth(offset + index)).toHaveAttribute('data-status', 'pending')
      }
      await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(offset + 2)
      for (const index of order) {
        await release(page, offset + index + 1, index === 0 ? 'REVERT' : 'SUCCESS')
        // Wait at the transport boundary, not for the status under test. A
        // wrong card must not deadlock the remaining receipt release.
        await expect.poll(() => page.evaluate(id => (window as any).__fullNodeStatusFixture.statusRpcCalls[id] || 0, hash(offset + index + 1))).toBeGreaterThan(0)
        await expect(groups.locator('[data-id="transactionAttemptStatus"]', { hasText: index === 0 ? 'Failed' : 'Succeeded' })).toHaveCount(1 + (kind === 'write' && index === 1 ? 1 : 0))
      }
      await expect(groups.nth(offset)).toHaveAttribute('data-status', 'error')
      await expect(groups.nth(offset + 1)).toHaveAttribute('data-status', 'success')
      await expect(groups.nth(offset + 1)).toContainText(hash(offset + 2))
      await expect(groups.nth(offset)).not.toContainText(hash(offset + 2))
      const rows = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]'))
      expect(rows.find(row => row.hash === hash(offset + 1)).status).toBe('failed')
      expect(rows.find(row => row.hash === hash(offset + 2)).status).toBe('success')
      await info.attach('attempts-and-receipts', { body: JSON.stringify({ text: await groups.allTextContents(), rows }), contentType: 'application/json' })
    })
  }
}

for (const scenario of ['zero-args', 'quoted-large', 'estimator-unavailable']) {
  test(`QA214 manual ${scenario} estimates the exact payload without a failed attempt`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    await setup(page)
    const large = '9007199254740993'
    if (scenario === 'quoted-large') {
      await setEditorText(page, 'pragma solidity ^0.8.0; contract Storage { uint public value; constructor(uint x) { value=x; } }')
      await page.locator('#icon-panel div[plugin="solidity"]').click()
      await page.locator('[data-id="compilerContainerCompileBtn"]').click()
      await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage')
      await page.locator('#icon-panel div[plugin="udapp"]').click()
      await page.locator('input[title="uint256 x"]').fill('"' + large + '"')
    }
    await page.evaluate(fail => { (window as any).__fullNodeStatusFixture.failEstimate = fail }, scenario === 'estimator-unavailable')
    await release(page, 1)
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(1)
    await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveAttribute('data-status', 'success')
    const evidence = await page.evaluate(() => {
      const s = (window as any).__fullNodeStatusFixture
      return { estimates: s.estimates, creations: s.creations, signs: s.signCalls, sends: s.broadcasts }
    })
    expect(evidence.estimates).toHaveLength(1)
    expect(evidence.creations).toHaveLength(1)
    expect(evidence.estimates[0].input.replace(/^0x/, '')).toBe(evidence.creations[0].bytecode.replace(/^0x/, ''))
    if (scenario === 'quoted-large') expect(evidence.estimates[0].input.endsWith(BigInt(large).toString(16).padStart(64, '0'))).toBe(true)
    expect(evidence.signs).toBe(1)
    expect(evidence.sends).toBe(1)
    if (scenario !== 'estimator-unavailable') {
      const journal = page.locator('#journal')
      await expect(journal).toContainText('Deployment resource estimate: 100 Energy')
      await expect(journal).toContainText('Estimated energy burn only: 500 SUN')
      for (const [locale, text] of [['zh-CN', '仅估算能量燃烧费用'], ['zh-TW', '僅估算能量燃燒費用'], ['en', 'Bandwidth is not included']]) {
        await page.locator('#headerInterfaceLanguage').selectOption(locale)
        await expect(journal).toContainText(text)
      }
    }
    await info.attach('estimation-and-signed-payload', { body: JSON.stringify(evidence), contentType: 'application/json' })
  })
}

test('QA214 low-level TRX boundaries preserve exact SUN and decimal TRC10 export', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(90000)
  await setup(page)
  await setEditorText(page, 'pragma solidity ^0.8.0; contract Storage { receive() external payable {} }')
  await page.locator('#icon-panel div[plugin="solidity"]').click()
  const compile = page.locator('[data-id="compilerContainerCompileBtn"]')
  await compile.click()
  await expect(compile.locator('i.remixui_icon')).toHaveAttribute('title', 'compiling...')
  await expect(compile.locator('i.remixui_icon')).not.toHaveAttribute('title', 'compiling...', { timeout: 60000 })
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await release(page, 1)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1)
  await page.locator('[data-id="universalDappUiTitleExpander"]').click()
  await page.locator('#unit').selectOption('trx')
  let count = 1
  // Around one SUN: 0, 1 and 2 SUN; fractional SUN rejected. Nominal 1.5
  // and integer 2 TRX use independent hand-computed decimal expectations.
  for (const [input, expected] of [['1.5', '1500000'], ['0.000001', '1'], ['0.0000009', null], ['0', '0'], ['0.000002', '2'], ['2', '2000000']]) {
    await page.locator('#value').fill(input!)
    if (input === '2') {
      await page.locator('#extendbtn').click()
      await page.locator('#tokenId').fill('1000001')
      await page.locator('#tokenValue').fill('20')
    }
    if (expected !== null) await release(page, count + 1)
    await page.locator('#deployAndRunLLTxSendTransaction').click()
    if (expected === null) {
      await expect(page.locator('#deployAndRunLLTxError')).not.toBeEmpty()
      expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(count)
      continue
    }
    count++
    const groups = page.locator('[data-id="transactionAttemptGroup"]')
    await expect(groups).toHaveCount(count)
    await expect(groups.last()).toHaveAttribute('data-status', 'success')
    const call = await page.evaluate(() => (window as any).__fullNodeStatusFixture.calls.at(-1))
    expect(String(call[2].callValue)).toBe(expected)
    expect(call[1]).toBe('')
    expect(call[2].input).toBe('')
  }
  const results = await syntheticAI(page, [{ name: 'export_transaction_history', input: { format: 'json' } }])
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA214-EVIDENCE-DONE', { timeout: 30000 })
  expect(results[0].ok).toBe(true)
  const rows = JSON.parse(results[0].data.content)
  const last = rows.find(row => row.hash === hash(count))
  expect(last).toMatchObject({ valueSun: '2000000', tokenId: '1000001', tokenValue: '20', feeLimitSun: '400000000' })
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(count)
  await info.attach('low-level-public-export', { body: JSON.stringify({ count, rows }), contentType: 'application/json' })
})

test('QA214 status refresh after wallet and workspace changes preserves original history ownership and logs', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(90000)
  await setup(page)
  await page.evaluate(() => { (window as any).__fullNodeStatusFixture.includeLogs = true })
  await release(page, 1)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveAttribute('data-status', 'success')
  const original = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]').find(row => row.hash === '1'.repeat(64)))
  expect(original.logs).toHaveLength(1)
  await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill('qa214-status-context')
  await page.locator('[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue('qa214-status-context')
  await page.evaluate(() => {
    const w = window as any
    w.__fullNodeStatusFixture.includeLogs = false
    w.tronWeb.defaultAddress = { base58: 'TLmSpi2A82pSZbivRTWLQx9YYDSs6twDLD', hex: '41' + '2'.repeat(40) }
    window.postMessage({ message: { action: 'setAccount', data: { address: w.tronWeb.defaultAddress.base58 } } }, '*')
  })
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await expect(page.locator('#txorigin')).toHaveValue('TLmSpi2A82pSZbivRTWLQx9YYDSs6twDLD')
  const results = await syntheticAI(page, [{ name: 'get_transaction_status', input: { tx_hash: hash(1) } }, { name: 'export_transaction_history', input: { format: 'json' } }])
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA214-EVIDENCE-DONE', { timeout: 30000 })
  expect(results).toHaveLength(2)
  expect(results.every(result => result.ok)).toBe(true)
  const after = JSON.parse(results[1].data.content).find(row => row.hash === hash(1))
  for (const field of ['from', 'workspace', 'scope', 'logs', 'eventCount', 'createdAt']) expect(after[field], field).toEqual(original[field])
  expect(after.status).toBe('success')
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
  await info.attach('status-only-context-and-export', { body: JSON.stringify({ original, after, results }), contentType: 'application/json' })
})

test('QA214 switching injected networks invalidates old-network instance controls without another write', { tag: '@gate' }, async ({ page }) => {
  await setup(page)
  await release(page, 1)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance')).toHaveCount(1)
  const recorded = page.locator('[title="The number of recorded transactions"]')
  await expect(recorded).toHaveText('1')
  const originalHistory = await page.evaluate(() => localStorage.getItem('tronide.tron.transaction-history.v1'))
  await page.evaluate(() => {
    const w = window as any
    const host = 'https://api.shasta.trongrid.io'
    w.tronWeb.fullNode.host = host
    w.tronWeb.solidityNode.host = host
    w.tronWeb.eventServer.host = host
    w.tronWeb.trx.getBlock = async () => ({ blockID: '0000000000000000de1aa88295e1fcf982742f773e0419c5a9c134c994a9059e', block_header: { raw_data: {} } })
    window.postMessage({ message: { action: 'setNode', data: { node: { fullNode: host } } } }, '*')
    window.dispatchEvent(new Event('focus'))
  })
  await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText('TRON (shasta) network')
  await expect(page.locator('.instance')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(1)
  await expect(recorded).toHaveText('1')
  expect(await page.evaluate(() => localStorage.getItem('tronide.tron.transaction-history.v1'))).toBe(originalHistory)
})
