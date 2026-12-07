import { Trx } from 'tronweb'
import { test, expect, Page } from '@playwright/test'
import { gotoHome, expandRunModule } from './helpers'
import { MOCK_FULLNODE, SUCCESS_TX, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'

// Only wallet and RPC boundaries are synthetic. The unknown record is produced
// by a real UI deployment, survives reload, and is queried through History.
async function unknownHistoryAfterReload (page: Page, locale = 'en') {
  await page.addInitScript({
    content: MOCK_FULLNODE + `
    ;(() => {
      const state = window.__fullNodeStatusFixture
      state.found = false
      const getTransaction = new Function('return ({' + ${JSON.stringify(Trx.prototype.getTransaction.toString())} + '}).getTransaction')()
      window.tronWeb.trx.getTransaction = getTransaction.bind({ tronWeb: { fullNode: { request: async () => {
        if (state.transportFailure) throw new Error('Synthetic connection failure')
        return state.found ? { txID: '${SUCCESS_TX}' } : {}
      } } } })
      window.tronWeb.trx.sign = async transaction => {
        state.signCalls++
        return { ...transaction, txID: '${SUCCESS_TX}', signature: ['synthetic'] }
      }
      window.tronWeb.trx.sendRawTransaction = async () => {
        state.broadcasts++
        throw new Error('Network Error')
      }
      window.tronWeb.trx.getUnconfirmedTransactionInfo = async hash => {
        state.statusRpcCalls[hash] = (state.statusRpcCalls[hash] || 0) + 1
        if (!state.found) return {}
        return { id: hash, blockNumber: 7000, receipt: { result: state.result },
          ...(state.result === 'SUCCESS' ? { contract_address: '41' + '1'.repeat(40) } : {}) }
      }
      state.historyRecoveryFixture = true
    })()
  `
  })
  await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.historyRecoveryFixture)).toBe(true)
  await compileStorageOnInjected(page)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'unknown')
  const before = await page.evaluate(hash => ({
    signs: (window as any).__fullNodeStatusFixture.signCalls,
    broadcasts: (window as any).__fullNodeStatusFixture.broadcasts,
    row: JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]').find(row => row.hash === hash)
  }), SUCCESS_TX)
  expect(before.signs).toBe(1); expect(before.broadcasts).toBe(1)
  expect(before.row.hash).toBe(SUCCESS_TX)
  expect(['unknown', 'pending', 'broadcast']).toContain(before.row.lifecycleStatus)
  if (locale !== 'en') await page.locator('#headerInterfaceLanguage').selectOption(locale)
  await gotoHome(page)
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  const environment = page.locator('#selectExEnvOptions')
  if (await environment.inputValue() !== 'injected') await environment.selectOption('injected')
  await expect.poll(() => page.locator('#txorigin option').count()).toBeGreaterThan(0)
  await expandRunModule(page, 'transactionHistoryCard')
  const row = page.locator('[data-id="transactionHistoryRow"]').filter({ hasText: SUCCESS_TX })
  await expect(row).toHaveCount(1)
  if (!await row.getAttribute('open').then(value => value !== null)) await row.locator('summary').click()
  await expect(row.locator('[data-id="transactionHistoryCheckStatus"]')).toBeVisible()
  return { row, before }
}

const safetyMessages = {
  en: ['Transaction not found on this node. Verify the original hash and network; do not resubmit blindly.', 'No final receipt was confirmed. Do not resubmit; check this transaction again later.'],
  'zh-CN': ['此节点未找到该交易。请核对原交易哈希和网络，勿盲目重新发送。', '尚未确认最终回执。请勿重新发送，稍后再次查询这笔交易。'],
  'zh-TW': ['此節點未找到該交易。請核對原交易雜湊和網路，勿盲目重新傳送。', '尚未確認最終回執。請勿重新傳送，稍後再次查詢這筆交易。']
}
for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
  test(`QA214 cold history safety feedback is localized in ${locale} without an attempt card`, async ({ page }) => {
    const { row } = await unknownHistoryAfterReload(page, locale)
    await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(0)
    expect(await page.evaluate(() => performance.getEntriesByType('resource').some(r => /transaction-attempt-status\./.test(r.name)))).toBe(false)
    const check = row.locator('[data-id="transactionHistoryCheckStatus"]')
    const status = row.locator('[data-id="transactionHistoryLookupStatus"]')
    await check.click(); await expect(status).toHaveText(safetyMessages[locale][0])
    await page.evaluate(() => { (window as any).__fullNodeStatusFixture.transportFailure = true })
    await check.click(); await expect(status).toHaveText(safetyMessages[locale][1])
    expect(await page.evaluate(() => {
      const s = (window as any).__fullNodeStatusFixture
      return [s.signCalls, s.broadcasts]
    })).toEqual([0, 0])
    if (locale === 'zh-CN') {
      await page.locator('#headerInterfaceLanguage').selectOption('zh-TW')
      await expect(status).toHaveText(safetyMessages['zh-TW'][1])
    }
  })
}

test('QA214 cold history lookup handler load failure sends no RPC and can retry', async ({ page }) => {
  const { row } = await unknownHistoryAfterReload(page, 'zh-CN')
  const chunk = '**/transaction-attempt-status.*.js'
  await page.route(chunk, route => route.abort())
  const check = row.locator('[data-id="transactionHistoryCheckStatus"]')
  await check.click()
  await expect(row.locator('[data-id="transactionHistoryLookupStatus"]')).toHaveText('查询交易状态失败，未发送任何交易。')
  await expect(check).toBeEnabled()
  expect(await page.evaluate(() => Object.keys((window as any).__fullNodeStatusFixture.statusRpcCalls).length)).toBe(0)
  await page.unroute(chunk)
  await check.click()
  await expect(row.locator('[data-id="transactionHistoryLookupStatus"]')).toHaveText(safetyMessages['zh-CN'][0])
  expect(await page.evaluate(() => {
    const s = (window as any).__fullNodeStatusFixture
    return [s.signCalls, s.broadcasts]
  })).toEqual([0, 0])
})

for (const result of ['SUCCESS', 'REVERT']) {
  test(`QA250 #51 reloaded unknown history queries ${result} without signing or resending`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(120000)
    const { row, before } = await unknownHistoryAfterReload(page)
    const check = row.locator('[data-id="transactionHistoryCheckStatus"]')
    await check.click()
    await expect(row).toContainText('Transaction not found on this node')
    await page.evaluate(() => { (window as any).__fullNodeStatusFixture.transportFailure = true })
    await check.click()
    await expect(row).toContainText('No final receipt was confirmed')
    await page.evaluate(result => {
      const state = (window as any).__fullNodeStatusFixture
      state.transportFailure = false; state.found = true; state.result = result
    }, result)
    await check.click()
    await expect(row.locator('summary')).toContainText(result === 'SUCCESS' ? 'Success' : 'Failed')
    await expect(check).toHaveCount(0)
    const after = await page.evaluate(hash => ({
      signs: (window as any).__fullNodeStatusFixture.signCalls,
      broadcasts: (window as any).__fullNodeStatusFixture.broadcasts,
      reads: (window as any).__fullNodeStatusFixture.statusRpcCalls[hash],
      row: JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]').find(row => row.hash === hash)
    }), SUCCESS_TX)
    expect(after.signs).toBe(0); expect(after.broadcasts).toBe(0); expect(after.reads).toBe(3)
    expect(after.row.status).toBe(result === 'SUCCESS' ? 'success' : 'failed')
    expect(after.row.workspace).toBe(before.row.workspace); expect(after.row.from).toBe(before.row.from)
    await info.attach('history-read-only-recovery', { body: JSON.stringify({ before, after }), contentType: 'application/json' })
    await gotoHome(page)
    const saved = await page.evaluate(hash => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]').find(row => row.hash === hash), SUCCESS_TX)
    expect(saved).toEqual(after.row)
  })
}
