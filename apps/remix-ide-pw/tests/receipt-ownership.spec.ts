import fs from 'node:fs'
import { test, expect } from '@playwright/test'
import { dismissWelcomeModal } from './helpers'
import { MOCK_FULLNODE, compileStorageOnInjected, SUCCESS_TX } from './fixtures/qa100-pending-wallet'

const targetHash = '2'.repeat(64)
const foreignHash = '9'.repeat(64)
const foreignAddress = '41' + '9'.repeat(40)
const matchingAddress = '41' + '2'.repeat(40)

for (const foreignStatus of ['SUCCESS', 'REVERT']) {
  test('@gate injected ' + foreignStatus + ' receipt must belong to the broadcast hash', async ({ page }, info) => {
    test.setTimeout(120000)
    const configure = ({ targetHash, foreignHash, foreignAddress, matchingAddress, foreignStatus }) => {
      const w = window as any
      const s = w.__fullNodeStatusFixture
      const original = w.tronWeb.fullNode.request
      s.receiptMode = 'pending'
      s.foreignResponses = 0
      s.matchingResponses = 0
      s.receiptEvidence = []
      w.tronWeb.fullNode.request = async (path, payload) => {
        const requested = String(payload?.value || payload?.txID || '').replace(/^0x/, '')
        if (path !== 'wallet/gettransactioninfobyid' || requested !== targetHash) return original(path, payload)
        s.rpcPaths.push(path)
        s.statusRpcCalls[requested] = (s.statusRpcCalls[requested] || 0) + 1
        if (s.receiptMode === 'pending') return {}
        const foreign = s.receiptMode === 'foreign'
        const receipt = { id: foreign ? foreignHash : targetHash, blockNumber: 7001, fee: 123, contract_address: foreign ? foreignAddress : matchingAddress, contractResult: [''], receipt: { result: foreign ? foreignStatus : 'SUCCESS' } }
        if (foreign) s.foreignResponses++; else s.matchingResponses++
        s.receiptEvidence.push({ requested, returned: receipt, at: Date.now() })
        return receipt
      }
    }
    await page.addInitScript({ content: MOCK_FULLNODE + ';(' + configure.toString() + ')(' + JSON.stringify({ targetHash, foreignHash, foreignAddress, matchingAddress, foreignStatus }) + ')' })
    await page.route('https://nile.trongrid.io/**', route => route.abort())
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)
    await compileStorageOnInjected(page)
    // Normal public Deploy control, with a matching transaction receipt.
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
    await page.evaluate(id => (window as any).__fullNodeStatusFixture.release(id, 'SUCCESS'), SUCCESS_TX)
    await expect(page.locator('.instance')).toHaveCount(1, { timeout: 20000 })
    await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
    const normal = { instanceIDs: await page.locator('.instance').evaluateAll(es => es.map(e => e.id)), history: await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]')) }
    fs.writeFileSync(info.outputPath('normal-control.json'), JSON.stringify(normal, null, 2))
    // Only the FullNode response ID/address changes; no product entry point is invoked privately.
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(2)
    await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'pending')
    await page.evaluate(() => { (window as any).__fullNodeStatusFixture.receiptMode = 'foreign' })
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.foreignResponses)).toBeGreaterThan(0)
    await page.waitForTimeout(700)
    const snapshot = async () => ({
      uiStatus: await page.locator('[data-id="transactionAttemptGroup"]').last().getAttribute('data-status'),
      instanceIDs: await page.locator('.instance').evaluateAll(es => es.map(e => e.id)),
      journal: await page.locator('#journal').innerText(),
      boundary: await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return { broadcasts: s.broadcasts, signCalls: s.signCalls, foreignResponses: s.foreignResponses, matchingResponses: s.matchingResponses, receiptEvidence: s.receiptEvidence, history: JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]') } })
    })
    const afterForeign = await snapshot()
    await page.screenshot({ path: info.outputPath('foreign-receipt.png') })
    // Release the legitimate result, without another signature/broadcast, then observe recovery.
    await page.evaluate(() => { (window as any).__fullNodeStatusFixture.receiptMode = 'matching' })
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.matchingResponses)).toBeGreaterThan(0)
    await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
    const afterMatchingRelease = await snapshot()
    await page.screenshot({ path: info.outputPath('matching-release.png') })
    fs.writeFileSync(info.outputPath('receipt-observation.json'), JSON.stringify({ foreignStatus, targetHash, foreignHash, foreignAddress, matchingAddress, normal, afterForeign, afterMatchingRelease, scope: 'Public deployed UI; synthetic wallet/FullNode only. No real signature, broadcast or node. Two explicit deployments: normal control plus isolated faulty-receipt case. Matching recovery only changes the fixture response, never resubmits.' }, null, 2))
    expect(afterForeign.instanceIDs, 'A foreign receipt must not register an unrelated contract instance').toHaveLength(1)
    expect(afterForeign.uiStatus, 'Unrelated SUCCESS receipt cannot settle the requested hash').toBe('pending')
    expect(afterMatchingRelease.boundary.matchingResponses, 'Real matching receipt should still be consumed').toBeGreaterThan(0)
    expect(afterMatchingRelease.instanceIDs).toHaveLength(2)
    expect(afterMatchingRelease.instanceIDs).toContain('instance0x' + '2'.repeat(40))
    expect(afterMatchingRelease.instanceIDs).not.toContain('instance0x' + '9'.repeat(40))
    expect(afterMatchingRelease.boundary.broadcasts).toBe(2)
  })
}
