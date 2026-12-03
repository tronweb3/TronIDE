/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('tape')
const fs = require('fs')
const path = require('path')
const source = fs.readFileSync(path.join(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
function method (name, next, bindings = {}) {
  const body = source.slice(source.indexOf('  ' + name), source.indexOf('  ' + next)).trim()
  return Function(...Object.keys(bindings), 'return ({' + body + '})')(...Object.values(bindings))[name.replace(/^async /, '').split(' (')[0]]
}
test('B01: VM snapshot summaries retain the portable snapshot account count', t => {
  const metadata = method('_vmSnapshotMetadata (', 'async aiSaveVMSnapshot (')
  t.equal(metadata({ accounts: Array(16), coverage: { observedAddresses: 16 } }).accountCount, 16)
  t.equal(metadata({ coverage: { observedAddresses: 16 } }).accountCount, 16)
  t.equal(metadata({ coverage: { observedAddresses: 0 } }).accountCount, 0)
  t.equal(metadata({}).accountCount, undefined, 'missing count remains unknown')
  t.end()
})

test('B04: every shipped Groth16 teaching asset matches its download manifest', t => {
  const crypto = require('crypto')
  const root = path.join(__dirname, '../src/assets/zk-teaching/groth16')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'tronide-groth16-package.json')))
  const paths = new Set()
  for (const entry of manifest.files) {
    t.ok(!paths.has(entry.path), entry.path + ' is unique')
    paths.add(entry.path)
    const bytes = fs.readFileSync(path.join(root, entry.path))
    t.equal(bytes.length, entry.bytes, entry.path + ' byte count')
    t.equal(crypto.createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.path + ' checksum')
  }
  const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json')))
  for (const [name, command] of Object.entries(scripts)) {
    const match = /^node (\S+)$/.exec(command)
    t.ok(match && paths.has(match[1]), name + ' entry point ships in the download')
  }
  t.deepEqual(Object.keys(scripts).sort(), ['build', 'setup:demo', 'test'], 'local-only package advertises only its supported workflows')
  t.end()
})

test('B04: standalone Groth16 installs cannot restore vulnerable redirect handling', t => {
  // These npm packages are outside the pnpm workspace: root overrides do not
  // protect a downloaded kit. CVE-2026-116689 is fixed in follow-redirects 1.16.2.
  const roots = ['research/v2.4.0/zk', 'apps/remix-ide/src/assets/zk-teaching/groth16']
  const locks = []
  for (const relative of roots) {
    const root = path.resolve(__dirname, '../../..', relative)
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json')))
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')))
    t.equal(manifest.overrides['follow-redirects'], '1.16.2', relative + ' pins the patched release')
    const redirects = Object.entries(lock.packages).filter(([name]) => /(?:^|\/)node_modules\/follow-redirects$/.test(name))
    t.ok(redirects.length > 0, relative + ' checks actual resolved entries')
    for (const [name, entry] of redirects) {
      t.equal(entry.version, '1.16.2', relative + '/' + name + ' is patched')
      t.equal(entry.resolved, 'https://registry.npmjs.org/follow-redirects/-/follow-redirects-1.16.2.tgz', relative + '/' + name + ' resolves the patched tarball')
    }
    locks.push(lock)
  }
  t.deepEqual(locks[0], locks[1], 'research and downloadable kits install the same dependency graph')
  t.end()
})

test('B04: production asset protection prevents minification and rejects emitted byte drift', t => {
  const Plugin = require('../teaching-assets-plugin')
  const root = 'assets/zk-teaching/groth16/'
  const disk = path.join(__dirname, '../src/assets/zk-teaching/groth16')
  const manifest = JSON.parse(fs.readFileSync(path.join(disk, 'tronide-groth16-package.json')))
  const assets = new Map([...manifest.files.map(f => f.path), 'tronide-groth16-package.json'].map(name => [root + name, { name: root + name, source: { source: () => fs.readFileSync(path.join(disk, name)) }, info: {} }]))
  const hooks = []
  const compilation = { hooks: { processAssets: { tap: (options, fn) => hooks.push({ ...options, fn }) } }, getAssets: () => [...assets.values()], getAsset: name => assets.get(name), updateAsset: (name, source, info) => assets.set(name, { name, source, info }) }
  new Plugin().apply({ hooks: { thisCompilation: { tap: (_, fn) => fn(compilation) } }, webpack: { Compilation: { PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE: 400, PROCESS_ASSETS_STAGE_REPORT: 5000 } } })
  hooks[0].fn()
  t.equal(assets.get(root + 'scripts/compile.mjs').info.minimized, true, 'download sources bypass minimizers')
  t.doesNotThrow(hooks[1].fn, 'unmodified emitted assets pass')
  assets.get(root + 'scripts/compile.mjs').source = { source: () => 'changed by optimizer' }
  t.throws(hooks[1].fn, /integrity mismatch/, 'a later build transform cannot ship corrupted downloads')
  t.end()
})

test('B05: hand-off discovers custom and nested DApp directories, not just the default', async t => {
  const { findDappProjectDirectories: find } = require('../src/app/udapp/dapp-project-discovery')
  const tree = {
    '/': { custom: { path: 'custom', isDirectory: true }, projects: { path: 'projects', isDirectory: true }, source: { path: 'Storage.sol' } },
    custom: { manifest: { path: 'custom/dapp-manifest.json' } },
    projects: { child: { path: 'projects/nested', isDirectory: true } },
    'projects/nested': { manifest: { path: 'projects/nested/dapp-manifest.json' } }
  }
  t.deepEqual(await find({ readdir: async dir => tree[dir] }), ['custom', 'projects/nested'])
  t.deepEqual(await find({ readdir: async () => ({}) }), [], 'no false default project')
  try { await find({ readdir: async () => { throw Error('unavailable') } }); t.fail('must not hide storage errors') } catch (error) { t.equal(error.message, 'unavailable') }
  t.end()
})

test('B06: network changes clear node identity and a late diagnostic cannot restore it', async t => {
  let context = 'nile'
  let finish
  const diagnose = method('async aiDiagnoseFullNode (', '_refreshExecutionPanels (', {
    requireUserPermission: async () => {},
    advanceFullNodeWizard: (state, patch) => ({ ...state, ...patch }),
    loadTronBoxTaskRunnerModule: async () => ({ diagnoseFullNode: () => new Promise(resolve => { finish = resolve }) })
  })
  const refresh = method('_refreshExecutionPanels (', '_withUserPermission (', { createFullNodeWizardState: value => ({ ...value, status: 'idle', identity: null, health: null }) })
  let refreshed = 0
  const instance = { blockchain: { web3: () => ({}) }, _activeWorkspaceName: () => 'qa', _protocolCapabilityContextKey: () => context, _protocolCapabilityEnvironment: () => ({ networkId: context, endpoint: 'https://' + context + '.invalid' }), _renderFullNodeWizardState () {}, _renderTransactionHistory: () => { refreshed++ } }
  const pending = diagnose.call(instance)
  await new Promise(resolve => setImmediate(resolve))
  t.equal(instance._fullNodeWizardState.network, 'nile', 'network id is not lost')
  context = 'vm'; refresh.call(instance)
  t.equal(refreshed, 1, 'history reloads without clicking Refresh')
  finish({ ok: true, nodeInfo: { codeVersion: 'stale-nile' }, chainParameterCount: 5 })
  t.equal((await pending).code, 'STALE_CONTEXT')
  t.equal(instance._fullNodeWizardState.status, 'idle')
  t.equal(instance._fullNodeWizardState.identity, null, 'old FullNode identity is discarded')
  refresh.call(instance); t.equal(refreshed, 1, 'unchanged network polls do not reset the UI')
  t.end()
})

test('QA214 network and provider context changes remove stale contract controls without resetting Recorder or history', t => {
  const refresh = method('_refreshExecutionPanels (', '_withUserPermission (', { createFullNodeWizardState: value => value })
  let context = 'nile:epoch1'
  let workspace = 'original'
  const rows = ['old-contract-card']
  const recorder = { steps: ['original-transaction'], addressBook: ['old-address'] }
  const history = ['original-receipt']
  const empty = { type: 'empty-instances-notice' }
  const pending = new Map([['old-hash', {}]])
  const host = {
    _protocolCapabilityContextKey: () => context,
    _activeWorkspaceName: () => workspace,
    _protocolCapabilityEnvironment: () => ({}),
    _renderFullNodeWizardState () {},
    _renderTransactionHistory () {},
    _pendingDeploymentRecovery: pending,
    instanceContainer: { replaceChildren: (...children) => rows.splice(0, rows.length, ...children) },
    noInstancesText: empty,
    event: { trigger: () => t.fail('network invalidation must not emit the recorder-reset clearInstance event') },
    recorder,
    history
  }
  refresh.call(host)
  t.deepEqual(rows, ['old-contract-card'], 'initial observation does not pretend a change occurred')
  refresh.call(host)
  refresh.call(host, true)
  t.deepEqual(rows, ['old-contract-card'], 'unchanged and force-refresh controls keep current cards')
  for (const next of ['shasta:epoch2', 'shasta:epoch3', 'unknown:epoch3']) {
    rows.splice(0, rows.length, 'old-contract-card'); pending.set('old-hash', {})
    context = next
    refresh.call(host)
    t.deepEqual(rows, [empty], next + ' removes callable controls')
    t.equal(pending.size, 0, 'late deployment recovery cannot restore a stale card')
    refresh.call(host)
    t.deepEqual(rows, [empty], 'repeat poll is idempotent')
  }
  workspace = 'another'
  refresh.call(host)
  t.deepEqual(recorder, { steps: ['original-transaction'], addressBook: ['old-address'] }, 'recording and address book bytes remain intact')
  t.deepEqual(history, ['original-receipt'], 'historical receipts are not erased')
  t.end()
})
