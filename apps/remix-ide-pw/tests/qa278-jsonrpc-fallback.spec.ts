import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test, expect, Page } from '@playwright/test'
import { dismissWelcomeModal, useBuiltinCompiler } from './helpers'
import { ACCOUNT, MOCK_FULLNODE } from './fixtures/qa100-pending-wallet'
const PROXY = 'TLmSpi2A82pSZbivRTWLQx9YYDSs6twDLD'
const SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const SOURCE = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; abstract contract UUPSUpgradeable {} contract FallbackTarget is UUPSUpgradeable {}'
const unsupportedCopy = {
  en: 'The selected node does not support JSON-RPC proxy verification, and its network could not be verified for a safe fallback. Use a JSON-RPC-enabled node on the intended network. No transaction was sent.',
  'zh-CN': '当前节点不支持 JSON-RPC 代理验证，且无法核实其网络以安全回退。请使用目标网络上支持 JSON-RPC 的节点，未发送任何交易。',
  'zh-TW': '目前節點不支援 JSON-RPC 代理驗證，且無法確認其網路以安全切換備援。請使用目標網路上支援 JSON-RPC 的節點，未傳送任何交易。'
}
async function boot (page: Page, locale: string, unknown: boolean | 'array' = false, status = 404, realCors = false) {
  await page.addInitScript({
    content: (realCors ? await readFile(path.join(process.cwd(), 'node_modules/tronweb/dist/TronWeb.js'), 'utf8') + ';' : '') + MOCK_FULLNODE + ';(' + (({ locale, unknown, status, realCors }) => {
      localStorage.setItem('tronide.locale', locale)
      const w = window as any; const s = w.__fullNodeStatusFixture; s.proxyReadTrace = []
      const block = w.tronWeb.trx.getBlock.bind(w.tronWeb.trx)
      w.tronWeb.trx.getBlock = async n => { s.proxyReadTrace.push({ stage: 'genesis', n }); const result = await block(n); return unknown === 'array' ? { blockID: [result.blockID] } : unknown ? { blockID: '0'.repeat(64) } : result }
      const request = w.tronWeb.fullNode.request.bind(w.tronWeb.fullNode)
      w.tronWeb.fullNode.host = 'https://nile.tronstack.io'
      w.tronWeb.fullNode.headers = { 'X-QA-Custom-Node': 'synthetic-must-not-forward' }
      w.tronWeb.fullNode.request = (path, body, verb) => {
        if (path === 'wallet/getblockbynum') return w.tronWeb.trx.getBlock(body.num)
        if (path !== 'jsonrpc') return request(path, body, verb)
        s.proxyReadTrace.push({ stage: 'unsupported', method: body.method, status })
        throw Object.assign(new Error('SYNTHETIC_PRIVATE_CAPABILITY_DETAIL'), { response: { status } })
      }
      if (realCors) {
        const Constructor = w.TronWeb.TronWeb || w.TronWeb
        const actual = new Constructor({ fullHost: 'https://nile.tronstack.io' })
        s.realCorsErrors = []
        w.tronWeb.fullNode.request = async (path, body, method) => {
          if (path === 'wallet/getblockbynum') return w.tronWeb.trx.getBlock(body.num)
          if (path !== 'jsonrpc') return request(path, body, method)
          try { return await actual.fullNode.request(path, body, method) } catch (error) {
            s.realCorsErrors.push({ axios: error.isAxiosError, code: error.code, response: !!error.response, status: error.request?.status })
            throw error
          }
        }
      }
    }).toString() + ')(' + JSON.stringify({ locale, unknown, status, realCors }) + ')'
  })
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
  await page.goto('/#code=' + encodeURIComponent(Buffer.from(SOURCE).toString('base64')) + '&upgradeProxy=true', { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  await page.locator('#selectExEnvOptions').selectOption('injected'); await expect(page.locator('#txorigin')).toHaveValue(ACCOUNT)
  await page.locator('#icon-panel div[plugin="solidity"]').click(); await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click(); await expect(page.locator('[data-id="compiledContracts"]')).toContainText('FallbackTarget', { timeout: 60000 })
  await page.locator('#icon-panel div[plugin="udapp"]').click(); await page.locator('#runTabView select[class^="contractNames"]').selectOption('FallbackTarget')
  await expect(page.locator('[data-id="uupsUpgradeProxyToggle"]')).toBeChecked(); await page.locator('[data-id="uupsProxyAddress"]').fill(PROXY)
  await page.evaluate(() => { (window as any).__fullNodeStatusFixture.proxyReadTrace = [] })
}
async function routeOfficial (page: Page, reads: any[], empty = false) {
  await page.route(/^https:\/\/(?:api|nile|api\.shasta)\.trongrid\.io\/jsonrpc$/, async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type' } })
    const request = route.request(); const body = request.postDataJSON(); reads.push({ url: request.url(), body, headers: request.headers() })
    const result = body.method === 'eth_getStorageAt' ? '0x' + '0'.repeat(24) + 'ab'.repeat(20) : empty ? '0x' : '0x6000'
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) })
  })
}
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA278 fallback ${locale} known Nile 404 reaches review without a wallet request @gate`, async ({ page }, info) => {
    const reads: any[] = []; await routeOfficial(page, reads); await boot(page, locale)
    await page.locator('[data-id="uupsProxyUpgradePanel"] button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click(); await expect(page.locator('#modal-body-id')).toBeVisible(); expect(reads).toHaveLength(3); await expect(page.locator('#modal-footer-cancel')).toBeVisible()
    await expect(page.locator('#modal-body-id')).toContainText('0x'); expect(reads).toHaveLength(3)
    expect(reads.map(x => x.body.method)).toEqual(['eth_getCode', 'eth_getStorageAt', 'eth_getCode']); expect(reads[1].body.params[1]).toBe(SLOT)
    for (const read of reads) { expect(read.url).toBe('https://nile.trongrid.io/jsonrpc'); expect(read.headers['x-qa-custom-node']).toBeUndefined(); expect(read.headers.authorization).toBeUndefined(); expect(read.headers.cookie).toBeUndefined(); expect(read.headers.referer).toBeUndefined() }
    const state = await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return { trace: s.proxyReadTrace, signs: s.signCalls, sends: s.broadcasts } })
    expect(state.trace.findIndex(x => x.stage === 'genesis')).toBeGreaterThan(state.trace.findIndex(x => x.stage === 'unsupported'))
    expect(state.signs).toBe(0); expect(state.sends).toBe(0); await page.locator('#modal-footer-cancel').click()
    await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(0); await expect(page.locator('.instance')).toHaveCount(0)
    await info.attach('read-only-fallback-review', { body: JSON.stringify({ locale, reads, state, layer: 'public UI; synthetic captured node404/genesis and official RPC responses; cancel without signature' }), contentType: 'application/json' })
  })
  test(`QA278 fallback ${locale} unknown custom network gives accurate zero-send guidance @gate`, async ({ page }, info) => {
    const reads: any[] = []; await routeOfficial(page, reads); await boot(page, locale, true)
    await page.locator('[data-id="uupsProxyUpgradePanel"] button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click(); await expect(page.locator('#modal-body-id')).toHaveText(unsupportedCopy[locale])
    expect(reads).toHaveLength(0); const state = await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return { trace: s.proxyReadTrace, signs: s.signCalls, sends: s.broadcasts } })
    expect(state.signs).toBe(0); expect(state.sends).toBe(0); await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(0)
    await info.attach('unknown-network-refusal', { body: JSON.stringify({ locale, state, reads }), contentType: 'application/json' })
  })
}
test('QA278 fallback empty target remains zero-send refusal', async ({ page }) => {
  const reads: any[] = []; await routeOfficial(page, reads, true); await boot(page, 'en')
  await page.locator('[data-id="uupsProxyUpgradePanel"] button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click(); await expect(page.locator('#modal-body-id')).toHaveText('The proxy address has no contract code. No transaction was sent.')
  expect(reads).toHaveLength(1); expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(0)
})
test('QA278 fallback rate limit is not capability proof', async ({ page }) => {
  const reads: any[] = []; await routeOfficial(page, reads); await boot(page, 'en', false, 429)
  await page.locator('[data-id="uupsProxyUpgradePanel"] button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click(); await expect(page.locator('#modal-body-id')).toHaveText('Unable to verify the proxy contract; check the provider connection and try again. No transaction was sent.')
  expect(reads).toHaveLength(0); expect(await page.evaluate(() => (window as any).__fullNodeStatusFixture.signCalls)).toBe(0)
})

test('QA278 fallback malformed genesis cannot select an official network', async ({ page }, info) => {
  const reads: any[] = []; await routeOfficial(page, reads); await boot(page, 'en', 'array')
  await page.locator('[data-id="uupsProxyUpgradePanel"] button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click()
  await expect(page.locator('#modal-body-id')).toHaveText(unsupportedCopy.en)
  expect(reads).toHaveLength(0)
  const state = await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return { trace: s.proxyReadTrace, signs: s.signCalls, sends: s.broadcasts } })
  expect(state.signs).toBe(0); expect(state.sends).toBe(0)
  await info.attach('malformed-genesis-no-fallback', { body: JSON.stringify({ reads, state }), contentType: 'application/json' })
})

// Real installed TronWeb browser HttpProvider/axios/XHR: the browser itself
// rejects this CORS response. Only wallet, genesis and remote data are fixtures.
for (const [locale, unknown] of [['en', false], ['zh-CN', false], ['zh-TW', false], ['en', true]] as const) {
  test(`QA278 returned actual browser SDK CORS ${locale} unknown=${unknown} @gate`, async ({ page }, info) => {
    const reads: any[] = []; await routeOfficial(page, reads)
    await page.route('https://nile.tronstack.io/jsonrpc', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': 'https://not-the-ide.invalid' }, body: '{}' }))
    await boot(page, locale, unknown, 404, true)
    await page.evaluate(() => { (window as any).__fullNodeStatusFixture.realCorsErrors = [] })
    await page.locator('[data-id="uupsProxyUpgradePanel"] button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click()
    await expect.poll(() => page.evaluate(() => (window as any).__fullNodeStatusFixture.realCorsErrors)).toEqual([{ axios: true, code: 'ERR_NETWORK', response: false, status: 0 }])
    await info.attach('real-browser-error-envelope', { body: JSON.stringify(await page.evaluate(() => (window as any).__fullNodeStatusFixture.realCorsErrors)), contentType: 'application/json' })
    if (unknown) {
      await expect(page.locator('#modal-body-id')).toHaveText('Browser JSON-RPC proxy verification is unavailable for the selected node, and its network could not be verified for a safe fallback. Use a JSON-RPC-enabled node on the intended network. No transaction was sent.')
      expect(reads).toHaveLength(0)
    } else {
      await expect(page.locator('#modal-body-id')).toContainText('0x')
      expect(reads.map(x => x.body.method)).toEqual(['eth_getCode', 'eth_getStorageAt', 'eth_getCode'])
      for (const read of reads) { expect(read.url).toBe('https://nile.trongrid.io/jsonrpc'); expect(read.headers.authorization).toBeUndefined(); expect(read.headers.cookie).toBeUndefined(); expect(read.headers['x-qa-custom-node']).toBeUndefined() }
      await page.locator('#modal-footer-cancel').click()
    }
    const state = await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return { errors: s.realCorsErrors, signs: s.signCalls, sends: s.broadcasts } })
    expect(state.errors).toEqual([{ axios: true, code: 'ERR_NETWORK', response: false, status: 0 }])
    expect(state.signs).toBe(0); expect(state.sends).toBe(0)
    await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(0)
    await info.attach('actual-sdk-browser-cors', { body: JSON.stringify({ state, reads, scope: 'Real installed TronWeb browser HttpProvider and AxiosXHR; mocked wallet/genesis and remote public-data responses; no signature.' }), contentType: 'application/json' })
  })
}

for (const host of ['https://nile.tronstack.io', 'https://nile.trongrid.io']) {
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    test(`QA278 Nov04 real SDK disconnected RPC and genesis give connection advice ${host} ${locale} @gate`, async ({ page }, info) => {
      await boot(page, locale, false, 404, true)
      const paths: string[] = []
      await page.route(host + '/**', route => { paths.push(new URL(route.request().url()).pathname); return route.abort('internetdisconnected') })
      await page.evaluate(host => {
        const w = window as any
        const Constructor = w.TronWeb.TronWeb || w.TronWeb
        const actual = new Constructor({ fullHost: host })
        w.tronWeb.fullNode.host = host
        w.tronWeb.fullNode.request = actual.fullNode.request.bind(actual.fullNode)
        w.tronWeb.trx.getBlock = actual.trx.getBlock.bind(actual.trx)
      }, host)
      await page.locator('[data-id="uupsProxyUpgradePanel"] button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click()
      const expected = {
        en: 'Unable to verify the proxy contract; check the provider connection and try again. No transaction was sent.',
        'zh-CN': '无法验证代理合约，请检查节点连接后重试，未发送任何交易。',
        'zh-TW': '無法驗證代理合約，請檢查節點連線後重試，未傳送任何交易。'
      }[locale]
      await expect(page.locator('#modal-body-id')).toHaveText(expected)
      expect(paths).toContain('/jsonrpc'); expect(paths).toContain('/wallet/getblockbynum')
      expect(paths.filter(p => p === '/jsonrpc')).toHaveLength(1)
      const state = await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return { signs: s.signCalls, broadcasts: s.broadcasts } })
      expect(state).toEqual({ signs: 0, broadcasts: 0 })
      await info.attach('real-sdk-disconnected-genesis', { body: JSON.stringify({ host, locale, paths, state }), contentType: 'application/json' })
    })
  }
}

for (const [locale, body] of [['en', '{}'], ['zh-CN', 'null'], ['zh-TW', '']] as const) {
  test(`QA250 Nov05 real SDK successful empty genesis ${locale} ${body} is not a connection failure @gate`, async ({ page }, info) => {
    await boot(page, locale, false, 404, true)
    const paths: string[] = []; const host = 'https://nile.tronstack.io'
    await page.route(host + '/**', route => {
      const path = new URL(route.request().url()).pathname; paths.push(path)
      return route.fulfill({ status: path === '/jsonrpc' ? 404 : 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: path === '/jsonrpc' ? '{}' : body })
    })
    await page.evaluate(host => {
      const w = window as any; const Constructor = w.TronWeb.TronWeb || w.TronWeb
      const actual = new Constructor({ fullHost: host })
      w.tronWeb.fullNode.host = host; w.tronWeb.fullNode.request = actual.fullNode.request.bind(actual.fullNode)
      w.tronWeb.trx.getBlock = actual.trx.getBlock.bind(actual.trx)
    }, host)
    await page.locator('[data-id="uupsProxyUpgradePanel"] button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click()
    await expect(page.locator('#modal-body-id')).toHaveText(unsupportedCopy[locale])
    expect(paths).toContain('/jsonrpc'); expect(paths).toContain('/wallet/getblockbynum')
    expect(await page.evaluate(() => { const s = (window as any).__fullNodeStatusFixture; return [s.signCalls, s.broadcasts] })).toEqual([0, 0])
    await info.attach('actual-sdk-empty-genesis', { body: JSON.stringify({ body, locale, paths, signing: 0 }), contentType: 'application/json' })
  })
}
