import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, expandRunModule } from './helpers'
import { MOCK_FULLNODE, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'

async function setup (page: Page, outcome: string) {
  await page.addInitScript({ content: MOCK_FULLNODE })
  await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await compileStorageOnInjected(page)
  await page.evaluate(outcome => {
    const w = window as any; const s = w.__fullNodeStatusFixture
    s.recover = false; s.providerReceipts = []
    w.tronWeb.trx.sign = async transaction => {
      const id = ++s.signCalls
      return { ...transaction, txID: String(id).repeat(64), raw_data: { ...transaction.raw_data, expiration: Date.now() + 60000 }, signature: ['synthetic'] }
    }
    w.tronWeb.trx.sendRawTransaction = async transaction => {
      s.broadcasts++
      if (s.broadcasts === 2) throw new Error('Network Error')
      return { result: true, transaction }
    }
    w.tronWeb.trx.getUnconfirmedTransactionInfo = async queryId => {
      const id = queryId.replace(/^0x/i, '')
      s.statusRpcCalls[id] = (s.statusRpcCalls[id] || 0) + 1
      if (id === '2'.repeat(64) && !s.recover) return {}
      const receipt = {
        id,
        blockNumber: 7000,
        fee: 123,
        contract_address: '41' + id[0].repeat(40),
        receipt: { result: id === '1'.repeat(64) ? 'SUCCESS' : outcome },
        log: [{ address: '1'.repeat(40), topics: ['2'.repeat(64)], data: '0'.repeat(64) }]
      }
      s.providerReceipts.push(receipt)
      return receipt
    }
  }, outcome)
}

for (const outcome of ['SUCCESS', 'OUT_OF_ENERGY']) {
  test(`QA250 #66 recovered ${outcome} exports the normal receipt hex format without resending`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    await setup(page, outcome)
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    const attempts = page.locator('[data-id="transactionAttemptGroup"]')
    await expect(attempts).toHaveCount(1)
    await expect(attempts.first()).toHaveAttribute('data-status', 'success')
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect(attempts).toHaveCount(2)
    await expect(attempts.last()).toHaveAttribute('data-status', 'unknown')
    await expect(attempts.last().locator('[data-id="transactionAttemptRetry"]')).toHaveCount(0)
    await page.evaluate(() => { (window as any).__fullNodeStatusFixture.recover = true })
    await attempts.last().locator('[data-id="transactionAttemptCheckStatus"]').click()
    await expect(attempts.last()).toHaveAttribute('data-status', outcome === 'SUCCESS' ? 'success' : 'error')
    await expandRunModule(page, 'transactionHistoryCard')
    const downloading = page.waitForEvent('download')
    await page.locator('[data-id="transactionHistoryExport"]').click()
    const exported = JSON.parse(await readFile((await (await downloading).path())!, 'utf8'))
    expect(exported).toMatchObject({ schemaVersion: 1, provider: 'injected', networkId: 'nile' })
    const rows = exported.entries
    const normal = rows.find(row => row.hash === '1'.repeat(64))
    const recovered = rows.find(row => row.hash === '2'.repeat(64))
    const state = await page.evaluate(() => {
      const s = (window as any).__fullNodeStatusFixture
      return { signs: s.signCalls, sends: s.broadcasts, receipts: s.providerReceipts }
    })
    await info.attach('normal-and-recovered-public-export', { body: JSON.stringify({ rows, state }), contentType: 'application/json' })
    const expected = [{ index: 0, address: '0x' + '1'.repeat(40), topics: ['0x' + '2'.repeat(64)], data: '0x' + '0'.repeat(64), eventName: null, truncated: false }]
    expect(normal.logs).toEqual(expected)
    expect(recovered.logs).toEqual(expected)
    expect(recovered.eventCount).toBe(1)
    expect(recovered.status).toBe(outcome === 'SUCCESS' ? 'success' : 'failed')
    expect(normal.contractAddress).toBe('0x' + '1'.repeat(40))
    if (outcome === 'SUCCESS') expect(recovered.contractAddress).toBe('0x' + '2'.repeat(40))
    expect(state.signs).toBe(2); expect(state.sends).toBe(2)
    // The separate legacy TxListener also asks for normal receipts and mutates
    // its own response. This regression covers the recovery lookup's response;
    // the source suite independently checks the normal runner's input too.
    const recoveredReceipts = state.receipts.filter(receipt => receipt.id === '2'.repeat(64))
    expect(recoveredReceipts.length).toBeGreaterThan(0)
    for (const receipt of recoveredReceipts) {
      expect(receipt.log[0].address).toBe('1'.repeat(40))
      expect(receipt.log[0].topics).toEqual(['2'.repeat(64)])
      expect(receipt.contract_address).toBe('41' + receipt.id[0].repeat(40))
    }
  })
}
