import { readFile } from 'node:fs/promises'
import { test, expect, Page } from '@playwright/test'
import { dismissWelcomeModal, ensureFilePanel, expandRunModule, toolResultSummary, useBuiltinCompiler } from './helpers'
import nativeTransfer from '../../remix-ide/test/fixtures/nile-native-transfer.json'

// Browser-level regression for the injected transaction status path. The
// provider below is entirely in-page: trx.getUnconfirmedTransactionInfo
// delegates to the mocked FullNode `wallet/gettransactioninfobyid` RPC and no
// real wallet or remote node is contacted. Keeping the RPC response behind a
// test-controlled release gate lets the assertions observe the real UI
// transition from the terminal's "pending" message to the transaction logger's
// confirmed success/failure icon.

const NILE_GENESIS = '0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc'
const ACCOUNT = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
const SUCCESS_TX = '1'.repeat(64)
const FAILED_TX = '2'.repeat(64)

const MOCK_FULLNODE = `
(() => {
  const txIds = ['${SUCCESS_TX}', '${FAILED_TX}']
  const contractAddresses = ['41${'1'.repeat(40)}', '41${'2'.repeat(40)}']
  const state = {
    broadcasts: 0,
    omitFee: false,
    released: Object.create(null),
    lateReceipts: [],
    nativeTransfer: null,
    statusRpcCalls: Object.create(null),
    rpcPaths: [],
    release (txId, result) { this.released[txId] = result },
    statusCalls (txId) { return this.statusRpcCalls[txId] || 0 }
  }
  window.__fullNodeStatusFixture = state

  const fullNode = {
    host: 'https://nile.trongrid.io',
    headers: {},
    request: async (path, payload) => {
      state.rpcPaths.push(path)
      if (path === 'wallet/gettransactioninfobyid') {
        const txId = String((payload && (payload.value || payload.txID)) || '').replace(/^0x/, '')
        state.statusRpcCalls[txId] = (state.statusRpcCalls[txId] || 0) + 1
        if (state.nativeTransfer && txId === state.nativeTransfer.txHash) return state.nativeTransfer.receipt
        const result = state.released[txId]
        if (result === 'HUNG') return new Promise(resolve => state.lateReceipts.push(resolve))
        if (!result) return {}
        const index = txIds.indexOf(txId)
        return {
          id: txId,
          blockNumber: 7000 + index,
          ...(state.omitFee ? {} : { fee: 123 }),
          contract_address: contractAddresses[index],
          contractResult: [''],
          receipt: result === 'PARTIAL' ? {} : { result },
          log: result === 'SUCCESS' ? [{ address: '1'.repeat(40), topics: ['2'.repeat(64)], data: '0'.repeat(64) }] : []
        }
      }
      if (path === 'wallet/getcontractinfo') return {}
      return {}
    }
  }

  const trx = new Proxy({
    getBlock: async () => ({ blockID: '${NILE_GENESIS}', block_header: { raw_data: {} } }),
    getCurrentBlock: async () => ({ blockID: '${NILE_GENESIS}', block_header: { raw_data: { number: 7000, timestamp: 1 } } }),
    getBalance: async () => 10_000_000,
    getAccount: async () => ({ balance: 10_000_000 }),
    getNodeInfo: async () => ({}),
    getTransaction: async (txId) => state.nativeTransfer && txId === state.nativeTransfer.txHash
      ? state.nativeTransfer.transaction : { txID: txId },
    sign: async (transaction) => ({ ...transaction, signature: ['mock-signature'] }),
    sendRawTransaction: async (transaction) => {
      const index = state.broadcasts++
      return {
        result: true,
        transaction: {
          ...transaction,
          txID: txIds[index],
          contract_address: contractAddresses[index]
        }
      }
    },
    // TronWeb's helper is the product-facing FullNode status API. Delegate to
    // request() so the test can prove which RPC endpoint drove the DOM state.
    getUnconfirmedTransactionInfo: async (txId) =>
      fullNode.request('wallet/gettransactioninfobyid', { value: txId })
  }, { get (target, property) { return property in target ? target[property] : (async () => undefined) } })

  window.tronWeb = new Proxy({
    ready: true,
    defaultAddress: {
      base58: '${ACCOUNT}',
      hex: '410000000000000000000000000000000000000000'
    },
    fullNode,
    solidityNode: { host: fullNode.host },
    eventServer: { host: fullNode.host },
    setHeader: () => {},
    trx,
    transactionBuilder: new Proxy({
      createSmartContract: async () => ({ raw_data: {}, visible: true }),
      triggerSmartContract: async () => ({ result: { result: true }, transaction: { raw_data: {} } })
    }, { get (target, property) { return property in target ? target[property] : (async () => undefined) } }),
    address: {
      toHex: (address) => address,
      fromHex: (address) => address,
      fromPrivateKey: () => '${ACCOUNT}'
    },
    contract: () => ({ at: async () => ({}) }),
    isAddress: () => true
  }, { get (target, property) { return property in target ? target[property] : (() => undefined) } })
  trx.tronWeb = window.tronWeb
  window.tronLink = {
    ready: true,
    tronWeb: window.tronWeb,
    request: async () => [window.tronWeb.defaultAddress.base58],
    on: () => {},
    removeListener: () => {}
  }
})()
`

async function compileStorageOnInjected (page: Page) {
  // Bind the injected provider before spending time in solc. This mirrors the
  // real flow (connect wallet, then compile/deploy) and prevents a background
  // VM refresh from winning the initial environment switch.
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  const environment = page.locator('#selectExEnvOptions')
  await environment.waitFor({ state: 'visible', timeout: 15_000 })
  if (await environment.inputValue() !== 'injected') await environment.selectOption('injected')
  await expect(environment).toHaveValue('injected')
  await expect.poll(() => page.locator('#txorigin option').count(), { timeout: 15_000 }).toBeGreaterThan(0)

  await ensureFilePanel(page)
  const storage = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await storage.isVisible().catch(() => false)) {
    await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  }
  await storage.click()

  await page.locator('#icon-panel div[plugin="solidity"]').click()
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 60_000 })

  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await expect(environment).toHaveValue('injected')

  // Reproduce TronLink's normal post-startup re-injection once udapp is active.
  // Besides matching the real extension lifecycle, the new provider identity
  // invalidates any network probe attempted while the plugin was still
  // activating, so the transaction begins with fresh genesis evidence.
  await page.evaluate(() => {
    const scope = window as any
    const current = scope.tronWeb
    const next = new Proxy({ ...current }, {
      get (target, property) { return property in target ? (target as any)[property] : () => undefined }
    })
    current.trx.tronWeb = next
    scope.tronWeb = next
    scope.tronLink = { ...scope.tronLink, tronWeb: next }
  })
}

async function deployAndHoldPending (page: Page, txId: string) {
  const groups = page.locator('[data-id="transactionAttemptGroup"]')
  const before = await groups.count()
  await page.locator('#runTabView button').filter({ hasText: /^Deploy$/ }).first().click()

  const attempt = groups.nth(before)
  await expect(groups).toHaveCount(before + 1, { timeout: 15_000 })
  await expect(attempt).toHaveAttribute('data-status', 'pending')
  await expect(attempt).toContainText('creation of Storage')
  await expect(attempt).toContainText('Waiting for TronLink approval')

  // The first empty FullNode response must leave the transaction unresolved,
  // proving the pending assertion is not just a transient pre-broadcast label.
  await expect.poll(
    () => page.evaluate((id) => (window as any).__fullNodeStatusFixture.statusCalls(id), txId),
    { timeout: 15_000 }
  ).toBeGreaterThan(0)
  await expect(page.locator(`#tx0x${txId}`)).toHaveCount(0)
  return attempt
}

async function releaseStatus (page: Page, txId: string, status: 'PARTIAL' | 'HUNG' | 'SUCCESS' | 'FAILED' | 'OUT_OF_ENERGY') {
  await page.evaluate(({ id, result }) => {
    (window as any).__fullNodeStatusFixture.release(id, result)
  }, { id: txId, result: status })
}

test.describe('Injected transaction status — mocked FullNode', () => {
  for (const mode of ['HUNG', 'PARTIAL'] as const) {
    test(`receipt deadline completes the UI after ${mode.toLowerCase()} RPC responses`, { tag: '@gate' }, async ({ page }) => {
      test.setTimeout(120_000)
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(MOCK_FULLNODE)
      await page.goto('/')
      await dismissWelcomeModal(page)
      await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
      await compileStorageOnInjected(page)
      // Advance only this isolated test page, not the real wallet or chain.
      await page.clock.install()
      await releaseStatus(page, SUCCESS_TX, mode)
      const attempt = await deployAndHoldPending(page, SUCCESS_TX)
      await page.clock.runFor(123_000)

      await expect(attempt).toHaveAttribute('data-status', 'unknown', { timeout: 10_000 })
      await expect(attempt).toContainText(SUCCESS_TX)
      await expect(attempt).toContainText('120s')
      await expect(page.locator(`#tx0x${SUCCESS_TX}`)).toHaveCount(0)
      if (mode === 'PARTIAL') await expect(attempt).toContainText('execution result remained unavailable')
      await page.evaluate((txId) => {
        const fixture = (window as any).__fullNodeStatusFixture
        fixture.release(txId, 'SUCCESS')
        for (const resolve of fixture.lateReceipts) {
          resolve({ id: txId, blockNumber: 7000, contract_address: '41' + '1'.repeat(40), receipt: { result: 'SUCCESS' } })
        }
      }, SUCCESS_TX)
      await page.clock.runFor(10_000)
      await expect(attempt).toHaveAttribute('data-status', 'unknown')
      await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(1)
      const state = await page.evaluate((txId) => ({
        broadcasts: (window as any).__fullNodeStatusFixture.broadcasts,
        lookups: (window as any).__fullNodeStatusFixture.statusCalls(txId)
      }), SUCCESS_TX)
      expect(state.broadcasts).toBe(1)
      const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]'))
      expect(persisted).toHaveLength(1)
      expect(persisted[0].hash).toBe(SUCCESS_TX)
      expect(persisted[0].status).toBe('unknown')
      await page.clock.resume()
      await attempt.locator('[data-id=transactionAttemptCheckStatus]').click()
      await expect(attempt).toHaveAttribute('data-status', 'success', { timeout: 20000 })
      await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]')[0].status)).toBe('success')
      expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)

      expect(state.lookups).toBeGreaterThan(1)
      expect(errors.filter(error => error.includes(SUCCESS_TX) || /unhandled/i.test(error))).toEqual([])
    })
  }

  test('AI resolves a native transfer without a TVM receipt result or repeated polling', { tag: '@gate' }, async ({ page }) => {
    test.setTimeout(90_000)
    const gateway = 'https://tron-pw-gateway.mock'
    const results: string[] = []
    let requests = 0
    await page.route(gateway + '/**', async route => {
      const request = route.request()
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      const sent = request.postDataJSON()
      const message = [...(sent.messages || [])].reverse().find(item => Array.isArray(item.content) && item.content.some(block => block.type === 'tool_result'))
      if (message) results.push(toolResultSummary(message.content.find(block => block.type === 'tool_result').content))
      const first = requests++ === 0
      await route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'native-' + requests,
          type: 'message',
          role: 'assistant',
          model: 'claude-opus-4-8',
          content: first
            ? [{ type: 'tool_use', id: 'native-status', name: 'get_transaction_status', input: { tx_hash: nativeTransfer.txHash } }]
            : [{ type: 'text', text: 'NATIVE-STATUS-DONE' }],
          stop_reason: first ? 'tool_use' : 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 }
        })
      })
    })
    await page.addInitScript(MOCK_FULLNODE)
    await page.goto('/')
    await dismissWelcomeModal(page)
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
    await compileStorageOnInjected(page)
    await page.evaluate(fixture => { (window as any).__fullNodeStatusFixture.nativeTransfer = fixture }, nativeTransfer)
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('test-only-native-status-key')
    await page.locator('.textarea-wrapper textarea').fill('Check transaction ' + nativeTransfer.txHash)
    await page.locator('.textarea-wrapper textarea').press('Enter')
    await expect(page.getByText('NATIVE-STATUS-DONE').first()).toBeVisible({ timeout: 25_000 })
    expect(results).toHaveLength(1)
    expect(results[0]).toContain(`Transaction ${nativeTransfer.txHash}: SUCCESS`)
    expect(results[0]).toContain('Block: ' + nativeTransfer.receipt.blockNumber)
    expect(results[0]).toContain('https://nile.tronscan.org/#/transaction/' + nativeTransfer.txHash)
    const state = await page.evaluate(txId => ({
      broadcasts: (window as any).__fullNodeStatusFixture.broadcasts,
      lookups: (window as any).__fullNodeStatusFixture.statusCalls(txId)
    }), nativeTransfer.txHash)
    expect(state.broadcasts).toBe(0)
    expect(state.lookups).toBe(1)
  })

  test('pending transactions settle to confirmed success and confirmed failure in the DOM', { tag: '@gate' }, async ({ page }) => {
    test.setTimeout(90_000)
    await page.addInitScript(MOCK_FULLNODE)
    await page.goto('/')
    await dismissWelcomeModal(page)
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
    await compileStorageOnInjected(page)

    const successAttempt = await deployAndHoldPending(page, SUCCESS_TX)
    await expandRunModule(page, 'transactionHistoryCard')
    const historyRows = page.locator('[data-id="transactionHistoryRow"]')
    await expect(historyRows).toHaveCount(1)
    await expect(historyRows.first().locator('summary > span.small')).toHaveText('Broadcast')

    const callsBeforePartial = await page.evaluate(
      (id) => (window as any).__fullNodeStatusFixture.statusCalls(id),
      SUCCESS_TX
    )
    await releaseStatus(page, SUCCESS_TX, 'PARTIAL')
    await expect.poll(
      () => page.evaluate((id) => (window as any).__fullNodeStatusFixture.statusCalls(id), SUCCESS_TX),
      { timeout: 15_000 }
    ).toBeGreaterThan(callsBeforePartial)
    await expect(page.locator(`#tx0x${SUCCESS_TX}`)).toHaveCount(0)
    await expect(successAttempt).toHaveAttribute('data-status', 'pending')

    await releaseStatus(page, SUCCESS_TX, 'SUCCESS')
    const success = page.locator(`#tx0x${SUCCESS_TX}`)
    await expect(success).toBeVisible({ timeout: 20_000 })
    // Font Awesome can resolve its pseudo-element a frame after the tx row is
    // painted, which gives the otherwise-correct <i> a transient zero-size box.
    // The logger's status contract is the semantic icon/class rendered in the
    // visible row, not the glyph font's load timing.
    await expect(success.locator('.fa-check-circle')).toHaveClass(/succeeded/)
    await expect(successAttempt).toHaveAttribute('data-status', 'success', { timeout: 20_000 })
    await expect.poll(
      () => page.evaluate(() => (window as any).__tronideLastDeployment?.contractAddress || ''),
      { timeout: 10_000 }
    ).toMatch(/^T[1-9A-HJ-NP-Za-km-z]{33}$/)
    const deployment = await page.evaluate(() => (window as any).__tronideLastDeployment)
    expect(deployment.provider).toBe('injected')
    expect(deployment.networkId).toBe('nile')
    expect(deployment.network).toMatch(/Nile/i)

    const failedAttempt = await deployAndHoldPending(page, FAILED_TX)
    await releaseStatus(page, FAILED_TX, 'OUT_OF_ENERGY')
    const failed = page.locator(`#tx0x${FAILED_TX}`)
    await expect(failed).toBeVisible({ timeout: 20_000 })
    await expect(failed.locator('.fa-times-circle')).toHaveClass(/failed/)
    await expect(failedAttempt).toHaveAttribute('data-status', 'error', { timeout: 20_000 })
    await expect(historyRows).toHaveCount(2)
    await expect(historyRows.nth(0).locator('summary > span.small')).toHaveText('Failed')
    await expect(historyRows.nth(1).locator('summary > span.small')).toHaveText('Success')
    await historyRows.nth(1).locator('summary').click()
    await expect(historyRows.nth(1)).toContainText('Events: 1')
    const downloadPromise = page.waitForEvent('download')
    await page.locator('[data-id="transactionHistoryExport"]').click()
    const exported = JSON.parse(await readFile((await (await downloadPromise).path())!, 'utf8'))
    const records = Array.isArray(exported) ? exported : exported.entries
    expect(records.find(item => item.hash === SUCCESS_TX).logs).toEqual([
      expect.objectContaining({ topics: ['0x' + '2'.repeat(64)], data: '0x' + '0'.repeat(64) })
    ])


    const statusRpc = await page.evaluate(([successTx, failedTx]) => ({
      success: (window as any).__fullNodeStatusFixture.statusCalls(successTx),
      failed: (window as any).__fullNodeStatusFixture.statusCalls(failedTx),
      paths: (window as any).__fullNodeStatusFixture.rpcPaths
    }), [SUCCESS_TX, FAILED_TX])
    expect(statusRpc.success).toBeGreaterThanOrEqual(2)
    expect(statusRpc.failed).toBeGreaterThanOrEqual(2)
    expect(statusRpc.paths).toContain('wallet/gettransactioninfobyid')
  })
})


test('QA30: a complete successful TRON receipt with proto3-omitted fee displays zero, not Unknown', async ({ page }, info) => {
  test.setTimeout(120_000)
  await page.addInitScript(MOCK_FULLNODE)
  await page.goto('/')
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
  await compileStorageOnInjected(page)
  await page.evaluate(() => { (window as any).__fullNodeStatusFixture.omitFee = true })
  const attempt = await deployAndHoldPending(page, SUCCESS_TX)
  await releaseStatus(page, SUCCESS_TX, 'SUCCESS')
  await expect(attempt).toHaveAttribute('data-status', 'success', { timeout: 30_000 })
  await expandRunModule(page, 'transactionHistoryCard')
  const row = page.locator('[data-id="transactionHistoryRow"]').first()
  await expect(row).toContainText('Success')
  await row.locator('summary').click()
  await expect(row).toContainText('Transaction fee (SUN): 0')
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]'))
  expect(stored[0].actualFeeSun).toBe('0')
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
  await row.screenshot({ path: info.outputPath('receipt-zero-fee.png') })
})
