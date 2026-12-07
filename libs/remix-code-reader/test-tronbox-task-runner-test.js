import assert from 'node:assert/strict'
import test from 'node:test'
import { TronBoxTaskRunner, createFullNodeWizardState, advanceFullNodeWizard, diagnoseFullNode, redactTronBoxOutput, validateTronBoxTask } from './src/services/tronbox-task-runner.js'
import { normalizeTronFullNodeEndpoint } from './src/services/tron-fullnode-endpoint.js'

test('TronBox task contract accepts only bounded fixed tasks', () => {
  assert.equal(validateTronBoxTask({ type: 'compile', projectPath: '.' }).ok, true)
  assert.equal(validateTronBoxTask({ type: 'deploy', network: 'nile', approved: true, projectPath: 'contracts' }).ok, true)
  assert.equal(validateTronBoxTask({ type: 'deploy', network: 'nile' }).ok, false)
  assert.equal(validateTronBoxTask({ type: 'test', projectPath: '../outside' }).ok, false)
  assert.equal(validateTronBoxTask({ type: 'compile', args: ['--config', 'x; cat secret'] }).ok, false)
  assert.equal(validateTronBoxTask({ type: 'compile', privateKey: 'secret' }).ok, false)
  assert.match(redactTronBoxOutput('apiKey=super-secret authorization: bearer-token'), /apiKey=\[redacted\]/)
  assert.doesNotMatch(redactTronBoxOutput('apiKey=super-secret authorization: bearer-token'), /super-secret|bearer-token/)
})

test('TronBox runner emits progress, redacts output, and handles cancellation', async () => {
  const events = []
  const runner = new TronBoxTaskRunner({
    timeoutMs: 1500,
    onEvent: (event) => events.push(event),
    execute: async (_task, { report }) => {
      report({ stage: 'compile', percent: 50 })
      return { ok: true, exitCode: 0, output: 'compiled apiKey=secret', artifactPaths: ['build/Token.json', '../secret'] }
    }
  })
  const result = await runner.run({ type: 'compile', projectPath: '.' })
  assert.equal(result.ok, true)
  assert.doesNotMatch(result.output, /secret/)
  assert.deepEqual(result.artifactPaths, ['build/Token.json'])
  assert.deepEqual(events.map((event) => event.type), ['started', 'progress', 'finished'])

  const slow = new TronBoxTaskRunner({ timeoutMs: 1000, execute: () => new Promise(() => {}) })
  const controller = new AbortController()
  const pending = slow.run({ type: 'test' }, { signal: controller.signal })
  controller.abort()
  const cancelled = await pending
  assert.equal(cancelled.code, 'TRONBOX_CANCELLED')
})

test('FullNode wizard is read-only and bounded', async () => {
  const initial = createFullNodeWizardState({ endpoint: 'https://nile.example', network: 'nile' })
  const ready = advanceFullNodeWizard(advanceFullNodeWizard(initial, { identity: { codeVersion: '4.8.2' } }), { health: { ok: true } })
  assert.equal(ready.step, 'ready')
  assert.equal(ready.destination, 'read-only-node-diagnostic')
  const result = await diagnoseFullNode({ tronWeb: { fullNode: { host: 'https://nile.example' }, trx: { getNodeInfo: async () => ({ codeVersion: '4.8.2', javaVersion: '17' }), getChainParameters: async () => ({ chainParameter: [{ key: 'getEnergyFee' }] }) } } })
  assert.equal(result.ok, true)
  assert.equal(result.chainParameterCount, 1)
})

test('FullNode wizard keeps endpoint metadata origin-only', () => {
  assert.equal(normalizeTronFullNodeEndpoint('https://user:secret@nile.example/wallet?apiKey=should-not-leak'), null)
  assert.equal(normalizeTronFullNodeEndpoint('https://nile.example/wallet?apiKey=should-not-leak'), 'https://nile.example')
  const initial = createFullNodeWizardState({ endpoint: 'https://user:secret@nile.example/wallet?apiKey=should-not-leak', network: 'nile' })
  assert.equal(initial.endpoint, '')
  const next = advanceFullNodeWizard(initial, { endpoint: 'https://nile.example/wallet?apiKey=should-not-leak' })
  assert.equal(next.endpoint, 'https://nile.example')
})

test('FullNode wizard normalizes the nested java-tron identity shape', async () => {
  const result = await diagnoseFullNode({
    tronWeb: {
      fullNode: { host: 'https://user:secret@nile.example/wallet?apiKey=should-not-leak' },
      trx: {
        getNodeInfo: async () => ({
          configNodeInfo: { codeVersion: '4.8.2.2.PQ1_build1', p2pVersion: '201910292' },
          machineInfo: { javaVersion: '1.8.0_291' },
          block: 'Num:123,ID:abc',
          solidityBlock: 'Num:120,ID:def'
        }),
        getChainParameters: async () => [{ key: 'getEnergyFee', value: 100 }]
      }
    }
  })
  assert.equal(result.ok, true)
  assert.equal(result.endpoint, null, 'credential-bearing endpoint metadata is not returned')
  assert.deepEqual(result.nodeInfo, {
    codeVersion: '4.8.2.2.PQ1_build1',
    p2pVersion: '201910292',
    javaVersion: '1.8.0_291',
    block: 'Num:123,ID:abc',
    solidityBlock: 'Num:120,ID:def'
  })
  assert.equal(result.chainParameterCount, 1)
})
