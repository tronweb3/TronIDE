import { Trx } from 'tronweb'
import { test, expect, Page } from '@playwright/test'
import { gotoHome, expandRunModule } from './helpers'
import { MOCK_FULLNODE, SUCCESS_TX, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'

// Wallet/RPC responses only are synthetic; compilation, the injected runner,
// journal, status queries, history export and reconstructed instance are real.
async function configure (page: Page, code: string, call: boolean) {
  await page.addInitScript({ content: MOCK_FULLNODE })
  await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await compileStorageOnInjected(page)
  await page.evaluate(({ code, call, hash, realGetTransaction }) => {
    const w = window as any
    const s = w.__fullNodeStatusFixture
    s.lookupFound = false
    s.targetHash = hash
    s.expiration = Date.now() + 60000
    w.tronWeb.trx.sign = async transaction => {
      s.signCalls++
      return { ...transaction, txID: s.targetHash, raw_data: { ...transaction.raw_data, expiration: s.expiration }, signature: ['synthetic'] }
    }
    w.tronWeb.trx.sendRawTransaction = async () => {
      s.broadcasts++
      if (s.control) return { result: true, transaction: { txID: s.targetHash } }
      if (code === 'NETWORK_ERROR') throw new Error('Network Error')
      return { result: false, code, txid: 'f'.repeat(64) }
    }
    // Execute the installed TronWeb implementation, not a fabricated resolve({}) absence.
    const getTransaction = new Function('return ({' + realGetTransaction + '}).getTransaction')()
    w.tronWeb.trx.getTransaction = getTransaction.bind({ tronWeb: { fullNode: { request: async () => {
      if (s.lookupTransportError) throw new Error('Network Error')
      return s.lookupFound || s.control ? { txID: s.targetHash } : {}
    } } } })
    w.tronWeb.trx.getUnconfirmedTransactionInfo = async hash => {
      s.statusRpcCalls[hash] = (s.statusRpcCalls[hash] || 0) + 1
      if (!s.lookupFound && !s.control) return {}
      return { id: hash, blockNumber: 7000, receipt: { result: 'SUCCESS' },
        ...(!call || s.control ? { contract_address: '41' + '1'.repeat(40) } : {}),
        log: [{ address: '1'.repeat(40), topics: ['2'.repeat(64)], data: '0'.repeat(64) }] }
    }
  }, { code, call, hash: SUCCESS_TX, realGetTransaction: Trx.prototype.getTransaction.toString() })
  if (call) {
    await page.evaluate(() => { (window as any).__fullNodeStatusFixture.control = true })
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect(page.locator('.instance')).toHaveCount(1)
    await page.locator('[data-id="universalDappUiTitleExpander"]').click()
    await page.evaluate(() => {
      const s = (window as any).__fullNodeStatusFixture
      s.control = false
      s.targetHash = '3'.repeat(64)
    })
    await page.locator('.instance input[title="uint256 num"]').fill('7')
    await page.locator('.instance').getByRole('button', { name: 'store', exact: true }).click()
  } else await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  const attempt = page.locator('[data-id="transactionAttemptGroup"]').last()
  await expect(attempt).toHaveAttribute('data-status', 'unknown')
  await expect(attempt.locator('[data-id="transactionAttemptRetry"]')).toHaveCount(0)
  return attempt
}

for (const call of [false, true]) for (const code of ['NETWORK_ERROR', 'DUP_TRANSACTION_ERROR', 'SERVER_BUSY', 'NO_CONNECTION']) {
  test(`QA203 ${call ? 'call' : 'deployment'} ${code} recovers matching events without resending`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    const attempt = await configure(page, code, call)
    await expect(attempt).not.toContainText(/try again/i)
    await page.evaluate(() => { (window as any).__fullNodeStatusFixture.lookupFound = true })
    await attempt.locator('[data-id="transactionAttemptCheckStatus"]').click()
    await expect(attempt).toHaveAttribute('data-status', 'success')
    await expect(page.locator('.instance')).toHaveCount(1)
    const state = await page.evaluate(() => ({
      sends: (window as any).__fullNodeStatusFixture.broadcasts,
      signs: (window as any).__fullNodeStatusFixture.signCalls,
      rows: JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]')
    }))
    const hash = call ? '3'.repeat(64) : SUCCESS_TX
    const row = state.rows.find(row => row.hash === hash)
    expect(row.status).toBe('success')
    expect(row.eventCount).toBe(1)
    expect(row.logs).toHaveLength(1)
    if (!call) expect(row.contractAddress).toBeTruthy()
    expect(state.sends).toBe(call ? 2 : 1)
    expect(state.signs).toBe(call ? 2 : 1)
    await expandRunModule(page, 'transactionHistoryCard')
    await info.attach('actual-history-and-wallet-counts', { body: JSON.stringify(state), contentType: 'application/json' })
  })
}

test('QA203 Check status distinguishes not found and signed expiry without a blind retry', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  const attempt = await configure(page, 'NETWORK_ERROR', false)
  await attempt.locator('[data-id="transactionAttemptCheckStatus"]').click()
  await expect(attempt).toContainText('Transaction not found on this node')
  await page.clock.install()
  await page.clock.fastForward(61000)
  await attempt.locator('[data-id="transactionAttemptCheckStatus"]').click()
  await expect(attempt).toContainText('signed transaction has expired')
  await expect(attempt.locator('[data-id="transactionAttemptRetry"]')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
})
