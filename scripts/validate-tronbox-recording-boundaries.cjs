#!/usr/bin/env node
/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const vm = require('node:vm')
const exporter = require('../apps/remix-ide/src/app/tabs/runTab/model/tronbox-export')
// Use the installed compatibility SDK, not a test double of its ABI selection.
// No network/chain calls: stop at unsigned transaction construction.
const sdk = path.dirname(require.resolve('tronbox/package.json', { paths: [process.cwd(), path.resolve(path.dirname(process.execPath), '../lib/node_modules')] }))
assert.equal(require(path.join(sdk, 'package.json')).version, '4.8.0')
const abi = ['uint256', 'uint8'].map(type => ({ type: 'function', name: 'pick', inputs: [{ name: 'x', type }], outputs: [], stateMutability: 'nonpayable' }))
const config = { fullHost: 'http://127.0.0.1:1', privateKey: '0'.repeat(63) + '1', feeLimit: 1000000000, userFeePercentage: 100 }
const wrap = require(path.join(sdk, 'build/components/TronWrap'))(config)
const Contract = require(path.join(sdk, 'build/components/Contract/contract'))
Contract.initTronWeb(config)
for (const provider of [wrap.fullNode, wrap.solidityNode, wrap.eventServer]) provider.request = async () => { throw new Error('Network disabled in boundary test') }
wrap.trx.sign = wrap.trx.sendRawTransaction = async () => { throw new Error('Signing/broadcast disabled in boundary test') }
const calls = []; const deployments = []
wrap.transactionBuilder.triggerSmartContract = async (_address, selector, options) => { calls.push({ selector, feeLimit: options.feeLimit }); throw new Error('STOP_BEFORE_SIGN') }
wrap._new = async (_contract, options) => { deployments.push({ feeLimit: options.feeLimit }); return {} }
const address = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
const context = { abi, address, defaults: () => ({}) }
const deployed = new Proxy({ address }, { get: (target, method) => method === 'then' ? undefined : method in target ? target[method] : (...args) => Contract._static_methods.call.call(context, method, ...args) })
const artifact = { deployed: async () => deployed }
const deployer = { deploy: async (_artifact, options) => new Promise((resolve, reject) => wrap._deployContract({ abi, data: '00', parameters: [], contractName: 'Overloaded', ...options }, error => error ? reject(error) : resolve())) }
;(async () => {
  // A real Recorder uses hexadecimal gasLimit, not an invented feeLimit field.
  for (const type of ['uint8', 'uint256']) {
    const scenario = { abis: { 0: abi }, transactions: [
      { timestamp: 1, record: { type: 'constructor', contractName: 'Overloaded', abi: 0, parameters: [], gasLimit: '0x17d78400' } },
      { timestamp: 2, record: { type: 'function', name: 'pick', inputs: '(' + type + ')', abi: 0, parameters: ['7'], to: 'created{1}', gasLimit: '0x17d78400' } }
    ] }
    const migration = exporter.scenarioToMigration(scenario)
    const scope = { artifacts: { require: () => artifact }, module: { exports: {} } }
    vm.runInNewContext(migration, scope)
    await assert.rejects(scope.module.exports(deployer), /STOP_BEFORE_SIGN/)
    assert.deepEqual(calls.at(-1), { selector: `pick(${type})`, feeLimit: 400000000 })
    assert.equal(deployments.at(-1).feeLimit, 400000000)
  }
  // Negative control: the previous bare-name export reaches the wrong overload.
  await assert.rejects(Contract._static_methods.call.call(context, 'pick', '7', { feeLimit: 400000000 }), /STOP_BEFORE_SIGN/)
  assert.equal(calls.at(-1).selector, 'pick(uint256)')
  console.log(JSON.stringify({ ok: true, sdkVersion: '4.8.0', calls, deployments, signing: false, broadcast: false }, null, 2))
})().catch(error => { console.error(error); process.exitCode = 1 })
