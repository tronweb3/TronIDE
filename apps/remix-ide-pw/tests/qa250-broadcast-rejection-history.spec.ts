import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, expandRunModule } from './helpers'
import { MOCK_FULLNODE, SUCCESS_TX, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'

for (const code of ['SIGERROR', 'CONTRACT_VALIDATE_ERROR', 'NETWORK_ERROR']) {
  test(`QA250 #68 ${code} card and exported history agree without resubmitting`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    await page.addInitScript({ content: MOCK_FULLNODE })
    await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await gotoHome(page)
    await compileStorageOnInjected(page)
    await page.evaluate(({ hash, code }) => {
      const w = window as any; const s = w.__fullNodeStatusFixture
      w.tronWeb.trx.sign = async transaction => {
        s.signCalls++
        return { ...transaction, txID: hash, signature: ['synthetic'] }
      }
      w.tronWeb.trx.sendRawTransaction = async () => {
        s.broadcasts++
        if (code === 'NETWORK_ERROR') throw new Error('Network Error')
        return { result: false, code, message: 'provider-private-detail' }
      }
    }, { hash: SUCCESS_TX, code })
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    const uncertain = code === 'NETWORK_ERROR'
    const attempt = page.locator('[data-id="transactionAttemptGroup"]').last()
    await expect(attempt).toHaveAttribute('data-status', uncertain ? 'unknown' : 'error')
    if (uncertain) await expect(attempt.locator('[data-id="transactionAttemptRetry"]')).toHaveCount(0)
    await expandRunModule(page, 'transactionHistoryCard')
    const downloading = page.waitForEvent('download')
    await page.locator('[data-id="transactionHistoryExport"]').click()
    const exported = JSON.parse(await readFile((await (await downloading).path())!, 'utf8'))
    expect(exported).toMatchObject({ schemaVersion: 1, provider: 'injected', networkId: 'nile' })
    expect(exported.entries).toHaveLength(1)
    const row = exported.entries[0]
    const state = await page.evaluate(() => {
      const s = (window as any).__fullNodeStatusFixture
      return { signs: s.signCalls, sends: s.broadcasts, lookups: s.statusRpcCalls }
    })
    await info.attach('card-history-rejection-evidence', { body: JSON.stringify({ code, row, state }), contentType: 'application/json' })
    expect(row.status).toBe(uncertain ? 'unknown' : 'failed')
    expect(row.lifecycleStatus).toBe(uncertain ? 'unknown' : 'failed')
    if (uncertain) expect(row.hash).toBe(SUCCESS_TX)
    else {
      expect(row.hash).toBeNull()
      expect(row.evidence).toMatchObject({ source: 'broadcast-rejected', receiptResult: code })
      expect(row.error).toBe(code)
      expect(row.blockNumber).toBeUndefined()
      expect(row.actualFeeSun).toBeUndefined()
    }
    expect(JSON.stringify(row)).not.toContain('provider-private-detail')
    expect(state.signs).toBe(1); expect(state.sends).toBe(1)
  })
}
