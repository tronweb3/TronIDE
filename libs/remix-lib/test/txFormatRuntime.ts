/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
// Required, bounded runtime coverage. The broader historical txFormat suite
// remains separate; this gate does not claim its restricted audit cases ran.
import tape from 'tape'
import { ethers } from 'ethers'
import * as txFormat from '../src/execution/txFormat'

const coder = ethers.utils.defaultAbiCoder
const constructor = { type: 'constructor', inputs: [{ type: 'uint256', name: 'value' }] }
const contract = { evm: { bytecode: { object: '60006000', linkReferences: {} } } }

tape('txFormat runtime: constructor bytes and recorded typed arguments agree', t => {
  const expected = contract.evm.bytecode.object + coder.encode(['uint256'], ['9007199254740993']).slice(2)
  for (const params of ['"9007199254740993"', '9007199254740993']) {
    txFormat.buildData('Example', contract, {}, true, constructor, params, (error, result) => {
      t.error(error)
      t.equal(result.dataHex, expected, 'full bytes preserve the integer, including the constructor prefix')
      t.deepEqual(result.funArgs, ['9007199254740993'])
    }, undefined, undefined)
  }
  txFormat.encodeConstructorCallAndLinkLibraries(contract, '"9007199254740993"', constructor, {}, {}, (error, result) => {
    t.error(error)
    t.equal(result.dataHex, expected, 'manual entry agrees without needing libraries')
  })
  t.end()
})

tape('txFormat runtime: ordinary scalar, array and tuple calls match an independent ABI consumer', t => {
  const cases = [
    { signature: 'function set(uint256 value)', params: '"9007199254740993"', values: ['9007199254740993'] },
    { signature: 'function set(string value)', params: JSON.stringify('中文, [text] "quoted"'), values: ['中文, [text] "quoted"'] },
    { signature: 'function set(bool value)', params: 'false', values: [false] },
    { signature: 'function set(uint256[] values)', params: '["9007199254740993", "2"]', values: [['9007199254740993', '2']] },
    { signature: 'function set(tuple(uint256 n,bool enabled) value)', params: '["9007199254740993", true]', values: [['9007199254740993', true]] }
  ]
  for (const item of cases) {
    const iface = new ethers.utils.Interface([item.signature])
    const abi = JSON.parse(iface.getFunction('set').format(ethers.utils.FormatTypes.json))
    const expected = iface.encodeFunctionData('set', item.values)
    txFormat.encodeFunctionCall(item.params, abi, (error, result) => {
      t.error(error, item.signature)
      t.equal(result.dataHex, expected)
    })
    t.equal(txFormat.encodeData(abi, item.values, null).data, expected, 'replay encoder agrees')
  }
  t.end()
})

tape('txFormat runtime: canonical raw constructor and ordinary decode remain lossless', t => {
  const tail = coder.encode(['uint256'], [73]).slice(2)
  txFormat.buildData('Example', contract, {}, true, constructor, 'raw:0x' + tail, (error, result) => {
    t.error(error)
    t.equal(result.dataHex, contract.evm.bytecode.object + tail)
    t.deepEqual(result.funArgs, ['73'])
    t.equal(result.rawConstructorArgs, undefined)
  }, undefined, undefined)
  t.deepEqual(txFormat.decodeResponse(Buffer.from(coder.encode(['uint256'], [0]).slice(2), 'hex'), { outputs: [{ type: 'uint256' }] }), { 0: 'uint256: 0' })
  t.deepEqual(txFormat.decodeResponse(Buffer.from(coder.encode(['bool'], [false]).slice(2), 'hex'), { outputs: [{ type: 'bool' }] }), { 0: 'bool: false' })
  t.deepEqual(txFormat.decodeResponse(Buffer.alloc(0), { outputs: [] }), {})
  t.end()
})

tape('txFormat runtime: an ordinary input error settles once and does not poison the next call', t => {
  const abi = { type: 'function', name: 'set', stateMutability: 'nonpayable', inputs: [{ type: 'uint256' }] }
  let failures = 0
  txFormat.encodeFunctionCall('"not-a-number"', abi, error => { failures++; t.ok(error) })
  t.equal(failures, 1)
  txFormat.encodeFunctionCall('"73"', abi, (error, result) => {
    t.error(error)
    t.equal(result.dataHex, new ethers.utils.Interface(['function set(uint256)']).encodeFunctionData('set', [73]))
  })
  t.end()
})
