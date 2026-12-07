// Controlled diagnostic after the Groth16 simulation hit the node CPU deadline.
// Distinguish precompile availability from full-proof execution budget.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import solc from 'solc';
import { AbiCoder, Interface } from 'ethers';
import { postJSON } from '../../shared/http.mjs';
const root = fileURLToPath(new URL('../', import.meta.url)), study = fileURLToPath(new URL('../../', import.meta.url));
const endpoint = 'https://nile.trongrid.io';
const read = async path => JSON.parse(await readFile(path, 'utf8'));
try {
  const identity = await postJSON(endpoint + '/jsonrpc', { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] });
  if (identity.value?.result !== '0xcd8690dc') throw new Error('Nile identity not verified');
  const chain = await read(resolve(study, 'evidence/chain-state-live.json'));
  const sender = chain.calls.find(c => c.method === 'eth_getTransactionByHash').value.result.from;
  const source = await readFile(resolve(root, 'contracts/PairingProbe.sol'), 'utf8');
  const output = JSON.parse(solc.compile(JSON.stringify({ language:'Solidity', sources:{'PairingProbe.sol':{content:source}}, settings:{optimizer:{enabled:true,runs:200},evmVersion:'istanbul',outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}} })));
  if ((output.errors || []).some(x=>x.severity==='error')) throw new Error('Compilation failed');
  const artifact=output.contracts['PairingProbe.sol'].PairingProbe, abi=new Interface(artifact.abi);
  const args=await read(resolve(root,'fixtures/valid-solidity-args.json'));
  const q=21888242871839275222246405745257275088696311157297823662689037894645226208583n;
  const pair=[...args[0],...args[1][0],...args[1][1]].map(BigInt);
  const opposite=[pair[0],(q-pair[1])%q,...pair.slice(2)];
  const encode=values=>values.map(x=>x.toString(16).padStart(64,'0')).join('');
  const fourPair = process.argv.includes('--four-pair');
  const cases = fourPair
    ? [{name:'four-pair-cancellation',data:encode([...pair,...opposite,...pair,...opposite]),expected:true}]
    : [{name:'empty-pairing-availability',data:'',expected:true},{name:'one-pair-negative-control',data:encode(pair),expected:false},{name:'two-pair-cancellation',data:encode([...pair,...opposite]),expected:true}];
  const results=[];
  for(const entry of cases){
    const request={owner_address:'41'+sender.slice(2),visible:false,data:artifact.evm.bytecode.object+AbiCoder.defaultAbiCoder().encode(['bytes'],['0x'+entry.data]).slice(2)};
    const response=await postJSON(endpoint+'/wallet/triggerconstantcontract',request,{timeoutMs:20000});
    let event;
    for(const log of response.value?.logs||response.value?.log||[]) {
      try {const parsed=abi.parseLog({topics:log.topics.map(x=>'0x'+x.replace(/^0x/,'')),data:'0x'+log.data.replace(/^0x/,'')});if(parsed?.name==='PairingResult')event={accepted:parsed.args.accepted,verificationUnits:parsed.args.verificationUnits.toString()};}catch{}
    }
    const passed=response.value?.result?.result===true && event?.accepted===entry.expected;
    results.push({...entry,passed,event,request,...response});
    console.log(JSON.stringify({name:entry.name,passed,event,energyUsed:response.value?.energy_used,status:response.value?.result}));
  }
  const parameters=await postJSON(endpoint+'/wallet/getchainparameters',{});
  const report={collectedAt:new Date().toISOString(),endpoint,simulationOnly:true,allPassed:results.every(x=>x.passed),chainParameters:parameters.value?.chainParameter?.filter(x=>/Cpu|EnergyFee|TotalEnergy|MaxFeeLimit/i.test(x.key))||[],results};
  const filename = fourPair ? 'zk-four-pair-control.json' : 'zk-precompile-controls.json';
  await writeFile(resolve(study,'evidence',filename),JSON.stringify(report,null,2)+'\n');
  if (!report.allPassed) process.exitCode = 1;
}catch(error){console.error(error.message);process.exitCode=1;}
