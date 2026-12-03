/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import tape from 'tape'
import { util } from '@remix-project/remix-lib'
import { TraceAnalyser } from '../src/trace/traceAnalyser'
import { TraceCache } from '../src/trace/traceCache'
import { StorageViewer } from '../src/storage/storageViewer'
import { StorageResolver } from '../src/storage/storageResolver'

// Production trace/storage consumers with bounded synthetic structLogs. These
// tests do not stand in for public UI, live VM execution, or source mapping.
const A = '0x' + '11'.repeat(20)
const B = '0x' + '22'.repeat(20)
const C = '0x' + '33'.repeat(20)
const word = (value: number) => '0x' + value.toString(16).padStart(64, '0')
const hash = (slot: number) => util.sha3_256(word(slot))
const tx = { to: A, input: '0x', hash: '0xtransaction', blockHash: '0xblock' }

class Script {
  logs: any[] = []
  depth = 1

  constructor () { this.step('JUMPDEST') }

  step (op: string, stack: string[] = [], flags = {}) {
    const index = this.logs.length
    this.logs.push({ op, stack, depth: this.depth, memory: [], gas: '1000000', gasCost: '1', pc: index, ...flags })
    return index
  }

  write (slot: number, value: number) { return this.step('SSTORE', [word(value), word(slot)]) + 1 }

  call (address: string, op = 'CALL', enter = true) {
    const stack = [word(0), word(0), word(0), word(0)]
    if (op === 'CALL' || op === 'CALLCODE') stack.push(word(0))
    stack.push(address, word(100000))
    const index = this.step(op, stack)
    if (enter) {
      this.depth++
      this.step('JUMPDEST')
    } else this.step('POP', [word(1)])
    return index
  }

  exit (revert = false) {
    const index = this.step(revert ? 'REVERT' : 'RETURN', [word(0), word(0)], revert ? { invalidDepthChange: true } : {})
    this.depth--
    this.step('JUMPDEST', [word(revert ? 0 : 1)])
    return index
  }

  resume (result: number | string = 1, levels = 1) {
    const last = this.logs[this.logs.length - 1]
    last.invalidDepthChange = last.op !== 'RETURN' && last.op !== 'STOP'
    this.depth -= levels
    return this.step('POP', [typeof result === 'string' ? result : word(result)])
  }

  finish () { this.step('STOP'); return this.logs }
}

function analyse (script: Script, cache = new TraceCache()) {
  new TraceAnalyser(cache).analyse(script.finish(), tx)
  return cache
}

function value (cache: TraceCache, index: number, address = A, slot = 0) {
  const entry = cache.accumulateStorageChanges(index, address, {})[hash(slot)]
  return entry ? parseInt(entry.value, 16) : undefined
}

function callerChild (revert = false, op = 'CALL') {
  const script = new Script()
  script.write(0, 11)
  const before = script.call(B, op)
  const inside = script.write(0, 99)
  script.step('JUMPDEST')
  const exit = script.exit(revert)
  const final = script.write(0, 22)
  return { script, before, inside, exit, final }
}

tape('storage lifecycle: normal CALL and caught child REVERT keep immutable historical writes', t => {
  for (const revert of [false, true]) {
    const f = callerChild(revert)
    const cache = analyse(f.script)
    t.equal(value(cache, f.before), 11, 'outer write remains visible before the call')
    t.equal(value(cache, f.inside, B), 99, 'temporary child write is visible before its exit')
    t.equal(value(cache, f.exit, B), 99, 'the exit instruction has pre-execution state')
    t.equal(value(cache, f.exit + 1), 11, 'child exit preserves outer state')
    t.equal(value(cache, f.exit + 1, B), revert ? undefined : 99, 'only a failed child returns to baseline')
    t.equal(value(cache, f.final), 22, 'later caller write remains addressed')
    t.equal(value(cache, f.before), 11, 'reverse lookup remains stable')
    const stores = Object.values(cache.sstore).filter((change: any) => change.key) as any[]
    t.deepEqual(stores.map(change => parseInt(change.value, 16)), [11, 99, 22], 'raw SSTORE facts are retained; undo does not masquerade as SSTORE')
  }
  t.end()
})

tape('storage lifecycle: repeated child calls restore the latest committed overlay, not initial state', t => {
  const script = new Script()
  script.call(B)
  script.write(0, 99)
  script.exit()
  const beforeSecond = script.call(B)
  const temporary = script.write(0, 123)
  script.step('JUMPDEST')
  const failedExit = script.exit(true)
  const cache = analyse(script)
  t.equal(value(cache, beforeSecond, B), 99)
  t.equal(value(cache, temporary, B), 123)
  t.equal(value(cache, failedExit + 1, B), 99)
  t.equal(value(cache, temporary, B), 123, 'replaying the temporary child remains possible')
  t.end()
})

tape('storage lifecycle: a parent failure rolls back committed descendants without erasing their past', t => {
  const script = new Script()
  script.write(0, 11)
  script.call(C)
  script.write(0, 17)
  script.exit()
  const beforeB = script.call(B)
  script.write(0, 31)
  script.call(C)
  const insideC = script.write(0, 41)
  script.step('JUMPDEST')
  const committedC = script.exit()
  const failedB = script.exit(true)
  const cache = analyse(script)
  t.equal(value(cache, insideC, C), 41)
  t.equal(value(cache, committedC + 1, C), 41, 'successful descendant is visible until its parent fails')
  t.equal(value(cache, failedB + 1, C), 17, 'ancestor failure restores the descendant entry value')
  t.equal(value(cache, failedB + 1, B), undefined, 'ancestor own first write returns to unknown baseline')
  t.equal(value(cache, failedB + 1, A), 11, 'surviving caller is untouched')
  t.equal(value(cache, beforeB, C), 17)
  t.equal(value(cache, insideC, C), 41, 'historical committed descendant is not truncated')
  t.end()
})

tape('storage lifecycle: DELEGATECALL and CALLCODE share storage owner but have balanced frames', t => {
  for (const op of ['DELEGATECALL', 'CALLCODE']) {
    for (const revert of [false, true]) {
      const f = callerChild(revert, op)
      const cache = analyse(f.script)
      t.equal(value(cache, f.before), 11, op + ' caller entry')
      t.equal(value(cache, f.inside), 99, op + ' uses caller storage')
      t.equal(value(cache, f.exit + 1), revert ? 11 : 99, op + ' exit semantics')
      t.equal(value(cache, f.final), 22, op + ' caller can write after return')
      t.deepEqual(cache.accumulateStorageChanges(f.final, B, {}), {}, op + ' code address is not the storage owner')
    }
  }
  t.end()
})

tape('storage lifecycle: STATICCALL and no-frame calls do not pop the caller storage context', t => {
  for (const [op, enter] of [['STATICCALL', true], ['CALL', false], ['STATICCALL', false]] as Array<[string, boolean]>) {
    const script = new Script()
    script.write(0, 11)
    script.call(B, op, enter)
    if (enter) script.exit()
    const final = script.write(0, 22)
    const cache = analyse(script)
    t.equal(value(cache, final), 22, op + ' enter=' + enter)
    t.equal(cache.sstore[final].address, A, 'post-call write has a real owner')
  }
  t.end()
})

tape('storage lifecycle: a whole-transaction REVERT preserves pre-exit state and rolls back only afterward', t => {
  const script = new Script()
  script.write(0, 11)
  script.call(B)
  script.write(0, 99)
  script.exit()
  const revertIndex = script.step('REVERT', [word(0), word(0)], { error: true })
  const cache = new TraceCache()
  new TraceAnalyser(cache).analyse(script.logs, tx)
  t.equal(value(cache, revertIndex), 11)
  t.equal(value(cache, revertIndex, B), 99)
  t.equal(value(cache, revertIndex + 1), undefined, 'virtual post-trace state returns to baseline')
  t.equal(value(cache, revertIndex + 1, B), undefined, 'committed nested writes are also reverted')
  t.end()
})

tape('storage lifecycle: unknown overlays fall back; nonempty origins and known zero remain distinct', async t => {
  const f = callerChild(true)
  const cache = analyse(f.script)
  const origin = { [hash(0)]: { key: word(0), value: word(7) }, [hash(9)]: { key: word(9), value: word(19) } }
  const original = JSON.stringify(origin)
  t.deepEqual(cache.accumulateStorageChanges(f.exit + 1, B, origin), origin, 'a rollback marker restores supplied baseline')
  t.equal(JSON.stringify(origin), original, 'the caller baseline is not mutated')
  let reads = 0
  const resolver = new StorageResolver({
    web3: {
      debug: {
        storageRangeAt: (_block, _tx, _address, _start, _limit, cb) => {
          reads++
          cb(null, { storage: origin, nextKey: null })
        }
      }
    }
  })
  const viewer = new StorageViewer({ tx, stepIndex: f.exit + 1, address: B }, resolver, cache)
  const result = await new Promise<any>((resolve, reject) => viewer.storageSlot(word(0), (error, slot) => error ? reject(error) : resolve(slot)))
  t.equal(result.value, word(7), 'unknown entry value is resolved from the real StorageResolver contract')
  t.equal(reads, 1)
  t.deepEqual(viewer.storageChanges, {}, 'internal rollback markers never leak into StorageViewer')
  const denied = new StorageResolver({ web3: { debug: { storageRangeAt: (...args) => args[args.length - 1](new Error('baseline unavailable')) } } })
  const deniedViewer = new StorageViewer({ tx, stepIndex: f.exit + 1, address: B }, denied, cache)
  const failure = await new Promise<any>(resolve => deniedViewer.storageSlot(word(0), (error, slot) => resolve({ error, slot })))
  t.equal(failure.error?.message, 'baseline unavailable', 'fallback failure is preserved at the viewer boundary; no zero is fabricated here')
  t.equal(failure.slot, undefined)

  const zero = new Script()
  zero.write(0, 0)
  zero.call(B, 'DELEGATECALL')
  zero.write(0, 99)
  const exit = zero.exit(true)
  const zeroCache = analyse(zero)
  t.equal(value(zeroCache, exit + 1), 0, 'known zero is a concrete overlay, not the unknown marker')
  t.equal(zeroCache.accumulateStorageChanges(exit + 1, A, origin)[hash(0)].value, word(0), 'known zero overrides nonzero baseline')
  t.end()
})

tape('storage lifecycle: 64/128 checkpoints and 70 same-index rollbacks preserve all history', t => {
  for (const count of [63, 64, 65, 127, 128, 129]) {
    const script = new Script()
    const indices = []
    for (let slot = 1; slot <= count; slot++) indices.push(script.write(slot, slot))
    const before = script.call(B, 'DELEGATECALL')
    let lastChildWrite
    for (let slot = 1; slot <= 70; slot++) lastChildWrite = script.write(slot, 1000 + slot)
    script.step('JUMPDEST')
    const exit = script.exit(true)
    const cache = new TraceCache()
    let snapshotsBefore: any[] = []
    let pastBefore
    const push = cache.pushStoreChanges.bind(cache)
    cache.pushStoreChanges = (...args) => {
      push(...args)
      if (args[0] === lastChildWrite && args[2]) {
        snapshotsBefore = JSON.parse(JSON.stringify(cache.storageChangeSnapshotsByAddress[A] || []))
        pastBefore = cache.accumulateStorageChanges(before, A, {})
      }
    }
    analyse(script, cache)
    const original = Object.fromEntries(Array.from({ length: count }, (_, i) => [hash(i + 1), { key: word(i + 1), value: word(i + 1) }]))
    t.deepEqual(cache.accumulateStorageChanges(before, A, {}), original, count + ' prior writes retained')
    t.deepEqual(cache.accumulateStorageChanges(exit + 1, A, {}), original, count + ' restores every changed slot at one index')
    t.deepEqual(cache.accumulateStorageChanges(before, A, {}), pastBefore, 'past projection is unchanged after appending rollback')
    t.deepEqual((cache.storageChangeSnapshotsByAddress[A] || []).slice(0, snapshotsBefore.length), snapshotsBefore, 'earlier snapshots are immutable')
    t.equal(Object.values(cache.sstore).filter((entry: any) => entry.key).length, count + 70, 'raw SSTORE count excludes undo deltas')
    for (const boundary of [63, 64, 65, 127, 128, 129].filter(n => n <= count)) {
      t.equal(Object.keys(cache.accumulateStorageChanges(indices[boundary - 1], A, {})).length, boundary, 'history at checkpoint boundary ' + boundary)
    }
    const origin = { [hash(80)]: { key: word(80), value: word(800) } }
    t.equal(cache.accumulateStorageChanges(exit + 1, A, origin)[hash(80)].value, count >= 80 ? word(80) : word(800), 'baseline merging also works after rollback checkpoints')
  }
  t.end()
})

tape('storage lifecycle: unknown baseline markers survive a checkpoint inside one rollback batch', t => {
  const script = new Script()
  script.call(B)
  let lastWrite
  for (let slot = 1; slot <= 70; slot++) lastWrite = script.write(slot, 1000 + slot)
  script.step('JUMPDEST')
  const exit = script.exit(true)
  const cache = analyse(script)
  const snapshots = cache.storageChangeSnapshotsByAddress[B]
  t.equal(snapshots?.[1]?.changeCount, 128, 'a checkpoint falls inside the 70-slot rollback batch')
  t.equal(snapshots?.[1]?.index, exit + 1, 'all rollback deltas share the post-exit index')
  t.deepEqual(cache.accumulateStorageChanges(exit + 1, B, {}), {}, 'both checkpointed and tail markers restore unknown overlay')
  const origin = { [hash(1)]: { key: word(1), value: word(7) }, [hash(70)]: { key: word(70), value: word(9) } }
  const original = JSON.stringify(origin)
  t.deepEqual(cache.accumulateStorageChanges(exit + 1, B, origin), origin, 'checkpointed and tail markers both restore nonempty baseline')
  t.equal(JSON.stringify(origin), original, 'baseline input is still immutable')
  t.equal(value(cache, lastWrite, B, 1), 1001, 'pre-rollback checkpoint remains usable')
  t.equal(value(cache, lastWrite, B, 70), 1070, 'pre-rollback tail remains usable')
  t.end()
})

tape('storage lifecycle: parent resume result distinguishes successful code-end from failed SSTORE', t => {
  for (const op of ['CALL', 'DELEGATECALL', 'CALLCODE']) {
    for (const success of [true, false]) {
      const script = new Script()
      script.write(0, 11)
      const before = script.call(B, op)
      const childWrite = script.write(0, 99)
      // Both traces end the child on SSTORE and receive the provider's inferred
      // invalidDepthChange. Only the actual CALL result distinguishes success.
      const after = script.resume(success ? 1 : 0)
      const final = script.write(0, 22)
      const cache = analyse(script)
      const owner = op === 'CALL' ? B : A
      t.equal(value(cache, before), 11, op + ' caller history remains stable')
      t.equal(value(cache, after, owner), success ? 99 : op === 'CALL' ? undefined : 11, op + ' success=' + success + ' uses the actual call result')
      t.equal(value(cache, final), 22, 'caller can continue after the boundary')
      t.equal(cache.sstore[childWrite].value, word(99), 'even a failing final SSTORE remains a raw trace fact')
    }
  }
  t.end()
})

tape('storage lifecycle: CREATE code-end uses returned address versus zero', t => {
  for (const success of [true, false]) {
    const script = new Script()
    const call = script.step('CREATE', [word(0), word(0), word(0)])
    script.depth++
    script.step('JUMPDEST')
    script.write(0, 99)
    const after = script.resume(success ? B : word(0))
    const cache = analyse(script)
    t.equal(value(cache, after, '(Contract Creation - Step ' + call + ')'), success ? 99 : undefined, 'nonzero CREATE result commits; zero rolls back')
  }
  t.end()
})

tape('storage lifecycle: a successful code-end child still rolls back with its ancestor', t => {
  const script = new Script()
  script.write(0, 11)
  script.call(B)
  script.write(0, 31)
  script.call(C)
  script.write(0, 41)
  const afterC = script.resume(1)
  const failedB = script.exit(true)
  const cache = analyse(script)
  t.equal(value(cache, afterC, C), 41, 'code-end child commits before ancestor failure')
  t.equal(value(cache, failedB + 1, C), undefined, 'ancestor failure rolls back the committed descendant')
  t.equal(value(cache, failedB + 1, B), undefined)
  t.equal(value(cache, failedB + 1), 11, 'surviving caller retains its own write')
  t.end()
})

tape('storage lifecycle: inner REVERT does not mark an implicitly returned ancestor as failed', t => {
  const script = new Script()
  script.write(0, 11)
  script.call(B)
  script.write(0, 31)
  script.call(C)
  const temporary = script.write(0, 41)
  script.step('REVERT', [word(0), word(0)], { error: true })
  const after = script.resume(1, 2) // B ends immediately after its CALL; A receives success.
  const final = script.write(0, 22)
  const cache = analyse(script)
  t.equal(value(cache, after, C), undefined, 'inner frame alone failed')
  t.equal(value(cache, after, B), 31, 'middle frame succeeded independently at code end')
  t.equal(value(cache, final), 22)
  t.equal(value(cache, temporary, C), 41, 'inner history still remains readable')
  t.end()
})
