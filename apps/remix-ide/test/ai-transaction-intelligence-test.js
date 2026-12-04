/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')
var intelligencePromise = import('../src/app/udapp/ai-transaction-intelligence.js')
var transactionStatus = require('../src/app/ui/transaction-status')
// Public Nile TransferContract, checked against both FullNode and SolidityNode
// on 2026-09-07. Keep only status/type/hash/block fields; no addresses or signatures.
var nativeTransferFixture = require('./fixtures/nile-native-transfer.json')
var root = path.join(__dirname, '..', '..', '..')

test('AI VM receipt lookup supports callable RPC wrappers with a shadowed call property', async function (t) {
  var source = fs.readFileSync(path.join(root, 'apps/remix-ide/src/app/udapp/run-tab.js'), 'utf8')
  var start = source.indexOf('  _aiWeb3Lookup (')
  var end = source.indexOf('\n  _aiTransactionRpcContext (', start)
  var lookup = new Function('return ({' + source.slice(start, end) + '})')()._aiWeb3Lookup
  var eth = { marker: 'bound receiver' }
  var calls = 0
  eth.getTransactionReceipt = function (hash, done) {
    calls++
    t.equal(this, eth, 'the provider receiver is preserved')
    done(null, { transactionHash: hash, status: true })
    return Promise.resolve({ status: false })
  }
  eth.getTransactionReceipt.call = null
  var result = await lookup.call({}, 'getTransactionReceipt', '0x123', { eth: eth })
  t.equal(result.status, true, 'first callback result wins over a later promise')
  t.equal(calls, 1, 'read executes once, without a duplicate lookup')
  eth.getTransaction = async function (hash) { return { hash: hash } }
  t.equal((await lookup.call({}, 'getTransaction', '0x123', { eth: eth })).hash, '0x123', 'promise-only providers remain supported')
  try { await lookup.call({}, 'missingMethod', '0x123', { eth: eth }); t.fail('missing RPC must reject') } catch (error) { t.ok(/does not expose/.test(error.message)) }
  t.end()
})

test('AI environment preserves unknown networks instead of guessing from provider metadata', async function (t) {
  var intelligence = await intelligencePromise
  var unknown = intelligence.normalizeAIEnvironment({
    provider: 'injected',
    networkStatus: { network: { id: 'Unknown', name: 'TRON' }, error: new Error('probe failed') },
    walletState: 'connected',
    accounts: ['TAccount'],
    endpoint: 'https://api.trongrid.io'
  })
  var nile = intelligence.normalizeAIEnvironment({
    provider: 'injected',
    networkStatus: { network: { id: 'nile', name: 'TRON', stale: true } },
    walletState: 'connected'
  })

  t.equal(unknown.network.known, false, 'an unknown genesis ID stays unverified')
  t.equal(unknown.network.id, null, 'mainnet is not inferred from a host URL')
  t.equal(unknown.network.name, 'TRON', 'the raw non-authoritative label remains visible')
  t.equal(unknown.endpoint, 'https://api.trongrid.io', 'endpoint exposes origin only')
  t.equal(intelligence.sanitizeAIEndpoint('https://user:secret@example.test/private/key?apiKey=secret'), 'https://example.test', 'endpoint credentials and secret-bearing paths are removed')
  t.equal(intelligence.sanitizeAIErrorMessage('request https://user:secret@example.test/private?token=secret failed'), 'request https://example.test failed', 'provider errors cannot leak URL credentials or tokens')
  t.equal(nile.network.id, 'nile', 'a genesis-derived Nile ID is accepted')
  t.equal(nile.network.name, 'TRON Nile', 'known ID receives an explicit display name')
  t.equal(nile.network.stale, true, 'cached identity is explicitly marked stale')
  t.end()
})

test('AI environment waits for the Deploy & Run provider selection to settle', async function (t) {
  var intelligence = await intelligencePromise
  var activeProvider = 'vm'
  var polls = 0
  var settled = await intelligence.waitForAIExecutionContext({
    getActiveProvider: function () { return activeProvider },
    getSelectedProvider: function () { return 'injected' },
    timeoutMs: 100,
    pollIntervalMs: 25,
    wait: async function () {
      polls++
      if (polls === 2) activeProvider = 'injected'
    }
  })
  var timedOut = await intelligence.waitForAIExecutionContext({
    getActiveProvider: function () { return 'vm' },
    getSelectedProvider: function () { return 'injected' },
    timeoutMs: 50,
    pollIntervalMs: 25,
    wait: async function () {}
  })

  t.equal(intelligence.normalizeAIProviderSelection('vm-tron'), 'vm', 'the VM dropdown value maps to the active provider kind')
  t.equal(settled.activeProvider, 'injected', 'the snapshot reads the provider after the async switch')
  t.equal(settled.settled, true, 'a completed provider switch is marked settled')
  t.equal(timedOut.activeProvider, 'vm', 'a failed switch keeps the real active provider')
  t.equal(timedOut.selectedProvider, 'injected', 'a failed switch preserves the requested provider for diagnostics')
  t.equal(timedOut.settled, false, 'a timed-out provider mismatch stays explicit')
  t.end()
})

test('AI transaction status distinguishes success, revert, pending and unknown', async function (t) {
  var intelligence = await intelligencePromise
  var hash = 'a'.repeat(64)
  var success = intelligence.normalizeAITransactionStatus({ txHash: hash, networkId: 'main', receipt: { id: hash, fee: '1234', receipt: { result: 'SUCCESS', energy_usage_total: '9', energy_fee: '3780', net_usage: 5, net_fee: '500' }, blockNumber: 42 } })
  var reverted = intelligence.normalizeAITransactionStatus({ txHash: hash, networkId: 'nile', receipt: { id: hash, receipt: { result: 'FAILED', energy_usage_total: 9 } } })
  var exhausted = intelligence.normalizeAITransactionStatus({ txHash: hash, networkId: 'nile', receipt: { id: hash, receipt: { result: 'OUT_OF_ENERGY' }, blockNumber: 43 } })
  var partial = intelligence.normalizeAITransactionStatus({ txHash: hash, networkId: 'nile', receipt: { id: hash, receipt: {}, blockNumber: 44 } })
  var pending = intelligence.normalizeAITransactionStatus({ txHash: hash, networkId: 'shasta', transaction: { txID: hash } })
  var unknown = intelligence.normalizeAITransactionStatus({ txHash: hash, networkId: null, error: new Error('node offline') })

  t.equal(success.status, 'success', 'successful receipt is final')
  t.equal(success.energyUsed, '9', 'energy usage is read from the nested TRON receipt')
  t.equal(success.feeSun, '1234', 'actual total fee remains separate from fee_limit')
  t.equal(success.resourceUsage.energyFeeSun, '3780', 'energy fee is preserved for cost reconciliation')
  t.equal(success.resourceUsage.netUsage, '5', 'bandwidth usage is preserved for cost reconciliation')
  t.equal(success.explorerUrl, 'https://tronscan.org/#/transaction/' + hash, 'mainnet link is exact')
  t.equal(reverted.status, 'reverted', 'failed TRON receipt is not reported as success')
  t.equal(reverted.explorerUrl, 'https://nile.tronscan.org/#/transaction/' + hash, 'Nile link is exact')
  t.equal(exhausted.status, 'reverted', 'TRON execution error enums remain failed in AI status')
  t.equal(partial.status, 'pending', 'included receipt without an outcome remains pending')
  t.equal(pending.status, 'pending', 'known transaction without receipt remains pending')
  t.ok(/Do not resubmit/.test(pending.userAction), 'pending transaction warns against blind retry')
  t.equal(unknown.status, 'unknown', 'lookup error preserves uncertainty')
  t.equal(unknown.explorerUrl, null, 'unknown network never gets a guessed explorer link')
  t.equal(transactionStatus.receiptStatus({ receipt: { result: 'SUCCESS' } }), 'SUCCESS', 'UI status reads the native TRON receipt result')
  t.equal(transactionStatus.isSuccessfulReceipt({ receipt: { result: 'SUCCESS' } }), true, 'native TRON success renders as succeeded')
  t.equal(transactionStatus.isFailedReceipt({ receipt: { result: 'FAILED' } }), true, 'native TRON failure renders as failed')
  t.equal(transactionStatus.isFailedReceipt({ receipt: { result: 'OUT_OF_ENERGY' } }), true, 'TRON execution errors render as failed')
  t.equal(transactionStatus.isFailedReceipt(false), true, 'boolean failure remains a failure')
  t.end()
})

test('QA203 status recovery distinguishes absence and expiry, and carries bounded matching receipt evidence', async function (t) {
  var intelligence = await intelligencePromise
  var hash = 'f'.repeat(64)
  var now = 200000
  t.equal(intelligence.normalizeAITransactionStatus({ txHash: hash, transactionExpiration: now + 1, now }).status, 'not_found')
  t.equal(intelligence.normalizeAITransactionStatus({ txHash: hash, transactionExpiration: now - 1, now }).status, 'expired')
  t.equal(intelligence.normalizeAITransactionStatus({ txHash: hash, transactionExpiration: '1', now }).status, 'not_found', 'unvalidated timestamps cannot assert expiry')
  t.equal(intelligence.normalizeAITransactionStatus({ txHash: hash, transactionExpiration: now - 1, now, error: new Error('offline') }).status, 'unknown', 'an offline node cannot prove absence')
  var receipt = { id: hash, receipt: { result: 'SUCCESS' }, contract_address: '41' + '1'.repeat(40), log: [{ address: '1'.repeat(40), topics: ['2'.repeat(64)], data: '0'.repeat(64), unexpected: 'not-public-evidence' }] }
  var final = intelligence.normalizeAITransactionStatus({ txHash: hash, receipt, transactionExpiration: now - 1, now })
  t.equal(final.status, 'success', 'a matching included receipt takes priority over local expiry')
  t.equal(final.receiptEvidence?.logs?.length, 1)
  t.equal(final.receiptEvidence?.contractAddress, '0x' + '1'.repeat(40), 'native deployment address uses the same format as normal runner history')
  t.equal(final.receiptEvidence?.logs?.[0].unexpected, undefined)
  var foreign = intelligence.normalizeAITransactionStatus({ txHash: 'e'.repeat(64), receipt })
  t.equal(foreign.status, 'unknown')
  t.equal(foreign.receiptEvidence, undefined, 'foreign receipt cannot provide logs or deployment address')
  t.end()
})

test('AI transaction status recognizes included native transfers without a TVM receipt result', async function (t) {
  var intelligence = await intelligencePromise
  var transfer = intelligence.normalizeAITransactionStatus(nativeTransferFixture)
  t.equal(transfer.status, 'success', 'real solidified TRX transfer no longer stays pending')
  t.equal(transfer.blockNumber, 70743280, 'the included block remains visible')
  t.equal(transfer.userAction, undefined, 'completed transfer no longer asks the user to keep waiting')

  var trc10 = JSON.parse(JSON.stringify(nativeTransferFixture))
  trc10.transaction.raw_data.contract[0].type = 'TransferAssetContract'
  t.equal(intelligence.normalizeAITransactionStatus(trc10).status, 'success', 'TRC-10 native transfer uses the same explicit execution evidence')

  var failed = JSON.parse(JSON.stringify(nativeTransferFixture))
  failed.transaction.ret[0].contractRet = 'TRANSFER_FAILED'
  t.equal(intelligence.normalizeAITransactionStatus(failed).status, 'reverted', 'explicit native execution failure is not reported as success')
  failed.receipt.result = 'FAILED'
  failed.transaction.ret[0].contractRet = 'SUCCESS'
  t.equal(intelligence.normalizeAITransactionStatus(failed).status, 'reverted', 'receipt failure takes precedence over native transaction metadata')

  var prefixed = JSON.parse(JSON.stringify(nativeTransferFixture))
  prefixed.txHash = '0x' + prefixed.txHash.toUpperCase()
  t.equal(intelligence.normalizeAITransactionStatus(prefixed).status, 'success', 'equivalent prefixed and mixed-case hashes match')

  var calls = 0
  var final = await intelligence.waitForAITransactionFinality({
    lookup: async function () { calls++; return intelligence.normalizeAITransactionStatus(nativeTransferFixture) },
    wait: async function () {}
  })
  t.equal(final.status, 'success', 'finality polling returns the native transfer outcome')
  t.equal(calls, 1, 'a completed native transfer does not exhaust all six polls')
  t.end()
})

test('AI native transfer fallback requires matching inclusion and explicit execution evidence', async function (t) {
  var intelligence = await intelligencePromise
  var cases = [
    ['contract call with a partial receipt', function (input) { input.transaction.raw_data.contract[0].type = 'TriggerSmartContract' }],
    ['contract deployment with a partial receipt', function (input) { input.transaction.raw_data.contract[0].type = 'CreateSmartContract' }],
    ['unrecognized transaction type', function (input) { input.transaction.raw_data.contract[0].type = 'FutureContract' }],
    ['missing transaction body', function (input) { delete input.transaction }],
    ['missing contract type', function (input) { delete input.transaction.raw_data }],
    ['multiple contracts', function (input) { input.transaction.raw_data.contract.push({ type: 'TransferContract' }) }],
    ['different receipt hash', function (input) { input.receipt.id = 'a'.repeat(64) }, 'unknown'],
    ['different transaction hash', function (input) { input.transaction.txID = 'a'.repeat(64) }],
    ['different requested hash', function (input) { input.txHash = 'a'.repeat(64) }, 'unknown'],
    ['missing receipt ID', function (input) { delete input.receipt.id }],
    ['missing included block', function (input) { delete input.receipt.blockNumber }],
    ['invalid block number', function (input) { input.receipt.blockNumber = -1 }],
    ['transaction only', function (input) { delete input.receipt }],
    ['missing ret', function (input) { delete input.transaction.ret }],
    ['empty ret', function (input) { input.transaction.ret = [] }],
    ['multiple ret entries', function (input) { input.transaction.ret.push({ contractRet: 'SUCCESS' }) }],
    ['missing contractRet', function (input) { input.transaction.ret = [{}] }],
    ['unknown contractRet', function (input) { input.transaction.ret[0].contractRet = 'FUTURE_RESULT' }],
    ['malformed contractRet', function (input) { input.transaction.ret[0].contractRet = { status: 'SUCCESS' } }],
    ['boolean contractRet', function (input) { input.transaction.ret[0].contractRet = true }],
    ['unrecognized explicit receipt result', function (input) { input.receipt.receipt.result = 'PENDING' }]
  ]
  cases.forEach(function (item) {
    var input = JSON.parse(JSON.stringify(nativeTransferFixture))
    item[1](input)
    var result = intelligence.normalizeAITransactionStatus(input)
    t.equal(result.status, item[2] || 'pending', item[0] + ' does not become a false success')
    t.ok(/Do not resubmit/.test(result.userAction), item[0] + ' retains the no-blind-retry warning')
  })
  t.end()
})

test('AI transaction status fingerprints reject stale or changed execution contexts', async function (t) {
  var intelligence = await intelligencePromise
  var nile = intelligence.createAITransactionEnvironmentFingerprint({
    provider: 'injected',
    network: { known: true, stale: false, id: 'nile' },
    endpoint: 'https://nile.trongrid.io'
  })
  var sameNile = intelligence.createAITransactionEnvironmentFingerprint({
    provider: 'injected',
    network: { known: true, stale: false, id: 'nile' },
    endpoint: 'https://nile.trongrid.io/wallet'
  })
  var main = intelligence.createAITransactionEnvironmentFingerprint({
    provider: 'injected',
    network: { known: true, stale: false, id: 'main' },
    endpoint: 'https://api.trongrid.io'
  })
  var stale = intelligence.createAITransactionEnvironmentFingerprint({
    provider: 'injected',
    network: { known: true, stale: true, id: 'nile' },
    endpoint: 'https://nile.trongrid.io'
  })

  t.equal(nile.valid, true, 'fresh genesis-derived network identity can start a lookup')
  t.equal(intelligence.compareAITransactionEnvironmentFingerprints(nile, sameNile).ok, true, 'paths on the same node origin do not create false drift')
  t.equal(intelligence.compareAITransactionEnvironmentFingerprints(nile, main).ok, false, 'a network and endpoint switch invalidates the lookup')
  t.equal(stale.valid, false, 'stale cached identity cannot authorize a status poll')
  t.equal(intelligence.compareAITransactionEnvironmentFingerprints(nile, stale).ok, false, 'polling fails closed when the current identity is stale')
  t.end()
})

test('AI transaction status waits briefly for a pending receipt to become final', async function (t) {
  var intelligence = await intelligencePromise
  var calls = 0
  var waits = []
  var final = await intelligence.waitForAITransactionFinality({
    lookup: async function () {
      calls++
      return calls < 3 ? { status: 'pending', txHash: 'a'.repeat(64) } : { status: 'success', txHash: 'a'.repeat(64), blockNumber: 42 }
    },
    pollIntervalMs: 25,
    wait: async function (delay) { waits.push(delay) }
  })
  var stillPendingCalls = 0
  var stillPending = await intelligence.waitForAITransactionFinality({
    lookup: async function () { stillPendingCalls++; return { status: 'pending' } },
    maxAttempts: 2,
    wait: async function () {}
  })
  var notFoundCalls = 0
  var notFound = await intelligence.waitForAITransactionFinality({
    lookup: async function () { notFoundCalls++; return { status: 'not_found' } },
    wait: async function () {}
  })

  t.equal(final.status, 'success', 'a receipt observed during the polling window is returned as final')
  t.equal(final.lookupAttempts, 3, 'the final result discloses the number of provider lookups')
  t.deepEqual(waits, [25, 25], 'pending status waits only between lookup attempts')
  t.equal(stillPending.status, 'pending', 'a transaction that stays pending remains honest')
  t.equal(stillPendingCalls, 2, 'the configured attempt limit bounds polling')
  t.equal(notFound.status, 'not_found', 'a missing transaction is returned immediately')
  t.equal(notFoundCalls, 1, 'not_found does not add needless polling')
  t.end()
})

test('AI preflight helpers use exact SUN arithmetic and disclose unavailable estimates', async function (t) {
  var intelligence = await intelligencePromise
  var summary = intelligence.formatAIPreflightSummary({
    environment: { provider: 'vm', network: { name: 'JavaScript VM (Tron)' } },
    from: 'TAccount',
    valueSun: '1',
    balanceTrx: '0.000001',
    feeLimitSun: '400000000',
    resourceEstimate: { status: 'unavailable' },
    issues: [{ message: 'Estimator unavailable' }]
  })

  t.equal(intelligence.trxBalanceToSun('12.345678'), '12345678', 'TRX converts to SUN without floating-point rounding')
  t.equal(intelligence.trxBalanceToSun('invalid'), null, 'invalid balance stays unavailable')
  t.ok(summary.indexOf('Fee limit: 400000000 SUN (400 TRX maximum)') !== -1, 'fee limit shows both SUN and TRX so the model cannot misread the unit')
  t.ok(summary.indexOf('Energy estimate: unavailable') !== -1, 'summary never invents an estimate')
  t.ok(summary.indexOf('Estimator unavailable') !== -1, 'summary surfaces preflight issues')
  t.end()
})

test('AI approval snapshots are canonical and fail closed on transaction drift', async function (t) {
  var intelligence = await intelligencePromise
  var environment = { provider: 'injected', network: { known: true, stale: false, id: 'nile' } }
  var approved = intelligence.createAIApprovalSnapshot({
    environment: environment,
    operation: 'write',
    target: { method: 'store', address: 'TContract', args: [{ b: 2, a: 1 }], artifactFingerprint: '0xabc' },
    from: 'TOne',
    valueSun: '0',
    feeLimitSun: '400000000'
  })
  var reordered = intelligence.createAIApprovalSnapshot({
    environment: environment,
    operation: 'write',
    target: { artifactFingerprint: '0xabc', args: [{ a: 1, b: 2 }], address: 'TContract', method: 'store' },
    from: 'TOne',
    valueSun: 0,
    feeLimitSun: 400000000
  })
  var drifted = intelligence.createAIApprovalSnapshot({ ...reordered, environment: environment, from: 'TTwo' })

  t.equal(intelligence.compareAIApprovalSnapshots(approved, reordered).ok, true, 'object key order does not create false drift')
  t.equal(intelligence.compareAIApprovalSnapshots(approved, drifted).ok, false, 'account drift invalidates approval')
  t.equal(intelligence.compareAIApprovalSnapshots(null, reordered).ok, false, 'missing approval fails closed')
  var reviewBound = intelligence.createAIApprovalSnapshot({ environment, reviewContext: { enabled: false, provider: 'browser', workspace: 'A', generation: 1 } })
  var reviewChanged = intelligence.createAIApprovalSnapshot({ environment, reviewContext: { enabled: false, provider: 'browser', workspace: 'A', generation: 3 } })
  t.equal(intelligence.compareAIApprovalSnapshots(reviewBound, reviewChanged).ok, false, 'Review on/off invalidates otherwise identical approved parameters')
  var otherWorkspace = intelligence.createAIApprovalSnapshot({ environment, reviewContext: { enabled: false, provider: 'browser', workspace: 'B', generation: 1 } })
  t.equal(intelligence.compareAIApprovalSnapshots(reviewBound, otherWorkspace).ok, false, 'workspace identity is part of approval')

  t.end()
})

test('AI final approval context preserves the approved resource estimate', async function (t) {
  var intelligence = await intelligencePromise
  var runTab = fs.readFileSync(path.join(root, 'apps/remix-ide/src/app/udapp/run-tab.js'), 'utf8')
  var start = runTab.indexOf('  async _aiAssertApprovalSnapshot (')
  var end = runTab.indexOf('\n  _aiWeb3Lookup (', start)
  var assertApproval = new Function('loadAITransactionIntelligence', 'return ({' + runTab.slice(start, end) + '})').apply(null, [async function () { return intelligence }])._aiAssertApprovalSnapshot
  var environment = { provider: 'injected', network: { known: true, stale: false, id: 'nile' } }
  var estimate = { status: 'available', energyRequired: '100', estimatedTotalCostSun: '42000', expiresAt: Date.now() + 30000, contextFingerprint: JSON.stringify(intelligence.createAITransactionEnvironmentFingerprint(environment)) }
  var input = { environment: environment, operation: 'deploy', target: { contractName: 'Storage' }, from: 'TAccount', valueSun: '0', feeLimitSun: '10000000', resourceEstimate: estimate }
  var approved = intelligence.createAIApprovalSnapshot(input)
  var current = await assertApproval.call({
    aiPreflightTransaction: async function () {
      var unavailable = { status: 'unavailable', reason: 'Energy estimation was skipped during the final approval-context recheck.' }
      return { ready: true, environment: environment, resourceEstimate: unavailable, approvalSnapshot: intelligence.createAIApprovalSnapshot({ ...input, resourceEstimate: unavailable }) }
    }
  }, approved, { operation: 'deploy', contractName: 'Storage' }, Date.now() + 60000)
  t.equal(current.resourceEstimate.status, 'available', 'the approved estimate survives the final no-RPC context check')
  t.equal(current.resourceEstimate.energyRequired, '100', 'the approved energy quantity is retained in the approval envelope')
  t.equal(current.resourceEstimate.estimatedTotalCostSun, '42000', 'the approved cost remains available for transaction reconciliation')
  t.end()
})

test('AI deploy and write paths enforce preflight before confirmation', function (t) {
  var runTab = fs.readFileSync(path.join(root, 'apps/remix-ide/src/app/udapp/run-tab.js'), 'utf8')
  var chat = fs.readFileSync(path.join(root, 'libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')

  t.ok(runTab.indexOf("'aiGetEnvironment'") !== -1 && runTab.indexOf("'aiGetProtocolCapabilities'") !== -1 && runTab.indexOf("'aiPreflightTransaction'") !== -1 && runTab.indexOf("'aiGetTransactionStatus'") !== -1, 'udapp exposes environment, protocol, preflight and transaction intelligence methods')
  t.ok(runTab.indexOf('_aiEstimateDeploymentEnergy') !== -1, 'deployment preflight uses the native estimateenergy path when available')
  t.ok(runTab.indexOf('INJECTED_VALUE_PRECISION_UNSUPPORTED') !== -1, 'injected unsafe SUN values fail closed before AI confirmation')
  t.ok(chat.indexOf("operation: 'deploy'") !== -1, 'deploy runs preflight')
  t.ok(chat.indexOf("operation: 'write'") !== -1, 'write runs preflight')
  t.ok(chat.indexOf('blocked by preflight — nothing was sent') !== -1, 'blocked preflight cannot fall through to a write')
  t.ok(chat.indexOf('this._confirmMainnetChainWrite({ preflight') !== -1 && fs.readFileSync(path.join(root, 'libs/remix-code-reader/src/components/Chat/approval-dialog.js'), 'utf8').indexOf('FINAL MAINNET CONFIRMATION') !== -1, 'Mainnet chain writes require a second confirmation')
  t.ok(chat.indexOf('approvalSnapshot: preflight.approvalSnapshot') !== -1, 'approved snapshot reaches the broadcast boundary')
  t.ok(runTab.indexOf('_aiAssertApprovalSnapshot(approvalSnapshot') !== -1, 'udapp rechecks approval immediately before chain execution')
  t.ok(chat.indexOf("result.code === AI_TOOL_ERROR_CODE.STATE_CHANGED || result.status === 'unknown'") !== -1, 'transaction-status context drift enters the canonical failure protocol')
  t.ok(chat.indexOf('stateChanged ? AI_TOOL_ERROR_CODE.STATE_CHANGED : AI_TOOL_ERROR_CODE.TX_UNKNOWN') !== -1, 'unknown status cannot be recorded as a successful AI step')
  t.end()
})

test('AI status never attributes a foreign explicit receipt outcome or fee to the requested hash', async function (t) {
  var intelligence = await intelligencePromise
  var hash = 'ab'.repeat(32)
  for (var identityField of ['id', 'transactionHash']) {
    for (var outcome of ['SUCCESS', 'REVERT']) {
      var receipt = { [identityField]: 'cd'.repeat(32), blockNumber: 12, fee: 999, receipt: { result: outcome } }
      var status = intelligence.normalizeAITransactionStatus({ txHash: hash, networkId: 'nile', transaction: { txID: hash }, receipt })
      t.equal(status.status, 'unknown', 'foreign ' + identityField + ' cannot prove ' + outcome)
      t.equal(status.ok, false, 'lookup does not claim a trustworthy result')
      t.equal(status.feeSun, null, 'foreign fee is not attributed to this hash')
      t.match(status.userAction, /Do not resubmit/)
    }
  }
  var matching = intelligence.normalizeAITransactionStatus({ txHash: hash, networkId: 'nile', receipt: { id: '0x' + hash.toUpperCase(), blockNumber: 12, receipt: { result: 'SUCCESS' } } })
  t.equal(matching.status, 'success', 'matching upper-case/prefixed receipt remains supported')
  t.end()
})
