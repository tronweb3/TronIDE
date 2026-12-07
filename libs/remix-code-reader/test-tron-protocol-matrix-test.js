import assert from 'node:assert/strict'
import test from 'node:test'
import { compareProtocolReports } from '../../scripts/probe-v240-protocol-matrix.mjs'

const report = ({ codeVersion = '4.7.3', codeBytesAfter = 0, codePresentAfterDestroy = false, sourceSha256 = 'fixture-source' } = {}) => ({
  schemaVersion: 1,
  kind: 'tronide-live-protocol-tre',
  compiler: { version: '0.8.20+fixture', sourceSha256 },
  node: { codeVersion, p2pVersion: '1', javaVersion: '17' },
  fixtures: {
    stakeDelegation: { status: 'observed', resource: 'ENERGY', amountSun: '1000000', delegatedAmountSun: '1000000' },
    selfdestruct: { status: 'observed', codeBytesBefore: 329, codeBytesAfter, codePresentAfterDestroy, receipt: { result: 'SUCCESS' } },
    constantVsTransaction: { status: 'observed', constantBefore: '0', constantAfter: '7', stateChanged: true, transactionReceipt: { result: 'SUCCESS' } },
    nestedCall: { status: 'observed', nestedReadBefore: '0', nestedWriteValue: '7', revertObserved: true }
  }
})

test('protocol matrix records the version-sensitive SELFDESTRUCT observation', () => {
  const result = compareProtocolReports(
    report({ codeVersion: '4.7.3', codeBytesAfter: 0, codePresentAfterDestroy: false }),
    report({ codeVersion: '4.8.2', codeBytesAfter: 329, codePresentAfterDestroy: true }),
    { leftLabel: 'tronbox/tre:1.0.4', rightLabel: 'tronbox/tre:2.0.0' }
  )
  assert.equal(result.status, 'observed-difference')
  assert.equal(result.verified, false)
  assert.deepEqual(result.nodes.map((node) => node.label), ['tronbox/tre:1.0.4', 'tronbox/tre:2.0.0'])
  assert.deepEqual(result.differences.map((difference) => difference.fixture), ['selfdestruct'])
  assert.equal(result.fixtures.filter((fixture) => fixture.status === 'observed-match').length, 3)
})

test('protocol matrix refuses reports compiled from different fixture sources', () => {
  assert.throws(() => compareProtocolReports(report(), report({ sourceSha256: 'different-source' })), /same bundled fixture compiler\/source/)
})

test('protocol matrix fails closed on incomplete observations', () => {
  const incomplete = report()
  delete incomplete.fixtures.selfdestruct.receipt
  assert.throws(() => compareProtocolReports(incomplete, report()), /invalid SELFDESTRUCT observation fields/)
})
