import assert from 'assert'
import { assessDappProjectDelivery, buildDappProject, dappProjectSummary, validateDappProject } from './src/services/tron-dapp-workbench.js'

const ABI = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'who', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ name: '', type: 'bool' }] }
]

describe('TRON DApp workbench', () => {
  it('generates an ABI-driven, network-bound and sandboxed project', () => {
    const project = buildDappProject({ address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', contractName: 'Token', abi: ABI, txHash: 'a'.repeat(64) })
    assert.deepEqual(Object.keys(project.files).sort(), ['README.md', 'app.js', 'dapp-manifest.json', 'index.html', 'preview.html', 'styles.css'])
    assert.equal(project.manifest.contract.network, 'nile')
    assert.equal(project.manifest.contract.abi.length, 2)
    assert.match(project.files['app.js'], /writes are disabled|Write via TronLink/i)
    assert.match(project.files['preview.html'], /sandbox="allow-scripts"/)
    assert.equal((project.files['preview.html'].match(/<\/script>/gi) || []).length, 1, 'the iframe app cannot terminate the outer preview bootstrap script')
    assert.match(project.files['preview.html'], /\\u003c\/script>/i, 'embedded script terminators are escaped in the srcdoc string')
    assert.equal(validateDappProject(project.files).ok, true)
  })

  it('rejects secrets, traversal and incomplete exports', () => {
    const result = validateDappProject({
      'dapp-manifest.json': JSON.stringify({ schemaVersion: 1, contract: { address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', abi: ABI } }),
      'index.html': '<html></html>',
      'app.js': 'const privateKey = "synthetic-credential-value"',
      '../private.key': 'private'
    })
    assert.equal(result.ok, false)
    assert.ok(result.errors.some((error) => /credential|secret/i.test(error)))
    assert.ok(result.warnings.some((warning) => /ignored/i.test(warning)))
  })

  it('summarizes read and write surface without exposing source contents', () => {
    const project = buildDappProject({ address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'main', contractName: 'Token', abi: ABI })
    const summary = dappProjectSummary(project.files)
    assert.deepEqual({ network: summary.network, functionCount: summary.functionCount, writeFunctionCount: summary.writeFunctionCount }, { network: 'mainnet', functionCount: 2, writeFunctionCount: 1 })
    assert.equal(Object.prototype.hasOwnProperty.call(summary, 'source'), false)
  })

  it('reports post-edit delivery state and blocks network drift from looking live', () => {
    const project = buildDappProject({ address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', contractName: 'Token', abi: ABI })
    const delivery = assessDappProjectDelivery(project.files, { activeNetwork: 'main', expectedNetwork: 'nile', realReadVerified: false, realWriteVerified: false })
    assert.equal(delivery.staticOk, true)
    assert.equal(delivery.ok, false, 'network drift keeps the delivery report from being ready')
    assert.equal(delivery.checks.find((check) => check.id === 'network-binding').ok, false)
    assert.equal(delivery.liveVerification.read, false)
    assert.equal(delivery.liveVerification.write, false)
    assert.match(delivery.contentDigest, /^[a-f0-9]{8}$/)
  })
})

describe('DApp ABI identity boundaries', () => {
  it('keeps compiler-produced long event and tuple names usable by an ABI consumer', async () => {
    const { default: solc } = await import('solc')
    const { utils } = await import('ethers')
    const eventName = 'Event' + 'x'.repeat(130)
    const field = 'field' + 'y'.repeat(100)
    const source = `pragma solidity ^0.8.0; contract LongAbi { struct Data {uint ${field};} event ${eventName}(uint indexed key); function take(Data calldata d) external pure returns(uint){return d.${field};} }`
    const compiled = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Long.sol': { content: source } }, settings: { outputSelection: { '*': { '*': ['abi'] } } } })))
    const abi = compiled.contracts['Long.sol'].LongAbi.abi
    const project = buildDappProject({ address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', abi })
    const original = new utils.Interface(abi)
    const generated = new utils.Interface(project.manifest.contract.abi)
    const log = original.encodeEventLog(original.getEvent(eventName), [7])
    assert.equal(generated.parseLog(log).name, eventName)
    assert.equal(generated.encodeFunctionData('take', [{ [field]: 42 }]), original.encodeFunctionData('take', [{ [field]: 42 }]))
    assert.deepEqual(project.manifest.contract.abi, abi)
  })
})
