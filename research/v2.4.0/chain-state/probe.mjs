import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { checkedEndpoint, postJSON, classifyRPC } from '../shared/http.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
// Existing public Nile deployment from the release acceptance record. Read-only evidence.
const TRANSACTION = '0x497216d52dfe6ce9cd3a7e2ab8b4a24719dbb593c66d4a169e58a96386ea48f7';
const DEPLOYED_BLOCK = 70950858;
export function assessTrace(record) {
  const result = record.value?.result;
  if (classifyRPC(record) === 'unsupported') return { status: 'unsupported', reason: 'RPC method is explicitly unsupported' };
  if (!result || !Array.isArray(result.structLogs) || result.structLogs.length === 0) return { status: 'unverified', reason: 'No bounded opcode trace was returned; receipt/internal transfers are not an execution trace' };
  if (result.structLogs.length > 5000 || result.structLogs.some(s => !Number.isSafeInteger(s.pc) || typeof s.op !== 'string' || !Number.isSafeInteger(s.depth))) return { status: 'unverified', reason: 'Trace shape or bound is invalid' };
  return { status: 'candidate', reason: 'Trace-shaped data exists; source mapping and replay equivalence still require validation' };
}
export function assessFork({ codeLatest, codeBeforeDeployment, storageAtBlock, stateProof }) {
  const statuses = [codeBeforeDeployment, storageAtBlock].map(classifyRPC);
  if (statuses.includes('unsupported')) return { status: 'unsupported', reason: 'Pinned historical code/storage is explicitly unsupported' };
  if (classifyRPC(codeLatest) === 'responded' && classifyRPC(codeBeforeDeployment) === 'responded' && codeLatest.value.result !== '0x' && codeLatest.value.result === codeBeforeDeployment.value.result) return { status: 'unsafe', reason: 'Historical code equals deployed code before contract creation; endpoint may ignore the block selector' };
  return { status: 'unverified', reason: 'No verified complete block-pinned state reconstruction', stateProof: classifyRPC(stateProof) };
}

export async function runProbe(endpoint = 'https://nile.trongrid.io') {
  endpoint = checkedEndpoint(endpoint);
  const calls = [];
  let counter = 0;
  const rpc = async (method, params) => { const result = await postJSON(endpoint + '/jsonrpc', { jsonrpc: '2.0', id: ++counter, method, params }); const record = { method, params, ...result }; calls.push(record); return record; };
  const chain = await rpc('eth_chainId', []);
  if (chain.value?.result !== '0xcd8690dc') throw new Error('This fixture is Nile-only; stop on unknown/different network.');
  const version = await rpc('web3_clientVersion', []);
  const head = await rpc('eth_blockNumber', []);
  const genesis = await rpc('eth_getBlockByNumber', ['0x0', false]);
  const transaction = await rpc('eth_getTransactionByHash', [TRANSACTION]);
  const receipt = await rpc('eth_getTransactionReceipt', [TRANSACTION]);
  const address = receipt.value?.result?.contractAddress;
  if (!/^0x[0-9a-fA-F]{40}$/.test(address || '') || Number(BigInt(receipt.value.result.blockNumber)) !== DEPLOYED_BLOCK) throw new Error('Fixture transaction/contract is not verified; do not substitute an unrelated address.');
  const trace = await rpc('debug_traceTransaction', [TRANSACTION, { timeout: '3s', disableMemory: true, disableStorage: true }]);
  const alternateTrace = await rpc('trace_transaction', [TRANSACTION]);
  const before = '0x' + (DEPLOYED_BLOCK - 1).toString(16);
  const codeLatest = await rpc('eth_getCode', [address, 'latest']);
  const codeBeforeDeployment = await rpc('eth_getCode', [address, before]);
  const storageLatest = await rpc('eth_getStorageAt', [address, '0x0', 'latest']);
  const storageAtBlock = await rpc('eth_getStorageAt', [address, '0x0', before]);
  const stateProof = await rpc('eth_getProof', [address, ['0x0'], before]);
  const currentCode = codeLatest.value?.result;
  // This is diagnostic evidence only, explicitly NOT importable as a historical VM snapshot.
  const diagnosticBundle = {
    kind: 'tronide-chain-diagnostic-only', schemaVersion: 1, canReplay: false,
    endpoint, chainId: chain.value.result, genesisHash: genesis.value?.result?.hash || null,
    observedHead: head.value?.result || null, transactionHash: TRANSACTION,
    receipt: receipt.value?.result || null,
    currentCodeHash: typeof currentCode === 'string' ? createHash('sha256').update(currentCode).digest('hex') : null,
    warnings: ['Current runtime code is not historical state', 'No replay or broadcast permitted', 'Receipt and events do not include opcode trace']
  };
  const report = { schemaVersion: 1, collectedAt: new Date().toISOString(), endpoint, network: 'nile', clientVersion: version.value?.result || null,
    trace: assessTrace(trace), alternateTrace: classifyRPC(alternateTrace), fork: assessFork({ codeLatest, codeBeforeDeployment, storageAtBlock, stateProof }), calls, diagnosticBundle };
  await mkdir(resolve(ROOT, 'evidence'), { recursive: true });
  await writeFile(resolve(ROOT, 'evidence/chain-state-live.json'), JSON.stringify(report, null, 2) + '\n');
  await writeFile(resolve(ROOT, 'evidence/chain-diagnostic-bundle.json'), JSON.stringify(diagnosticBundle, null, 2) + '\n');
  return { network: report.network, clientVersion: report.clientVersion, trace: report.trace, fork: report.fork, calls: calls.map(c => ({ method: c.method, status: classifyRPC(c), error: c.value?.error })) };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) runProbe(process.argv[2]).then(console.log).catch(error => { console.error(error.message); process.exitCode = 1; });
