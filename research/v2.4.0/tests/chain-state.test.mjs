import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRPC, checkedEndpoint } from '../shared/http.mjs';
import { assessTrace, assessFork } from '../chain-state/probe.mjs';
const ok = result => ({ status: 'received', value: { result } });
const absent = { status: 'received', value: { error: { code: -32601, message: 'Method not found' } } };
test('transport failure, throttling and wrong parameters are never advertised as unsupported', () => {
  assert.equal(classifyRPC({ status: 'unavailable', httpStatus: 429 }), 'unverified');
  assert.equal(classifyRPC({ status: 'unavailable', reason: 'timeout' }), 'unverified');
  assert.equal(classifyRPC({ status: 'received', value: { error: { code: -32602, message: 'Invalid address' } } }), 'rejected');
  assert.equal(classifyRPC(absent), 'unsupported');
  assert.equal(classifyRPC({ status: 'received', value: { error: { code: -32602, message: 'QUANTITY not supported, just support TAG as latest' } } }), 'unsupported');
});
test('receipt/internal-transfers are not an opcode trace', () => {
  assert.equal(assessTrace(ok({ receipt: { status: 1 }, internal_transactions: [] })).status, 'unverified');
  assert.equal(assessTrace(ok({ structLogs: [] })).status, 'unverified');
  assert.equal(assessTrace(absent).status, 'unsupported');
  assert.equal(assessTrace(ok({ structLogs: [{ pc: 0, op: 'PUSH1', depth: 1 }] })).status, 'candidate');
});
test('ignored historical block selector is unsafe rather than fork support', () => {
  assert.equal(assessFork({ codeLatest: ok('0x6000'), codeBeforeDeployment: ok('0x6000'), storageAtBlock: ok('0x0'), stateProof: absent }).status, 'unsafe');
  assert.equal(assessFork({ codeLatest: ok('0x6000'), codeBeforeDeployment: absent, storageAtBlock: ok('0x0'), stateProof: absent }).status, 'unsupported');
});
test('even a plausible historical response does not claim complete fork reconstruction', () => {
  assert.equal(assessFork({ codeLatest: ok('0x6000'), codeBeforeDeployment: ok('0x'), storageAtBlock: ok('0x0'), stateProof: ok({}) }).status, 'unverified');
});
test('endpoint credentials, plaintext remote HTTP and query tokens rejected', () => {
  for (const url of ['https://user:pass@example.com', 'http://example.com', 'https://example.com?key=synthetic', 'https://example.com#x']) assert.throws(() => checkedEndpoint(url));
  assert.equal(checkedEndpoint('http://127.0.0.1:9999/'), 'http://127.0.0.1:9999');
});
