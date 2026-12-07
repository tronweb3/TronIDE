import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { groth16 } from 'snarkjs';
import { Common, Hardfork, Mainnet } from '@tvmjs/common';
import { createVM } from '@tvmjs/vm';
import { createAddressFromString, hexToBytes, bytesToHex } from '@tvmjs/util';
import { Interface } from 'ethers';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const read = async p => JSON.parse(await readFile(p, 'utf8'));
const checks = [];
const check = async (name, fn) => { const details = await fn(); checks.push({ name, status: 'pass', ...details }); console.log('PASS', name, details || ''); };
try {
  const config = await read('public/demo-config.json');
  const vk = await read('public/verification_key.json');
  const valid = await read('public/valid-proof.json');
  const invalid = await read('public/invalid-proof.json');
  const input = await read('fixtures/DEMO_ONLY_private_input.json');
  const call = await read('fixtures/valid-solidity-args.json');
  const badCall = await read('fixtures/invalid-solidity-args.json');
  await check('real saved proof verifies', async () => { assert.equal(await groth16.verify(vk, valid.publicSignals, valid.proof), true); });
  await check('altered public commitment rejected', async () => { assert.equal(await groth16.verify(vk, invalid.publicSignals, invalid.proof), false); });
  await check('tampered proof rejected', async () => {
    const proof = structuredClone(valid.proof); proof.pi_a = ['0', '0', '1'];
    assert.equal(await groth16.verify(vk, valid.publicSignals, proof), false);
  });
  await check('wrong secret cannot satisfy the circuit', async () => {
    await assert.rejects(groth16.fullProve({ ...input, secret: '20260915' }, 'public/circuit.wasm', 'public/circuit.zkey', undefined, undefined, { singleThread: true }), /assert|constraint/i);
  });
  await check('248-bit secret range is enforced by circuit', async () => {
    await assert.rejects(groth16.fullProve({ ...input, secret: (1n << 248n).toString() }, 'public/circuit.wasm', 'public/circuit.zkey', undefined, undefined, { singleThread: true }), /assert|constraint/i);
  });
  let fresh;
  await check('fresh proof genuinely regenerates and verifies', async () => {
    fresh = await groth16.fullProve(input, 'public/circuit.wasm', 'public/circuit.zkey', undefined, undefined, { singleThread: true });
    assert.equal(await groth16.verify(vk, fresh.publicSignals, fresh.proof), true);
    assert.notDeepEqual(fresh.proof, valid.proof);
  });
  await check('public proof payload has no secret input', async () => {
    assert.deepEqual(Object.keys(valid).sort(), ['proof', 'publicSignals']);
    assert.deepEqual(valid.publicSignals, [config.commitment]);
    assert.equal(JSON.stringify(valid).includes(input.secret), false);
    assert.deepEqual(Object.keys(fresh).sort(), ['proof', 'publicSignals']);
  });
  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Tron });
  const vm = await createVM({ common });
  const compiled = await read('artifacts/compiled.json');
  const artifact = compiled['SecretProofDemo.sol'].SecretProofDemo;
  const abi = new Interface(artifact.abi);
  const caller = createAddressFromString('0x1000000000000000000000000000000000000001');
  let deployed;
  await check('Solidity creation bytecode deploys in local TVM (tron profile)', async () => {
    const result = await vm.tvm.runCall({ caller, data: hexToBytes('0x' + artifact.evm.bytecode.object), gasLimit: 30_000_000n, skipBalance: true });
    assert.equal(result.execResult.exceptionError, undefined);
    assert.ok(result.createdAddress);
    deployed = result.createdAddress;
    return { localVmExecutionUnits: result.execResult.executionGasUsed.toString() };
  });
  const invoke = async (method, args) => {
    const result = await vm.tvm.runCall({ caller, to: deployed, data: hexToBytes(abi.encodeFunctionData(method, args)), gasLimit: 30_000_000n, isStatic: true });
    assert.equal(result.execResult.exceptionError, undefined);
    return { value: abi.decodeFunctionResult(method, bytesToHex(result.execResult.returnValue))[0], units: result.execResult.executionGasUsed.toString() };
  };
  await check('TRON wrapper uses the expected fixed commitment', async () => { const res = await invoke('EXPECTED_COMMITMENT', []); assert.equal(res.value.toString(), config.commitment); });
  await check('valid proof passes deployed TVM contract', async () => { const res = await invoke('verifyForDemo', call.slice(0, 3)); assert.equal(res.value, true); return { localVmExecutionUnits: res.units }; });
  await check('tampered proof fails deployed TVM contract', async () => { const res = await invoke('verifyForDemo', badCall.slice(0, 3)); assert.equal(res.value, false); });
  await check('different public commitment fails raw TVM verifier', async () => { const args = structuredClone(call); args[3] = invalid.publicSignals; const res = await invoke('verifyProof', args); assert.equal(res.value, false); });
  await check('newly generated proof also passes TVM contract', async () => { const args = JSON.parse('[' + await groth16.exportSolidityCallData(fresh.proof, fresh.publicSignals) + ']'); const res = await invoke('verifyForDemo', args.slice(0, 3)); assert.equal(res.value, true); });
  const report = { checkedAt: new Date().toISOString(), node: process.version, localVm: '@tvmjs/vm 1.0.0, hardfork=tron', checks, notVerified: ['Nile / Mainnet / real FullNode deployment and billing', 'Production trusted setup or security audit', 'Identity binding, replay prevention or authorization'] };
  await writeFile('artifacts/test-results.json', JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${checks.length} checks passed. No chain transaction or wallet used.`);
  process.exit(0);
} catch (error) { console.error(error); process.exit(1); }
