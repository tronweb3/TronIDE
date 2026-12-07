'use strict'

const test = require('tape')
const { runWorkspaceSearch } = require('../../src/app/search/workspace-search-runner')
const { runSearchJob } = require('../../src/app/search/workspace-search')

function fakeWorker (reply, readyDelay = 0) {
  const worker = { stopped: 0, jobs: 0, postMessage (job) { this.jobs++; if (reply) setTimeout(() => this.onmessage && this.onmessage({ data: { result: runSearchJob(job) } }), 0) }, terminate () { this.stopped++ } }
  setTimeout(() => worker.onmessage && worker.onmessage({ data: { type: 'ready' } }), readyDelay)
  return worker
}

test('regex worker bounds hung work and cleans up on success/cancel/failure', async (t) => {
  const files = [{ path: 'A.js', content: 'hello\nhello' }]
  const options = { query: '^hello', useRegex: true, limits: { maxDurationMs: 25 } }
  const hanging = fakeWorker(false)
  let ticks = 0
  const interval = setInterval(() => ticks++, 2)
  try {
    await runWorkspaceSearch(files, options, { workerFactory: () => hanging })
    t.fail('hung worker must time out')
  } catch (error) { t.equal(error.type, 'timeout', 'bounded timeout reports an actionable error') }
  clearInterval(interval)
  t.ok(ticks > 0, 'main-thread event loop stays available')
  t.equal(hanging.stopped, 1, 'timeout terminates worker once')
  t.equal(hanging.onmessage, null, 'late responses detached')
  const completed = fakeWorker(true)
  const result = await runWorkspaceSearch(files, options, { replacement: 'new', workerFactory: () => completed })
  t.equal(result.searchResult.totalMatches, 2, 'worker returns search matches')
  t.equal(result.replacePreview.updates[0].content, 'new\nnew', 'worker prepares replacements off-thread too')
  t.equal(completed.stopped, 1, 'success releases worker')
  const aborted = fakeWorker(false)
  const controller = new AbortController()
  const pending = runWorkspaceSearch(files, options, { signal: controller.signal, workerFactory: () => aborted })
  controller.abort()
  try { await pending; t.fail('cancel must reject') } catch (error) { t.equal(error.name, 'AbortError', 'cancellation is distinguishable from errors') }
  t.equal(aborted.stopped, 1, 'cancel terminates worker')
  try { await runWorkspaceSearch(files, options, { workerFactory: () => { throw new Error('CSP') } }); t.fail('worker creation must fail closed') } catch (error) { t.equal(error.type, 'worker', 'no synchronous regex fallback') }
  const literal = await runWorkspaceSearch(files, { query: 'hello' }, { workerFactory: () => { t.fail('literal search should not need a Worker') } })
  t.equal(literal.searchResult.totalMatches, 2, 'literal search remains available without Worker')
  t.end()
})

test('regex execution budget excludes cold worker startup without losing cancellation', async (t) => {
  const files = [{ path: 'A.js', content: 'aaaa!' }]
  const options = { query: 'a+', useRegex: true, limits: { maxDurationMs: 25 } }
  for (let attempt = 0; attempt < 2; attempt++) {
    const slow = fakeWorker(true, 75)
    const result = await runWorkspaceSearch(files, options, { workerFactory: () => slow })
    t.equal(result.searchResult.totalMatches, 1, 'valid regex succeeds after startup longer than its execution budget')
    t.equal(slow.jobs, 1, 'job is sent exactly once after readiness')
    t.equal(slow.stopped, 1, 'completed cold worker is released')
  }
  const loading = fakeWorker(true, 75)
  const controller = new AbortController()
  const pending = runWorkspaceSearch(files, options, { signal: controller.signal, workerFactory: () => loading })
  controller.abort()
  try { await pending; t.fail('startup cancellation must reject') } catch (error) { t.equal(error.name, 'AbortError', 'startup remains cancellable') }
  t.equal(loading.jobs, 0, 'no job is posted before readiness')
  t.equal(loading.stopped, 1, 'cancelled startup worker is released')
  t.equal(loading.onmessage, null, 'late readiness cannot restart cancelled work')
  const broken = fakeWorker(false)
  broken.postMessage = () => { throw new Error('could not clone job') }
  try { await runWorkspaceSearch(files, options, { workerFactory: () => broken }); t.fail('postMessage failure must reject') } catch (error) { t.equal(error.type, 'worker', 'asynchronous dispatch errors fail closed') }
  t.equal(broken.stopped, 1, 'dispatch error releases worker')
  t.end()
})

test('worker startup remains bounded when the script never becomes ready', async (t) => {
  const worker = { stopped: 0, postMessage () { t.fail('unready worker must not receive a job') }, terminate () { this.stopped++ } }
  try {
    await runWorkspaceSearch([{ path: 'A.js', content: 'a' }], { query: 'a', useRegex: true }, { workerFactory: () => worker })
    t.fail('unready worker must time out')
  } catch (error) {
    t.equal(error.type, 'worker-startup', 'startup failure is distinct from an expensive expression')
    t.ok(error.message.includes('Check your connection'), 'startup failure suggests connection recovery')
  }
  t.equal(worker.stopped, 1, 'startup deadline releases the worker')
  t.equal(worker.onmessage, null, 'late readiness is detached after startup timeout')
  t.end()
})
