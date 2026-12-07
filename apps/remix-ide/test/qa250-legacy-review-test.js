/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { scanBytecode } = require('../src/app/lib/prague-osaka-compatibility')

test('QA250 #98 review preserves blockers after computed legacy jumps without guessing constructor CODESIZE', async () => {
  const { createVM } = require('@tvmjs/vm')
  const vm = await createVM()
  let reached = []
  vm.tvm.events.on('step', step => reached.push(step.pc))
  for (const [name, code] of [['PC', '60035801565b601e1e00'], ['CODESIZE', '60053803565b601e1e00']]) {
    reached = []
    const execution = await vm.tvm.runCode({ code: Buffer.from(code, 'hex'), gasLimit: 1000000n })
    assert.ok(reached.includes(8), 'independent TVM actually reaches the CLZ byte after ' + name)
    assert.equal(execution.exceptionError?.error, 'invalid opcode')
    const result = scanBytecode(code, 'creation')
    assert.deepEqual(result.matches.map(match => [match.feature, match.pc]), [['clz', 8]])
    if (name === 'CODESIZE') assert.match(result.reason, /jump.*unverified/i)
    else assert.equal(result.reason, null)
  }
  const unreachable = scanBytecode('60006000355700601e1e00', 'creation')
  assert.deepEqual(unreachable.matches, [], 'known-false conditional jump cannot make trailing data executable')
  assert.equal(unreachable.reason, null)
})

test('QA250 #98 review bounds patch-loop memory as well as instruction count', () => {
  const push = value => '61' + value.toString(16).padStart(4, '0')
  function loop (length, tail = push(length) + '6000f3') {
    const prefix = offset => push(length) + push(offset) + '6000396000'
    const destination = prefix(0).length / 2
    const body = '5b80805360010180' + push(length) + '9010' + push(destination) + '5750' + tail
    return prefix((prefix(0) + body).length / 2) + body + '00'.repeat(length)
  }
  const small = scanBytecode(loop(32), 'creation')
  assert.deepEqual(small.matches, [])
  assert.equal(small.reason, null, 'ordinary small patches still complete')
  const script = `const {scanBytecode}=require(${JSON.stringify(require.resolve('../src/app/lib/prague-osaka-compatibility'))});console.log(JSON.stringify([${JSON.stringify(loop(2048))},${JSON.stringify(loop(2048, '60011e00'))}].map(code=>scanBytecode(code,'creation'))))`
  const child = spawnSync(process.execPath, ['--max-old-space-size=128', '-e', script], { encoding: 'utf8', timeout: 5000, maxBuffer: 20000 })
  assert.equal(child.error, undefined, 'bounded scan must not time out')
  assert.equal(child.signal, null, 'bounded scan must not exhaust its isolated heap')
  assert.equal(child.status, 0, child.stderr.slice(-500))
  const [limited, withClz] = JSON.parse(child.stdout)
  assert.match(limited.reason, /bounded work limit/)
  assert.match(withClz.reason, /bounded work limit/)
  assert.ok(withClz.matches.some(match => match.feature === 'clz'), 'exhausted analysis cannot declare the later constructor code unreachable')
})
