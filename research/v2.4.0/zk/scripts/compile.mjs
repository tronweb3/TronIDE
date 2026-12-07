import solc from 'solc';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const sources = {};
for (const file of ['Groth16Verifier.sol', 'SecretProofDemo.sol']) sources[file] = { content: await readFile(`contracts/${file}`, 'utf8') };
const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings: {
  optimizer: { enabled: true, runs: 200 }, evmVersion: 'istanbul',
  outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } }
} })));
for (const item of output.errors || []) console.log(item.formattedMessage);
if ((output.errors || []).some(x => x.severity === 'error')) process.exit(1);
await mkdir('artifacts', { recursive: true });
await writeFile('artifacts/compiled.json', JSON.stringify(output.contracts, null, 2));
console.log(`Solidity ${solc.version()}: both contracts compile (Istanbul target; not a FullNode deployment claim).`);
