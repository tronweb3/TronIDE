/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const path = require('node:path'); const fs = require('node:fs'); const Module = require('node:module')
const root = process.cwd(); const filename = path.join(root, 'apps/remix-ide/src/app/tabs/runTab/model/proxy-target.js')
const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename)); m._compile(fs.readFileSync(filename, 'utf8'), filename)
const { inspectProxyTarget, proxyTargetMessage } = m.exports
const i18n = require(path.join(root, 'libs/remix-ui/i18n'))
const proxy = '0x' + '12'.repeat(20); const implementation = '0x' + 'ab'.repeat(20); const slot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'; const word = '0x' + '0'.repeat(24) + implementation.slice(2)
const networks = {
  main: ['00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc', 'https://api.trongrid.io/jsonrpc'],
  nile: ['0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc', 'https://nile.trongrid.io/jsonrpc'],
  shasta: ['0000000000000000de1aa88295e1fcf982742f773e0419c5a9c134c994a9059e', 'https://api.shasta.trongrid.io/jsonrpc']
}
const sequence = [['eth_getCode', [proxy, 'latest']], ['eth_getStorageAt', [proxy, slot, 'latest']], ['eth_getCode', [implementation, 'latest']]]
const values = ['0x6000', word, '0x00']
const unsupported = status => Object.assign(new Error('synthetic upstream secret: do not expose'), { response: { status } })
async function flush () { for (let i = 0; i < 50; i++) await Promise.resolve() }
function fixture (options = {}) {
  const primary = []; const official = []; const genesis = []; const trace = []; const oldFetch = global.fetch
  let current = true; let release; let changed = false
  const checkpoint = async (name, value) => { trace.push(name); if (options.hold === name) value = await new Promise(resolve => { release = () => resolve(value) }); return value }
  const chain = { getProvider: () => 'injected', getCurrentNetworkStatus: () => ({ network: { id: 'main', name: 'TRON' } }) }
  const getGenesis = async number => {
    genesis.push(number); if (options.genesisError) throw new Error('synthetic private genesis error')
    return checkpoint('genesis', options.block === undefined ? { blockID: networks[options.network || 'nile'][0] } : options.block)
  }
  const client = {
    fullNode: {
      host: 'https://nile.tronstack.io',
      headers: { Authorization: 'qa-synthetic-custom-node-only' },
      request: async (url, body, verb) => {
        if (url === 'wallet/getblockbynum') { assert.equal(verb, 'post'); assert.deepEqual(body, { num: 0 }); return getGenesis(body.num) }
        assert.equal(url, 'jsonrpc'); assert.equal(verb, 'post'); assert.equal(body.jsonrpc, '2.0'); const index = primary.length; primary.push([body.method, body.params]); await checkpoint('primary-' + index)
        if (index === (options.failureAt ?? 0)) {
          if (options.rpcError) return { jsonrpc: '2.0', id: body.id, error: { code: options.rpcError } }
          if (options.primaryEnvelope) return options.primaryEnvelope(body)
          throw options.primaryError || unsupported(404)
        }
        return { jsonrpc: '2.0', id: body.id, result: values[index] }
      }
    },
    trx: {
      getBlock: getGenesis
    }
  }
  chain.web3 = () => client
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body); const index = official.length; official.push({ url, init, body }); await checkpoint('fetch-' + index); if (options.fetchError) throw new Error('synthetic private fetch error')
    return { ok: !options.httpStatus, status: options.httpStatus || 200, json: async () => { if (options.bodyError) throw new Error('synthetic private body error'); return checkpoint('body-' + index, options.officialEnvelope ? options.officialEnvelope(body, index) : { jsonrpc: '2.0', id: body.id, result: (options.officialValues || values)[index] }) } }
  }
  return { chain, client, primary, official, genesis, trace, inspect: expected => inspectProxyTarget(chain, proxy, () => { if (!current) { changed = true; throw new Error('context changed') } }, expected), change: () => { current = false }, get changed () { return changed }, release: () => { assert.equal(typeof release, 'function', 'held stage was reached'); release() }, restore: () => { global.fetch = oldFetch } }
}
for (const network of ['main', 'nile', 'shasta']) {
  for (const status of [404, 405, 501, 'method']) {
    test('QA278 fallback exact genesis ' + network + ' unsupported ' + status, async () => {
      const f = fixture({ network, ...(status === 'method' ? { rpcError: -32601 } : { primaryError: unsupported(status) }) })
      try {
        assert.equal(await f.inspect(), implementation); assert.deepEqual(f.genesis, [0]); assert.deepEqual(f.primary, sequence.slice(0, 1)); assert.deepEqual(f.official.map(x => [x.body.method, x.body.params]), sequence)
        const ids = new Set(f.official.map(x => x.body.id)); assert.equal(ids.size, 3)
        for (const request of f.official) {
          assert.equal(request.url, networks[network][1]); assert.equal(request.init.method, 'POST'); assert.equal(request.init.credentials, 'omit'); assert.equal(request.init.redirect, 'error'); assert.equal(request.init.referrerPolicy, 'no-referrer'); assert.deepEqual(request.init.headers, { 'Content-Type': 'application/json' }); assert.ok(!JSON.stringify(request).includes('qa-synthetic-custom-node-only')); assert.equal(request.body.jsonrpc, '2.0')
        }
      } finally { f.restore() }
    })
  }
}
for (const failureAt of [1, 2]) {
  test('QA278 fallback restarts complete sequence after partial current-node reads ' + failureAt, async () => {
    const f = fixture({ failureAt }); try { assert.equal(await f.inspect(), implementation); assert.deepEqual(f.primary, sequence.slice(0, failureAt + 1)); assert.deepEqual(f.official.map(x => [x.body.method, x.body.params]), sequence) } finally { f.restore() }
  })
}
test('QA278 fallback does not reuse primary code proof', async () => { const f = fixture({ failureAt: 1, officialValues: ['0x', word, '0x00'] }); try { await assert.rejects(f.inspect(), /no contract code/); assert.equal(f.official.length, 1) } finally { f.restore() } })
test('QA278 capable current provider makes no genesis or official requests', async () => { const f = fixture({ failureAt: -1 }); try { assert.equal(await f.inspect(), implementation); assert.equal(f.genesis.length, 0); assert.equal(f.official.length, 0); assert.deepEqual(f.primary, sequence) } finally { f.restore() } })
for (const [label, options] of [
  ['403', { primaryError: unsupported(403) }], ['429', { primaryError: unsupported(429) }], ['500', { primaryError: unsupported(500) }], ['string404', { primaryError: unsupported('404') }], ['English404', { primaryError: new Error('404 JSON-RPC is unsupported') }], ['rpcInternal', { rpcError: -32000 }], ['rpcWrongId', { primaryEnvelope: b => ({ id: b.id + 1, jsonrpc: '2.0', error: { code: -32601 } }) }], ['wrongVersion', { primaryEnvelope: b => ({ id: b.id, jsonrpc: '1.0', error: { code: -32601 } }) }], ['noEnvelope', { primaryEnvelope: () => '<html>404</html>' }], ['conflictingEnvelope', { primaryEnvelope: b => ({ id: b.id, jsonrpc: '2.0', error: { code: -32601 }, result: '0x6000' }) }], ['missingErrorCode', { primaryEnvelope: b => ({ id: b.id, jsonrpc: '2.0', error: {} }) }]
]) test('QA278 no unsafe capability fallback ' + label, async () => { const f = fixture(options); try { await assert.rejects(f.inspect(), e => !/secret|synthetic/.test(e.message)); assert.equal(f.genesis.length, 0); assert.equal(f.official.length, 0) } finally { f.restore() } })
for (const [label, options] of [
  ['unknown', { block: { blockID: '0'.repeat(64) } }], ['null', { block: null }], ['missing', { block: {} }], ['idOnly', { block: { id: 'nile' } }], ['staleStatusOnly', { block: { blockID: null } }], ['array-id', { block: { blockID: [networks.nile[0]] } }], ['coerced-id', { block: { blockID: { toString: () => networks.nile[0] } } }]
]) test('QA278 unknown network unsupported accuracy ' + label, async () => { const f = fixture(options); try { await assert.rejects(f.inspect(), /does not support JSON-RPC.*network.*verified/i); assert.deepEqual(f.genesis, [0]); assert.equal(f.official.length, 0) } finally { f.restore() } })
for (const index of [0, 1, 2]) {
  for (const part of ['fetch', 'body']) {
    test('QA278 context invalidates fallback ' + part + '-' + index, async () => {
      const f = fixture({ hold: part + '-' + index }); try { const pending = f.inspect(); pending.catch(() => {}); await flush(); f.change(); f.release(); await assert.rejects(pending, /context changed/); await flush(); assert.equal(f.official.length, index + 1) } finally { f.restore() }
    })
  }
}
test('QA278 context invalidates fresh genesis before any official request', async () => { const f = fixture({ hold: 'genesis' }); try { const pending = f.inspect(); pending.catch(() => {}); await flush(); f.change(); f.release(); await assert.rejects(pending, /context changed/); assert.equal(f.official.length, 0) } finally { f.restore() } })
for (const hold of ['genesis', 'fetch-0', 'body-0']) {
  for (const elapsed of [9999, 10000, 10001]) {
    test('QA278 total deadline covers ' + hold + ' at ' + elapsed, async context => {
      context.mock.timers.enable({ apis: ['setTimeout'] }); const f = fixture({ hold }); let outcome
      try {
        const pending = f.inspect().then(value => { outcome = value }, error => { outcome = error }); await flush(); context.mock.timers.tick(elapsed); await flush()
        if (elapsed < 10000) { assert.equal(outcome, undefined); f.release(); await pending; assert.equal(outcome, implementation); assert.equal(f.official.length, 3) } else { assert.ok(outcome instanceof Error, 'deadline must already be settled at the boundary'); await pending; assert.match(outcome.message, /timed out/); const reads = f.official.length; f.release(); await flush(); assert.equal(f.official.length, reads) }
      } finally { f.restore() }
    })
  }
}
for (const httpStatus of [403, 404, 429, 500]) test('QA278 official failure is bounded and does not re-fallback ' + httpStatus, async () => { const f = fixture({ httpStatus }); try { await assert.rejects(f.inspect()); assert.equal(f.official.length, 1); assert.deepEqual(f.genesis, [0]) } finally { f.restore() } })
for (const [label, officialEnvelope] of [
  ['wrongId', b => ({ id: b.id + 1, jsonrpc: '2.0', result: '0x6000' })], ['wrongVersion', b => ({ id: b.id, jsonrpc: '1.0', result: '0x6000' })], ['error', b => ({ id: b.id, jsonrpc: '2.0', error: { code: -32601, message: 'synthetic upstream private' } })], ['missingResult', b => ({ id: b.id, jsonrpc: '2.0' })], ['null', () => null]
]) test('QA278 official envelope fail closed ' + label, async () => { const f = fixture({ officialEnvelope }); try { await assert.rejects(f.inspect(), e => !/synthetic|private/.test(e.message)); assert.equal(f.official.length, 1) } finally { f.restore() } })
test('QA278 fallback still rejects changed expected implementation', async () => { const f = fixture(); try { await assert.rejects(f.inspect('0x' + 'cd'.repeat(20)), /implementation changed/); assert.equal(f.official.length, 3) } finally { f.restore() } })
test('QA278 fallback accepts matching expected implementation', async () => { const f = fixture(); try { assert.equal(await f.inspect(implementation.toUpperCase()), implementation) } finally { f.restore() } })
const copy = { en: 'The selected node does not support JSON-RPC proxy verification, and its network could not be verified for a safe fallback. Use a JSON-RPC-enabled node on the intended network', 'zh-CN': '当前节点不支持 JSON-RPC 代理验证，且无法核实其网络以安全回退。请使用目标网络上支持 JSON-RPC 的节点', 'zh-TW': '目前節點不支援 JSON-RPC 代理驗證，且無法確認其網路以安全切換備援。請使用目標網路上支援 JSON-RPC 的節點' }
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test('QA278 unsupported owned exact locale and transaction phase ' + locale, async () => {
    const f = fixture({ block: {} }); try { let error; try { await f.inspect() } catch (e) { error = e } i18n.setLocale(locale); const before = i18n.t(proxyTargetMessage(error)); const after = i18n.t(proxyTargetMessage(error, true)); assert.equal(before, copy[locale] + ({ en: '. No transaction was sent.', 'zh-CN': '，未发送任何交易。', 'zh-TW': '，未傳送任何交易。' }[locale])); assert.ok(!/\.\.|。[,，]/.test(before)); assert.ok(after.includes(copy[locale]), after); assert.notEqual(before, after); assert.ok(!before.includes('synthetic')); i18n.setLocale('en'); assert.ok(i18n.t(proxyTargetMessage(error)).includes(copy.en)) } finally { f.restore(); i18n.setLocale('en') }
  })
}

test('QA278 missing fetch refuses with owned guidance and no official request', async () => {
  const f = fixture(); global.fetch = undefined
  try { await assert.rejects(f.inspect(), /Unable to verify the proxy contract/); assert.equal(f.official.length, 0); assert.deepEqual(f.genesis, [0]) } finally { f.restore() }
})
for (const option of ['fetchError', 'bodyError']) {
  test('QA278 official transport keeps private failures opaque ' + option, async () => {
    const f = fixture({ [option]: true })
    try { await assert.rejects(f.inspect(), error => error.message === 'Unable to verify the proxy contract; check the provider connection and try again'); assert.equal(f.official.length, 1); assert.deepEqual(f.genesis, [0]) } finally { f.restore() }
  })
}

for (const network of ['main', 'nile', 'shasta']) {
  test('QA278 returned real Axios browser-network envelope permits only genesis-bound fallback ' + network, async () => {
    const { AxiosError } = require('axios')
    const error = new AxiosError('Network Error', 'ERR_NETWORK', {}, { status: 0, readyState: 4 })
    const f = fixture({ network, primaryError: error })
    try { let result; await assert.doesNotReject(async () => { result = await f.inspect() }); assert.equal(result, implementation); assert.deepEqual(f.genesis, [0]); assert.equal(f.official.length, 3); assert.equal(f.official[0].url, networks[network][1]) } finally { f.restore() }
  })
}
for (const [label, error] of [
  ['canceled', Object.assign(Error('canceled'), { isAxiosError: true, code: 'ERR_CANCELED', request: { status: 0 } })],
  ['timeout', Object.assign(Error('timeout'), { isAxiosError: true, code: 'ECONNABORTED', request: { status: 0 } })],
  ['auth', Object.assign(Error('network'), { isAxiosError: true, code: 'ERR_NETWORK', request: { status: 0 }, response: { status: 403 } })],
  ['untyped', Object.assign(Error('Network Error'), { code: 'ERR_NETWORK', request: { status: 0 } })]
]) {
  test('QA278 returned browser fallback does not relax ' + label, async () => {
    const f = fixture({ primaryError: error })
    try { await assert.rejects(f.inspect()); assert.equal(f.genesis.length, 0); assert.equal(f.official.length, 0) } finally { f.restore() }
  })
}

for (const host of ['https://nile.tronstack.io', 'https://nile.trongrid.io']) {
  for (const primary of ['browser-network', 'unsupported']) {
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      test(`QA278 returned Nov04 failed genesis is connection failure: ${host} ${primary} ${locale}`, async () => {
        const primaryError = primary === 'browser-network' ? new (require('axios').AxiosError)('Network Error', 'ERR_NETWORK', {}, { status: 0 }) : unsupported(404)
        const f = fixture({ primaryError, genesisError: true }); f.client.fullNode.host = host
        try {
          let failure
          await assert.rejects(f.inspect(), error => { failure = error; return error.message === 'Unable to verify the proxy contract; check the provider connection and try again' })
          i18n.setLocale(locale)
          const expected = { en: 'Unable to verify the proxy contract; check the provider connection and try again', 'zh-CN': '无法验证代理合约，请检查节点连接后重试', 'zh-TW': '無法驗證代理合約，請檢查節點連線後重試' }[locale]
          assert.ok(i18n.t(proxyTargetMessage(failure)).includes(expected))
          assert.ok(i18n.t(proxyTargetMessage(failure, true)).includes(expected))
          assert.deepEqual(f.genesis, [0]); assert.equal(f.official.length, 0)
        } finally { f.restore(); i18n.setLocale('en') }
      })
    }
  }
}

for (const block of [null, {}, '', { blockID: null }]) {
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    test('QA250 Nov05 completed empty genesis retains JSON-RPC guidance: ' + JSON.stringify(block) + locale, async () => {
      const primaryError = new (require('axios').AxiosError)('Network Error', 'ERR_NETWORK', {}, { status: 0 })
      const f = fixture({ primaryError, block })
      try {
        let failure
        await assert.rejects(f.inspect(), error => { failure = error; return /Use a JSON-RPC-enabled node/.test(error.message) })
        i18n.setLocale(locale)
        const text = i18n.t(proxyTargetMessage(failure))
        assert.ok(text.includes('JSON-RPC')); assert.ok(!/check the provider connection|检查节点连接|檢查節點連線/.test(text))
        assert.deepEqual(f.genesis, [0]); assert.equal(f.official.length, 0)
      } finally { f.restore(); i18n.setLocale('en') }
    })
  }
}

for (const block of [null, {}, '']) {
  test('QA250 Nov05 actual TronWeb completed empty genesis stays capability guidance: ' + JSON.stringify(block), async () => {
    const f = fixture({ block }); const { TronWeb } = require('tronweb'); const actual = new TronWeb({ fullHost: 'https://nile.tronstack.io' })
    actual.fullNode = f.client.fullNode; f.client.trx = actual.trx
    try {
      await assert.rejects(f.inspect(), error => /Use a JSON-RPC-enabled node/.test(error.message))
      assert.deepEqual(f.genesis, [0]); assert.equal(f.official.length, 0)
    } finally { f.restore() }
  })
}
