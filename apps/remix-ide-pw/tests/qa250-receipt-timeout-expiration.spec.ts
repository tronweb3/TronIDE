import { Trx } from 'tronweb'
import { test, expect, Page } from '@playwright/test'
import { gotoHome } from './helpers'
import { MOCK_FULLNODE, SUCCESS_TX, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'

async function acceptedButUnconfirmed (page: Page) {
  await page.addInitScript({ content: MOCK_FULLNODE })
  await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await compileStorageOnInjected(page)
  await page.clock.install()
  await page.evaluate(({ hash, realGetTransaction }) => {
    const w = window as any; const s = w.__fullNodeStatusFixture
    s.expiration = Date.now() + 300000; s.found = false
    w.tronWeb.trx.sign = async transaction => {
      s.signCalls++
      return { ...transaction, txID: hash, raw_data: { ...transaction.raw_data, expiration: s.expiration }, signature: ['synthetic'] }
    }
    w.tronWeb.trx.sendRawTransaction = async transaction => {
      s.broadcasts++
      return { result: true, transaction }
    }
    // Reuse the installed SDK's real empty-node-response behavior.
    // eslint-disable-next-line no-new-func -- Only serializes the trusted installed SDK method into the isolated synthetic fixture.
    const getTransaction = new Function('return ({' + realGetTransaction + '}).getTransaction')()
    w.tronWeb.trx.getTransaction = getTransaction.bind({ tronWeb: { fullNode: { request: async () => s.found ? { txID: hash } : {} } } })
    w.tronWeb.trx.getUnconfirmedTransactionInfo = async () => {
      s.statusRpcCalls[hash] = (s.statusRpcCalls[hash] || 0) + 1
      return s.found ? { id: hash, blockNumber: 7000, receipt: { result: 'SUCCESS' }, contract_address: '41' + '1'.repeat(40) } : {}
    }
  }, { hash: SUCCESS_TX, realGetTransaction: Trx.prototype.getTransaction.toString() })
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect.poll(() => page.evaluate(hash => (window as any).__fullNodeStatusFixture.statusRpcCalls[hash] || 0, SUCCESS_TX)).toBeGreaterThan(0)
  await page.clock.fastForward(125000)
  const attempt = page.locator('[data-id="transactionAttemptGroup"]').last()
  await expect(attempt).toHaveAttribute('data-status', 'unknown')
  await expect(attempt.locator('[data-id="transactionAttemptRetry"]')).toHaveCount(0)
  return attempt
}

for (const found of [false, true]) {
  test(`QA250 #67 accepted receipt timeout ${found ? 'recovers a late success' : 'retains signed expiry'} without resubmitting`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    const attempt = await acceptedButUnconfirmed(page)
    await attempt.locator('[data-id="transactionAttemptCheckStatus"]').click()
    await expect(attempt).toContainText('Transaction not found on this node')
    await page.clock.fastForward(180000)
    if (found) await page.evaluate(() => { (window as any).__fullNodeStatusFixture.found = true })
    await attempt.locator('[data-id="transactionAttemptCheckStatus"]').click()
    if (found) {
      await expect(attempt).toHaveAttribute('data-status', 'success')
      await expect(page.locator('.instance')).toHaveCount(1)
    } else {
      await expect(attempt).toContainText('signed transaction has expired')
      await expect(attempt.locator('[data-id="transactionAttemptRetry"]')).toHaveCount(0)
    }
    const state = await page.evaluate(() => {
      const s = (window as any).__fullNodeStatusFixture
      return { signs: s.signCalls, sends: s.broadcasts, now: Date.now(), expiration: s.expiration, lookups: s.statusRpcCalls }
    })
    await info.attach('accepted-timeout-status-evidence', { body: JSON.stringify(state), contentType: 'application/json' })
    expect(state.now).toBeGreaterThanOrEqual(state.expiration)
    expect(state.signs).toBe(1); expect(state.sends).toBe(1)
  })
}
