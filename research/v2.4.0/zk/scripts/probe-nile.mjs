import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import solc from 'solc';
import { AbiCoder, Interface } from 'ethers';
import { checkedEndpoint, postJSON } from '../../shared/http.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const study = fileURLToPath(new URL('../../', import.meta.url));
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const endpoint = checkedEndpoint(process.argv[2] || 'https://nile.trongrid.io');

try {
  const identity = await postJSON(endpoint + '/jsonrpc', { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] });
  if (identity.value?.result !== '0xcd8690dc') throw new Error('Nile identity check failed. No simulation sent.');
  const prior = await json(resolve(study, 'evidence/chain-state-live.json'));
  const sender = prior.calls.find(c => c.method === 'eth_getTransactionByHash')?.value?.result?.from;
  if (!/^0x[0-9a-fA-F]{40}$/.test(sender || '')) throw new Error('Verified public fixture caller unavailable.');
  const owner = '41' + sender.slice(2);
  const sources = {};
  for (const name of ['Groth16Verifier.sol', 'NodeSimulationProbe.sol']) sources[name] = { content: await readFile(resolve(root, 'contracts', name), 'utf8') };
  const compiled = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } } })));
  const errors = (compiled.errors || []).filter(e => e.severity === 'error');
  if (errors.length) throw new Error(errors.map(e => e.formattedMessage).join('\n'));
  const artifact = compiled.contracts['NodeSimulationProbe.sol'].NodeSimulationProbe;
  const abi = new Interface(artifact.abi);
  const args = await json(resolve(root, 'fixtures/valid-solidity-args.json'));
  const results = [];
  for (const mode of [3, 0, 0, 0, 1, 2]) {
    const encoded = AbiCoder.defaultAbiCoder().encode(['uint8', 'uint256[2]', 'uint256[2][2]', 'uint256[2]', 'uint256[1]'], [mode, ...args]);
    const data = artifact.evm.bytecode.object + encoded.slice(2);
    const request = { owner_address: owner, data, visible: false };
    // The only node execution endpoint used: simulates without signing/broadcasting.
    const response = await postJSON(endpoint + '/wallet/triggerconstantcontract', request, { timeoutMs: 20000 });
    const value = response.value || {};
    const events = [];
    for (const log of value.logs || value.log || []) {
      try {
        const decoded = abi.parseLog({ topics: log.topics.map(t => t.startsWith('0x') ? t : '0x' + t), data: (log.data || '').startsWith('0x') ? log.data : '0x' + (log.data || '') });
        if (decoded?.name === 'VerificationResult') events.push({ mode: Number(decoded.args.mode), accepted: decoded.args.accepted, verificationUnits: decoded.args.verificationUnits.toString() });
      } catch {}
    }
    // Transaction.Result.code really spells its success enum SUCESS;
    // contractResult uses SUCCESS. Preserve both schema spellings.
    // https://github.com/tronprotocol/protocol/blob/master/core/Tron.proto
    const accepted = value.result?.result === true && value.transaction?.ret?.every(r => (!r.ret || r.ret === 'SUCCESS' || r.ret === 'SUCESS') && (!r.contractRet || r.contractRet === 'SUCCESS')) !== false && events.length === 1 && events[0].mode === mode && events[0].accepted === (mode === 0);
    results.push({ mode, expectedAccepted: mode === 0, passed: accepted, simulationOnly: true, inputSha256: createHash('sha256').update(data).digest('hex'), request, events, ...response });
    console.log(JSON.stringify({ mode, passed: accepted, events, energyUsed: value.energy_used, status: value.result, execution: value.transaction?.ret, transport: response.status }));
    if (response.status !== 'received' || value.result?.result !== true) break; // no blind retries on provider rejection/timeout
  }
  const verifier = await readFile(resolve(root, 'contracts/Groth16Verifier.sol'));
  const report = { collectedAt: new Date().toISOString(), endpoint, network: 'nile', clientVersion: prior.clientVersion, compiler: solc.version(), evmVersion: 'istanbul', optimizerRuns: 200, scheme: 'Groth16/BN254; Circom Poseidon(1)', verifierSha256: createHash('sha256').update(verifier).digest('hex'), allPassed: results.length === 6 && results.every(x => x.passed), results, notVerified: ['Persistent contract deployment or wallet signing', 'Actual charged TRX or transaction bandwidth', 'Production trusted setup', 'Other proving systems or arbitrary circuits'] };
  await mkdir(resolve(study, 'evidence'), { recursive: true });
  await writeFile(resolve(study, 'evidence/zk-nile-simulation.json'), JSON.stringify(report, null, 2) + '\n');
  if (!report.allPassed) process.exitCode = 1;
} catch (error) { console.error(error.message); process.exitCode = 1; }
