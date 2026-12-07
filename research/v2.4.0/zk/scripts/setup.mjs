import { mkdir, readFile, writeFile, copyFile, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { buildPoseidon } from 'circomlibjs';
import { groth16 } from 'snarkjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const json = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');
const command = (bin, args) => {
  const result = spawnSync(bin, args, { stdio: 'inherit', cwd: root });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${bin} failed (${result.status})`);
};
const snark = (...args) => command(process.execPath, ['node_modules/snarkjs/cli.js', ...args]);

try {
  // Setup is intentionally one-shot: do not silently invalidate a user's verifier.
  try {
    await access('public/circuit.zkey');
    throw new Error('Artifacts already exist. Rebuild in a NEW copy/directory; do not overwrite a deployed verification key.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const dir of ['build', 'public', 'fixtures', 'artifacts']) await mkdir(dir, { recursive: true });
  console.log('DEMO ONLY: local single-party Groth16 setup, NOT a production trusted ceremony.');
  const circom = process.env.CIRCOM || resolve('tools/circom');
  command(circom, ['circuits/secret.circom', '--r1cs', '--wasm', '--sym', '-o', 'build']);
  snark('powersoftau', 'new', 'bn128', '10', 'build/pot0.ptau');
  snark('powersoftau', 'contribute', 'build/pot0.ptau', 'build/pot1.ptau', '--name=LOCAL-DEMO-ONLY', `-e=${randomBytes(64).toString('hex')}`);
  snark('powersoftau', 'prepare', 'phase2', 'build/pot1.ptau', 'build/pot-final.ptau');
  snark('groth16', 'setup', 'build/secret.r1cs', 'build/pot-final.ptau', 'build/key0.zkey');
  snark('zkey', 'contribute', 'build/key0.zkey', 'public/circuit.zkey', '--name=LOCAL-DEMO-ONLY', `-e=${randomBytes(64).toString('hex')}`);
  snark('zkey', 'verify', 'build/secret.r1cs', 'build/pot-final.ptau', 'public/circuit.zkey');
  snark('zkey', 'export', 'verificationkey', 'public/circuit.zkey', 'public/verification_key.json');
  snark('zkey', 'export', 'solidityverifier', 'public/circuit.zkey', 'contracts/Groth16Verifier.sol');
  await copyFile('build/secret_js/secret.wasm', 'public/circuit.wasm');

  // Public teaching fixture, deliberately NOT a password or production credential.
  const secret = '20260914';
  const poseidon = await buildPoseidon();
  const commitment = poseidon.F.toString(poseidon([BigInt(secret)]));
  const input = { secret, commitment };
  await json('fixtures/DEMO_ONLY_private_input.json', input);
  const { proof, publicSignals } = await groth16.fullProve(input, 'public/circuit.wasm', 'public/circuit.zkey', undefined, undefined, { singleThread: true });
  await json('public/valid-proof.json', { proof, publicSignals });
  const wrongPublic = [(BigInt(commitment) + 1n).toString()];
  await json('public/invalid-proof.json', { proof, publicSignals: wrongPublic });
  const call = JSON.parse('[' + await groth16.exportSolidityCallData(proof, publicSignals) + ']');
  await json('fixtures/valid-solidity-args.json', call);
  const invalid = structuredClone(call);
  invalid[0] = ['0', '0'];
  await json('fixtures/invalid-solidity-args.json', invalid);
  await writeFile('fixtures/TRONIDE-valid-call.txt', call.slice(0, 3).map(x => JSON.stringify(x)).join(',') + '\n');
  await writeFile('fixtures/TRONIDE-invalid-call.txt', invalid.slice(0, 3).map(x => JSON.stringify(x)).join(',') + '\n');
  await json('public/demo-config.json', { demoSecret: secret, commitment, scheme: 'Groth16 / BN254 / Poseidon', warning: 'Public teaching secret. Never use this setup for funds or authentication.' });
  const wrapper = `// SPDX-License-Identifier: GPL-3.0\npragma solidity ^0.8.6;\n\nimport "./Groth16Verifier.sol";\n\n/// @notice EDUCATIONAL ONLY. This checks knowledge, not identity or authorization.\n/// Proofs are replayable. Do not attach funds, rewards, access control or login.\n/// This local single-party setup is NOT production-trusted.\ncontract SecretProofDemo is Groth16Verifier {\n    // The VERIFIER fixes the statement, rather than accepting an arbitrary hash.\n    uint256 public constant EXPECTED_COMMITMENT = ${commitment};\n\n    function verifyForDemo(\n        uint256[2] calldata a,\n        uint256[2][2] calldata b,\n        uint256[2] calldata c\n    ) external view returns (bool) {\n        uint256[1] memory publicSignals = [EXPECTED_COMMITMENT];\n        return this.verifyProof(a, b, c, publicSignals);\n    }\n}\n`;
  await writeFile('contracts/SecretProofDemo.sol', wrapper);
  console.log('Ready: real proof, fixed commitment, positive/negative inputs, Solidity verifier.');
  process.exit(0);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
