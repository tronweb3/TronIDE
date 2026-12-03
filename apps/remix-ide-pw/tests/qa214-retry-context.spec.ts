import { test, expect } from '@playwright/test'
import { gotoHome } from './helpers'
import { MOCK_FULLNODE, compileStorageOnInjected } from './fixtures/qa100-pending-wallet'

for (const operation of ['deploy', 'call']) {
  for (const change of ['network', 'same context', 'account', 'away and back']) {
    test(`QA214 original retry context: ${operation}, ${change}`, async ({ page }, info) => {
      test.setTimeout(90000)
      await page.addInitScript({ content: MOCK_FULLNODE })
      await page.addInitScript(() => {
        const w = window as any; const s = w.__fullNodeStatusFixture; const wallet = w.tronWeb
        s.network = 'nile'; s.rejectNext = false; s.builds = []; s.signs = []
        const nile = '0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc'
        const shasta = '0000000000000000de1aa88295e1fcf982742f773e0419c5a9c134c994a9059e'
        wallet.trx.getBlock = async () => ({ blockID: s.network === 'nile' ? nile : shasta, block_header: { raw_data: {} } })
        const build = (kind: string, args: any[]) => {
          const tx = { txID: String(s.builds.length + 1).repeat(64), raw_data: { expiration: Date.now() + 60000 }, kind }
          s.builds.push({ kind, args, network: s.network }); return tx
        }
        wallet.transactionBuilder.createSmartContract = async (...args: any[]) => build('deploy', args)
        wallet.transactionBuilder.triggerSmartContract = async (...args: any[]) => ({ result: { result: true }, transaction: build('call', args) })
        wallet.trx.sign = async tx => {
          s.signCalls++; s.signs.push({ network: s.network, account: wallet.defaultAddress.base58, kind: tx.kind })
          if (s.rejectNext) { s.rejectNext = false; throw Object.assign(new Error('Transaction signature timed out. Try again.'), { code: 'WALLET_SIGN_TIMEOUT' }) }
          return { ...tx, signature: ['synthetic'] }
        }
        wallet.trx.sendRawTransaction = async tx => {
          s.broadcasts++; s.released[tx.txID] = s.revertNext ? 'REVERT' : 'SUCCESS'; s.revertNext = false
          return { result: true, transaction: { ...tx, contract_address: '41' + '1'.repeat(40) } }
        }
        s.switchNetwork = (network: string) => {
          s.network = network
          wallet.fullNode.host = network === 'nile' ? 'https://nile.trongrid.io' : 'https://api.shasta.trongrid.io'
          wallet.solidityNode.host = wallet.fullNode.host; wallet.eventServer.host = wallet.fullNode.host
          w.postMessage({ message: { action: 'setNode', data: { node: { fullNode: wallet.fullNode.host } } } }, '*')
          w.dispatchEvent(new Event('focus'))
        }
      })
      await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
      await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
      await gotoHome(page)
      await compileStorageOnInjected(page)
      if (operation === 'call') {
        await page.getByRole('button', { name: 'Deploy', exact: true }).click()
        await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
        await page.getByRole('button', { name: 'Expand Storage contract instance', exact: true }).click()
        await page.locator('#runTabView input[title="uint256 num"]').fill('214')
      }
      await page.evaluate(knownRevert => {
        const s = (window as any).__fullNodeStatusFixture
        s.rejectNext = !knownRevert; s.revertNext = knownRevert
      }, change === 'network')
      await page.getByRole('button', { name: operation === 'call' ? 'store' : 'Deploy', exact: true }).click()
      const retry = page.locator('[data-id="transactionAttemptRetry"]').last()
      await expect(retry).toBeVisible()
      const before = await page.evaluate(() => {
        const s = (window as any).__fullNodeStatusFixture
        return { signs: s.signCalls, sends: s.broadcasts, builds: s.builds.length }
      })
      if (change === 'network' || change === 'away and back') {
        await page.evaluate(() => (window as any).__fullNodeStatusFixture.switchNetwork('shasta'))
        await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText('shasta', { timeout: 20000 })
        if (change === 'away and back') {
          await page.evaluate(() => (window as any).__fullNodeStatusFixture.switchNetwork('nile'))
          await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText('nile', { timeout: 20000 })
        }
      } else if (change === 'account') {
        await page.evaluate(() => {
          const w = window as any
          w.tronWeb.defaultAddress = { base58: 'TLmSpi2A82pSZbivRTWLQx9YYDSs6twDLD', hex: '41' + '2'.repeat(40) }
          w.postMessage({ message: { action: 'accountsChanged', data: { address: w.tronWeb.defaultAddress.base58 } } }, '*')
          w.dispatchEvent(new Event('focus'))
        })
        await expect(page.locator('#txorigin')).toHaveValue('TLmSpi2A82pSZbivRTWLQx9YYDSs6twDLD', { timeout: 20000 })
      }
      await retry.click()
      await page.waitForFunction(count => (window as any).__fullNodeStatusFixture.signCalls > count || /Retry could not start/.test(document.querySelector('#journal')?.textContent || ''), before.signs)
      const after = await page.evaluate(() => {
        const s = (window as any).__fullNodeStatusFixture
        return { signs: s.signCalls, sends: s.broadcasts, builds: s.builds, signed: s.signs, journal: document.querySelector('#journal')?.textContent }
      })
      await info.attach('synthetic-wallet-evidence', { body: JSON.stringify({ operation, change, before, after }), contentType: 'application/json' })
      expect(after.signs).toBe(before.signs + (change === 'same context' ? 1 : 0))
      expect(after.builds.length).toBe(before.builds + (change === 'same context' ? 1 : 0))
      if (change !== 'same context') expect(after.sends).toBe(before.sends)
    })
  }
}

for (const failChunk of [false, true]) {
  test('QA214 adjacent unknown lookup remains read-only with cold chunk failure=' + failChunk, async ({ page }, info) => {
    test.setTimeout(90000)
    await page.addInitScript({ content: MOCK_FULLNODE })
    await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await gotoHome(page); await compileStorageOnInjected(page)
    await page.evaluate(() => {
      const w = window as any; const s = w.__fullNodeStatusFixture
      w.tronWeb.trx.sign = async tx => { s.signCalls++; return { ...tx, txID: '1'.repeat(64), signature: ['synthetic'] } }
      w.tronWeb.trx.sendRawTransaction = async () => { s.broadcasts++; throw new Error('Network Error') }
      s.release('1'.repeat(64), 'SUCCESS')
    })
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    const attempt = page.locator('[data-id="transactionAttemptGroup"]').last()
    await expect(attempt).toHaveAttribute('data-status', 'unknown')
    await expect(attempt.locator('[data-id="transactionAttemptRetry"]')).toHaveCount(0)
    let failures = 0
    if (failChunk) await page.route(/transaction-attempt-status\.[a-f0-9]+\.js$/, route => { failures++; return route.abort() })
    const check = attempt.locator('[data-id="transactionAttemptCheckStatus"]')
    if (failChunk) {
      await check.click()
      await expect(attempt).toContainText('Transaction status lookup failed. No transaction was sent.')
      await expect(check).toBeEnabled()
      expect(failures).toBe(1)
      expect(await page.evaluate(() => Object.values((window as any).__fullNodeStatusFixture.statusRpcCalls).length)).toBe(0)
      await page.unroute(/transaction-attempt-status\.[a-f0-9]+\.js$/)
    }
    await check.click()
    await expect(attempt).toHaveAttribute('data-status', 'success')
    const state = await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return { signs: s.signCalls, sends: s.broadcasts, lookups: s.statusRpcCalls } })
    expect(state.signs).toBe(1); expect(state.sends).toBe(1); expect(state.lookups['1'.repeat(64)]).toBeGreaterThan(0)
    await info.attach('cold-lookup-evidence', { body: JSON.stringify({ state, failures }), contentType: 'application/json' })
  })
}
