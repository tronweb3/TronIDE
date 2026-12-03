/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Consumer boundary only: loads the actual downloaded config/migration, calls
// TronBox 4.8.0, and stops BEFORE signing or broadcasting any transaction.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict'), cp = require('node:child_process')
const project = path.resolve(process.argv[2])
const expected = Number(process.argv[3] || 100)
const network = process.argv[4]
if (!network) {
  for (const name of ['mainnet', 'shasta', 'nile', 'development']) {
    const result = cp.spawnSync(process.execPath, [__filename, project, String(expected), name], { encoding: 'utf8' })
    process.stdout.write(result.stdout); process.stderr.write(result.stderr)
    if (result.status !== 0) process.exitCode = 1
  }
} else {
  const sdk = path.dirname(require.resolve('tronbox/package.json', { paths: [process.cwd(), path.resolve(path.dirname(process.execPath), '../lib/node_modules')] }))
  assert.equal(require(path.join(sdk, 'package.json')).version, '4.8.0')
  const config = require(path.join(project, 'tronbox-config.js')).networks[network]
  const wrap = require(path.join(sdk, 'build/components/TronWrap'))({ ...config, fullHost: 'http://127.0.0.1:1', privateKey: '0'.repeat(63) + '1' })
  for (const provider of [wrap.fullNode, wrap.solidityNode, wrap.eventServer]) provider.request = async () => { throw new Error('NETWORK_DISABLED') }
  wrap.trx.sign = wrap.trx.sendRawTransaction = async () => { throw new Error('SIGNING_DISABLED') }
  const captured = []
  wrap._new = async (_contract, options) => { captured.push(options.userFeePercentage); return {} }
  const artifact = { deployed: async () => ({ address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8' }) }
  const scope = { artifacts: { require: () => artifact }, module: { exports: {} } }
  vm.runInNewContext(fs.readFileSync(path.join(project, 'migrations/2_deploy_contracts.js'), 'utf8'), scope)
  scope.module.exports({ deploy: async (_artifact, options) => new Promise((resolve, reject) => wrap._deployContract({ abi: [], data: '00', parameters: [], contractName: 'R5', ...options }, error => error ? reject(error) : resolve())) })
    .then(() => { console.log(JSON.stringify({ network, expected, actual: captured, signing: false, broadcast: false })); assert.deepEqual(captured, [expected]) })
    .catch(error => { console.error(error.message); process.exitCode = 1 })
}
