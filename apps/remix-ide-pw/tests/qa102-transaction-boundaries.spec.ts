import fs from 'node:fs'
import { test, expect, Page, TestInfo } from '@playwright/test'
import { ethers } from 'ethers'
import { dismissWelcomeModal, ensureSidePanel, expandRunModule } from './helpers'
import { ACCOUNT, MOCK_FULLNODE, SUCCESS_TX } from './fixtures/qa100-pending-wallet'

const SOURCE = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract ProbeBox { uint public value; function set(uint x) public {value=x;} }'
const UUPS_SOURCE = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\nabstract contract UUPSUpgradeable { function upgradeTo(address) external {} }\ncontract UpgradeTarget is UUPSUpgradeable {}'
const COLD_UUPS_SOURCE = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\nabstract contract UUPSUpgradeable { function upgradeTo(address) external {} }\ncontract UpgradeTarget is UUPSUpgradeable { uint public value; function initialize() external { value = 42; } }'
const PROXY = 'TLmSpi2A82pSZbivRTWLQx9YYDSs6twDLD'
const variants = ['control', 'changed']
test.setTimeout(180000)

// All injected behavior is confined to a synthetic wallet / node boundary.
// Product runner, UI, compilation, journal, and history are unmodified.
function configure ({ family, variant, modern }) {
  const w = window as any
  const s = w.__fullNodeStatusFixture
  const original = w.tronWeb
  s.family = family
  s.variant = variant
  s.events = []
  s.signed = []
  s.sent = []
  s.upgradeCalls = []
  s.constantCalls = []
  s.builds = 0
  s.genesisHeld = false
  s.genesisResolvers = []
  s.activeProvider = 'original'
  s.failedUpgrade = false
  s.currentNetwork = 'nile'
  const nile = '0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc'
  const shasta = '0000000000000000de1aa88295e1fcf982742f773e0419c5a9c134c994a9059e'
  const event = (stage, fields = {}) => s.events.push({ stage, at: performance.now(), activeProvider: s.activeProvider, network: s.currentNetwork, ...fields })
  const newTx = (kind, options) => {
    const txID = String(++s.builds).repeat(64)
    event('built', { txID, kind, options })
    return { txID, raw_data: { timestamp: Date.now(), expiration: Date.now() + 60000 }, visible: true, __kind: kind }
  }
  original.transactionBuilder.createSmartContract = async options => newTx('deploy', options)
  original.transactionBuilder.triggerSmartContract = async (address, selector, options) => {
    if (options?._isConstant) {
      s.constantCalls.push({ address, selector, options, network: s.currentNetwork })
      return { result: { result: true }, constant_result: [modern] }
    }
    s.upgradeCalls.push({ address, selector, options, network: s.currentNetwork })
    return { result: { result: true }, transaction: newTx('upgrade', { address, selector, ...options }) }
  }
  original.trx.getBlock = async () => {
    if (family === 'provider-await' && s.genesisHeld) {
      event('genesis-held')
      return new Promise(resolve => s.genesisResolvers.push(() => resolve({ blockID: nile, block_header: { raw_data: {} } })))
    }
    return { blockID: s.currentNetwork === 'shasta' ? shasta : nile, block_header: { raw_data: {} } }
  }
  original.trx.sign = async tx => {
    s.signCalls++
    event('sign', { txID: tx.txID, kind: tx.__kind })
    if (family === 'uups-retry' && tx.__kind === 'upgrade' && !s.failedUpgrade) {
      s.failedUpgrade = true
      event('signature-timeout', { txID: tx.txID })
      throw Object.assign(new Error('Transaction signature timed out. Try again.'), { code: 'WALLET_SIGN_TIMEOUT' })
    }
    const signed = { ...tx, signature: ['synthetic-signature'] }
    s.signed.push({ txID: signed.txID, kind: tx.__kind, network: s.currentNetwork })
    if (family === 'provider-await') {
      // A same-chain endpoint failover makes the product perform a fresh
      // post-sign genesis check instead of accepting its prior cached result.
      original.fullNode.host = 'https://nile-alt.synthetic.invalid'
      original.solidityNode.host = original.fullNode.host
      s.genesisHeld = true
    }
    return signed
  }
  original.trx.sendRawTransaction = async tx => {
    s.broadcasts++
    const item = { txID: tx.txID, kind: tx.__kind, through: 'original', activeProvider: s.activeProvider, network: s.currentNetwork, providerEndpoint: original.fullNode.host }
    s.sent.push(item)
    event('broadcast-accepted', item)
    s.released[tx.txID] = 'SUCCESS'
    if (family === 'broadcast-unknown' && variant !== 'control') {
      event('broadcast-response-lost', { txID: tx.txID })
      throw new TypeError('Failed to fetch')
    }
    return { result: true, transaction: { ...tx, contract_address: '41' + '1'.repeat(40) } }
  }
  const oldRequest = original.fullNode.request
  original.fullNode.request = async (path, payload) => {
    if (path === 'wallet/gettransactioninfobyid') {
      const id = String(payload?.value || payload?.txID || '').replace(/^0x/, '')
      s.statusRpcCalls[id] = (s.statusRpcCalls[id] || 0) + 1
      event('receipt-query', { txID: id })
      if (!s.released[id]) return {}
      return { id, blockNumber: 7001, fee: 123, contract_address: '41' + '1'.repeat(40), contractResult: [''], receipt: { result: s.released[id] } }
    }
    return oldRequest(path, payload)
  }
  s.releaseGenesis = (replace) => {
    if (replace) {
      const next = {
        ...original,
        defaultAddress: { base58: 'TLmSpi2A82pSZbivRTWLQx9YYDSs6twDLD', hex: '41' + '2'.repeat(40) },
        fullNode: { ...original.fullNode, host: 'https://api.shasta.trongrid.io' },
        solidityNode: { host: 'https://api.shasta.trongrid.io' },
        trx: {
          ...original.trx,
          getBlock: async () => ({ blockID: shasta, block_header: { raw_data: {} } }),
          sendRawTransaction: async tx => { s.sent.push({ txID: tx.txID, through: 'replacement' }); throw new Error('Unexpected replacement-provider broadcast') }
        }
      }
      next.trx.tronWeb = next
      w.tronWeb = next
      w.tronLink.tronWeb = next
      s.activeProvider = 'replacement'
      s.currentNetwork = 'shasta'
      event('provider-replaced')
    }
    s.genesisHeld = false
    event('genesis-release')
    s.genesisResolvers.splice(0).forEach(resolve => resolve())
  }
  s.switchToShasta = () => {
    s.currentNetwork = 'shasta'
    original.fullNode.host = 'https://api.shasta.trongrid.io'
    original.solidityNode.host = original.fullNode.host
    original.eventServer.host = original.fullNode.host
    event('network-switch')
    w.postMessage({ message: { action: 'setNode', data: { node: { fullNode: original.fullNode.host } } } }, '*')
    w.dispatchEvent(new Event('focus'))
  }
}

async function boot (page: Page, family: string, variant: string, info: TestInfo) {
  const errors: string[] = []
  page.on('pageerror', err => errors.push(String(err)))
  await page.addInitScript({ content: MOCK_FULLNODE + ';(' + configure.toString() + ')(' + JSON.stringify({ family, variant, modern: ethers.utils.defaultAbiCoder.encode(['string'], ['5.0.0']).slice(2) }) + ')' })
  await page.route(/https:\/\/([^/]*trongrid\.io|[^/]*synthetic\.invalid)\//, route => route.abort())
  // Compiler bootstrap is not the subject here. Actual same-origin builtin solc
  // still compiles the provided source; isolate only external catalog/CDN.
  await page.route(/https:\/\/(binaries\.soliditylang\.org|solc-bin\.ethereum\.org|tron-us\.github\.io)\//, route => route.abort())
  const isProxy = family.startsWith('uups-')
  const source = family === 'uups-cold' ? COLD_UUPS_SOURCE : (isProxy ? UUPS_SOURCE : SOURCE)
  const proxyFlag = family === 'uups-cold' ? '&deployProxy=true' : (isProxy ? '&upgradeProxy=true' : '')
  await page.goto('/#code=' + encodeURIComponent(Buffer.from(source).toString('base64')) + proxyFlag, { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect(page.locator('#txorigin')).toHaveValue(ACCOUNT)
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  const selector = page.locator('#versionSelector')
  await expect(selector).toBeEnabled({ timeout: 30000 })
  if (await selector.inputValue() !== 'builtin') await selector.selectOption('builtin')
  const compile = page.locator('[data-id="compilerContainerCompileBtn"]')
  await expect(compile.locator('[aria-label="compiler is loading"]')).toHaveCount(0, { timeout: 45000 })
  await expect(compile).toBeEnabled({ timeout: 45000 })
  await compile.click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText(isProxy ? 'UpgradeTarget' : 'ProbeBox', { timeout: 60000 })
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption(isProxy ? 'UpgradeTarget' : 'ProbeBox')
  return errors
}

async function observe (page: Page, info: TestInfo, errors: string[]) {
  const state = await page.evaluate(() => {
    const s = (window as any).__fullNodeStatusFixture
    return {
      family: s.family,
      variant: s.variant,
      events: s.events,
      signed: s.signed,
      sent: s.sent,
      broadcasts: s.broadcasts,
      signCalls: s.signCalls,
      builds: s.builds,
      constantCalls: s.constantCalls,
      upgradeCalls: s.upgradeCalls,
      statusRpcCalls: s.statusRpcCalls,
      journal: document.querySelector('#journal')?.textContent,
      attempts: [...document.querySelectorAll('[data-id="transactionAttemptGroup"]')].map(el => ({ status: el.getAttribute('data-status'), text: el.textContent })),
      history: JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1') || '[]'),
      network: document.querySelector('[data-id="settingsNetworkEnv"]')?.textContent,
      modal: document.querySelector('[data-id="modalDialogContainer"]')?.textContent,
      instances: document.querySelectorAll('.instance').length
    }
  })
  fs.writeFileSync(info.outputPath('observed.json'), JSON.stringify({ ...state, errors }, null, 2))
  await page.screenshot({ path: info.outputPath('observed.png') })
  return state
}

for (const variant of variants) {
  test('submission response uncertainty ' + variant, { tag: '@gate' }, async ({ page }, info) => {
    const errors = await boot(page, 'broadcast-unknown', variant, info)
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
    await expect(page.locator('[data-id="transactionAttemptGroup"]')).not.toHaveAttribute('data-status', 'pending')
    const state = await observe(page, info, errors)
    expect(state.signed[0].txID).toBe(SUCCESS_TX)
    if (variant === 'control') {
      expect(state.attempts[0].status).toBe('success')
      expect(state.history).toEqual(expect.arrayContaining([expect.objectContaining({ hash: SUCCESS_TX, status: 'success' })]))
    } else {
      // A dropped reply cannot prove rejection. Preserve signed identity and
      // unknown / reconciliation semantics instead of presenting definite fail.
      expect(state.attempts[0].status).toBe('unknown')
      expect(state.history).toEqual(expect.arrayContaining([expect.objectContaining({ hash: SUCCESS_TX, status: 'unknown' })]))
      expect(state.statusRpcCalls[SUCCESS_TX] || 0).toBe(0)
      await expect(page.locator('[data-id="transactionAttemptRetry"]')).toHaveCount(0)
      // The actual history consumer retains the same identifier on reload and
      // offers a correctly scoped explorer lookup rather than another send.
      await page.reload({ waitUntil: 'domcontentloaded' })
      await dismissWelcomeModal(page)
      await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
      // Reload intentionally returns to the safe VM default. Select the
      // original public environment before asking its scoped history to render.
      await page.locator('#selectExEnvOptions').selectOption('injected')
      await expect(page.locator('#txorigin')).toHaveValue(ACCOUNT)
      await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText('nile')
      await expandRunModule(page, 'transactionHistoryCard')
      const row = page.locator('[data-id="transactionHistoryRow"]').filter({ hasText: 'ProbeBox' })
      await row.locator('summary').click()
      await expect(row).toContainText(SUCCESS_TX)
      await expect(row).toContainText('Unknown')
      await expect(row.getByRole('link', { name: 'Open in TronScan' })).toHaveAttribute('href', 'https://nile.tronscan.org/#/transaction/' + SUCCESS_TX)
      await page.screenshot({ path: info.outputPath('unknown-history-reloaded.png') })
    }
  })

  test('provider rebind during post-sign validation ' + variant, { tag: '@gate' }, async ({ page }, info) => {
    const errors = await boot(page, 'provider-await', variant, info)
    await page.getByRole('button', { name: 'Deploy', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.genesisResolvers.length)).toBeGreaterThan(0)
    await page.evaluate(replace => (window as any).__fullNodeStatusFixture.releaseGenesis(replace), variant !== 'control')
    await expect(page.locator('[data-id="transactionAttemptGroup"]')).not.toHaveAttribute('data-status', 'pending')
    const state = await observe(page, info, errors)
    expect(state.signCalls).toBe(1)
    expect(state.broadcasts).toBe(variant === 'control' ? 1 : 0)
  })

  test('UUPS terminal retry context ownership ' + variant, { tag: '@gate' }, async ({ page }, info) => {
    const errors = await boot(page, 'uups-retry', variant, info)
    await expect(page.locator('[data-id="uupsUpgradeProxyToggle"]')).toBeChecked()
    await page.locator('[data-id="uupsProxyAddress"]').fill(PROXY)
    await page.getByRole('button', { name: 'Upgrade Proxy', exact: true }).click()
    await page.getByRole('button', { name: 'Proceed', exact: true }).click()
    const retry = page.locator('[data-id="transactionAttemptRetry"]')
    await expect(retry).toBeVisible({ timeout: 30000 })
    expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
    if (variant !== 'control') {
      await page.evaluate(() => (window as any).__fullNodeStatusFixture.switchToShasta())
      await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText('shasta', { timeout: 20000 })
    }
    await retry.click()
    await page.waitForFunction(() => {
      const s = (window as any).__fullNodeStatusFixture
      return s.broadcasts > 1 || /Retry could not start/.test(document.querySelector('#journal')?.textContent || '')
    }, undefined, { timeout: 15000 })
    const state = await observe(page, info, errors)
    if (variant === 'control') {
      expect(state.broadcasts).toBe(2)
      expect(state.sent[1].kind).toBe('upgrade')
      expect(state.sent[1].network).toBe('nile')
    } else {
      expect(state.broadcasts, 'Retry must not send an old-Nile proxy and implementation on Shasta').toBe(1)
      expect(state.signCalls).toBe(2)
      expect(state.constantCalls).toHaveLength(1)
      expect(state.journal).toMatch(/Start a new (?:transaction|proxy operation)/)
    }
  })
}

for (const variant of variants) {
  test('UUPS original account across implementation receipt ' + variant, { tag: '@gate' }, async ({ page }, info) => {
    const errors = await boot(page, 'uups-retry', variant, info)
    await page.evaluate(() => {
      const w = window as any
      const s = w.__fullNodeStatusFixture
      // This probe has no signature failure or manual Retry. Hold only the
      // already-broadcast implementation's mined receipt at the node boundary.
      s.failedUpgrade = true
      s.releaseImplementation = false
      s.heldImplementationQueries = 0
      s.signAccounts = []
      s.sendAccounts = []
      const nodeRequest = w.tronWeb.fullNode.request
      w.tronWeb.fullNode.request = async (path, payload) => {
        const id = String(payload?.value || payload?.txID || '').replace(/^0x/, '')
        if (path === 'wallet/gettransactioninfobyid' && id === '1'.repeat(64) && !s.releaseImplementation) {
          s.heldImplementationQueries++
          return {}
        }
        return nodeRequest(path, payload)
      }
      const sign = w.tronWeb.trx.sign
      w.tronWeb.trx.sign = async tx => {
        s.signAccounts.push({ account: w.tronWeb.defaultAddress.base58, txID: tx.txID, kind: tx.__kind, at: performance.now() })
        return sign(tx)
      }
      const send = w.tronWeb.trx.sendRawTransaction
      w.tronWeb.trx.sendRawTransaction = async tx => {
        s.sendAccounts.push({ account: w.tronWeb.defaultAddress.base58, txID: tx.txID, kind: tx.__kind, at: performance.now() })
        return send(tx)
      }
    })
    await expect(page.locator('[data-id="uupsUpgradeProxyToggle"]')).toBeChecked()
    await page.locator('[data-id="uupsProxyAddress"]').fill(PROXY)
    await page.getByRole('button', { name: 'Upgrade Proxy', exact: true }).click()
    await page.getByRole('button', { name: 'Proceed', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(1)
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.heldImplementationQueries)).toBeGreaterThan(0)
    if (variant !== 'control') {
      await page.evaluate(account => {
        const w = window as any
        const s = w.__fullNodeStatusFixture
        w.tronWeb.defaultAddress = { base58: account, hex: '41' + '2'.repeat(40) }
        s.events.push({ stage: 'account-switch-after-broadcast', account, at: performance.now(), network: s.currentNetwork })
        w.dispatchEvent(new Event('focus'))
      }, PROXY)
      // Actual account polling and real DOM must acknowledge the changed
      // identity before the old operation receives its implementation address.
      await expect(page.locator('#txorigin')).toHaveValue(PROXY)
      await expect(page.locator('[data-id="settingsNetworkEnv"]')).toContainText('nile')
    }
    await page.evaluate(() => {
      const s = (window as any).__fullNodeStatusFixture
      s.events.push({ stage: 'release-implementation-receipt', at: performance.now(), network: s.currentNetwork })
      s.releaseImplementation = true
    })
    await expect(page.locator('[data-id="transactionAttemptGroup"]').first()).toHaveAttribute('data-status', 'success')
    if (variant === 'control') {
      await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(2)
      await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
    } else {
      // The completion callback and second-step call occur in the same task;
      // leave one account-poll tick to catch any queued follow-up transaction.
      await page.waitForTimeout(1200)
    }
    const state = await observe(page, info, errors)
    const accounts = await page.evaluate(() => {
      const w = window as any
      const s = w.__fullNodeStatusFixture
      return { selectedAccount: (document.querySelector('#txorigin') as HTMLSelectElement)?.value, walletAccount: w.tronWeb.defaultAddress.base58, signAccounts: s.signAccounts, sendAccounts: s.sendAccounts, heldImplementationQueries: s.heldImplementationQueries }
    })
    fs.writeFileSync(info.outputPath('account-receipt.json'), JSON.stringify({ variant, ...state, ...accounts }, null, 2))
    expect(state.broadcasts, 'An implementation approved by account A must not authorize an automatic proxy operation signed by account B').toBe(variant === 'control' ? 2 : 1)
    expect(state.signCalls).toBe(variant === 'control' ? 2 : 1)
    expect(state.history).toEqual(expect.arrayContaining([expect.objectContaining({ hash: SUCCESS_TX, status: 'success' })]))
    if (variant !== 'control') {
      await expect(page.getByText('Implementation deployed', { exact: true })).toBeVisible()
      await expect(page.getByText(/The proxy step was not sent because/)).toBeVisible()
      expect(state.instances).toBe(1)
      expect(state.constantCalls).toHaveLength(0)
    }
    if (variant === 'control') expect(accounts.sendAccounts.map(item => item.account)).toEqual([ACCOUNT, ACCOUNT])
  })
}

for (const boundary of ['download-failure', 'account-change']) {
  test('UUPS cold proxy artifact before first transaction ' + boundary, { tag: '@gate' }, async ({ page }, info) => {
    const requests: { url: string, resourceType: string, action?: string }[] = []
    let releaseChunk: (action: 'continue' | 'abort') => void
    const held = new Promise<'continue' | 'abort'>(resolve => { releaseChunk = resolve })
    // Run's optional cards request this shared chunk on mount. Hold that first
    // real request before navigation; the ready deployment UI later joins the
    // same pending download. A warmed module cannot exercise the new await.
    await page.route(/\/execution-tools-ui(?:[.-][^/?]+)?\.js(?:\?|$)/, async route => {
      const request = { url: route.request().url(), resourceType: route.request().resourceType(), action: '' }
      requests.push(request)
      request.action = requests.length === 1 ? await held : 'continue'
      if (request.action === 'abort') await route.abort('failed')
      else await route.continue()
    })
    const errors = await boot(page, 'uups-cold', boundary, info)
    await expect.poll(() => requests.length).toBe(1)
    expect(requests[0].resourceType).toBe('script')
    expect(requests[0].action).toBe('')
    await expect(page.locator('[data-id="transactionHistoryCardBody"]')).toContainText('Loading')
    await expect(page.locator('[data-id="uupsDeployProxyToggle"]')).toBeChecked()
    const deploy = page.getByRole('button', { name: 'Deploy with Proxy', exact: true })
    await expect(deploy).toBeEnabled()
    await deploy.click()
    await page.getByRole('button', { name: 'Proceed', exact: true }).click()
    await expect(page.locator('[data-id="modalDialogContainer"]')).toHaveCount(0)
    // No compile or panel-readiness wait remains. Only the actual script
    // response is withheld after a real confirmation click.
    await page.waitForTimeout(250)
    const pending = await observe(page, info, errors)
    fs.writeFileSync(info.outputPath('cold-pending.json'), JSON.stringify({ requests, pending }, null, 2))
    expect(pending.builds).toBe(0)
    expect(pending.signCalls).toBe(0)
    expect(pending.broadcasts).toBe(0)

    if (boundary === 'account-change') {
      await page.evaluate(account => {
        const w = window as any
        w.tronWeb.defaultAddress = { base58: account, hex: '41' + '2'.repeat(40) }
        w.__fullNodeStatusFixture.events.push({ stage: 'account-switch-while-proxy-chunk-pending', account, at: performance.now() })
        w.dispatchEvent(new Event('focus'))
      }, PROXY)
      await expect(page.locator('#txorigin')).toHaveValue(PROXY)
      releaseChunk('continue')
      await expect(page.getByText('Deployment cancelled', { exact: true })).toBeVisible()
      await expect(page.getByText('Deployment settings changed. Check the current settings and click Deploy again.', { exact: true })).toBeVisible()
    } else {
      releaseChunk('abort')
      await expect(page.getByText('Unable to prepare proxy deployment', { exact: true })).toBeVisible()
      await expect(page.getByText('Proxy deployment tools could not be loaded. No transaction was sent. Try again.', { exact: true })).toBeVisible()
    }
    const refused = await observe(page, info, errors)
    fs.writeFileSync(info.outputPath('cold-refused.json'), JSON.stringify({ requests, refused }, null, 2))
    expect(refused.builds).toBe(0)
    expect(refused.signCalls).toBe(0)
    expect(refused.broadcasts).toBe(0)
    expect(refused.attempts).toHaveLength(0)
    if (boundary === 'download-failure') {
      // This is a new public approval, not an automatic resend. The failed
      // chunk is requested again without reloading the page or recompiling.
      await page.getByRole('button', { name: 'OK', exact: true }).click()
      await deploy.click()
      await page.getByRole('button', { name: 'Proceed', exact: true }).click()
      await expect.poll(() => requests.length).toBe(2)
      await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.broadcasts)).toBe(2)
      await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(2)
      await expect(page.locator('[data-id="transactionAttemptGroup"]').last()).toHaveAttribute('data-status', 'success')
      const recovered = await observe(page, info, errors)
      expect(recovered.signCalls).toBe(2)
      expect(recovered.attempts.map(attempt => attempt.status)).toEqual(['success', 'success'])
      expect(recovered.sent.map(transaction => transaction.kind)).toEqual(['deploy', 'deploy'])
    }
    fs.writeFileSync(info.outputPath('cold-chunk-requests.json'), JSON.stringify(requests, null, 2))
  })
}
