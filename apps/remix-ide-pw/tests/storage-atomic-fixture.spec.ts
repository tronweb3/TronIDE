import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const source = (name: string) => readFileSync(resolve(__dirname, '../../remix-ide/src', name), 'utf8')

// Real Chromium IndexedDB and the shipped BrowserFS bundle, with no IDE state,
// user database, network service, or fake transaction implementation involved.
test('workspace writes acknowledge commit and preserve old bytes after transaction abort', { tag: '@gate' }, async ({ page }) => {
  await page.route('https://storage-fixture.invalid/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Storage fixture</title>' }))
  await page.goto('https://storage-fixture.invalid/')
  await page.addScriptTag({ content: source('assets/js/browserfs.min.js') })
  await page.addScriptTag({ content: `{ const module = { exports: {} }; ${source('lib/workspace-storage/indexeddb-atomic.js')}; window.atomic = module.exports; }` })
  await page.addScriptTag({ content: `{ const module = { exports: {} }; ${source('lib/workspace-storage/durable-mirror.js')}; window.durable = module.exports; }` })
  const result = await page.evaluate(async () => {
    const browser = window as any
    const BFS = browser.BrowserFS
    const backend: any = await new Promise((resolve, reject) => BFS.getFileSystem({ fs: 'IndexedDB', options: { storeName: 'atomic-regression' } }, (e, fs) => e ? reject(e) : resolve(fs)))
    // Register observation before the adapter's completion listener. Chromium
    // runs promise microtasks between listeners of the same completion event.
    const events: string[] = []
    const nativeBegin = backend.store.beginTransaction.bind(backend.store)
    backend.store.beginTransaction = mode => {
      const wrapper = nativeBegin(mode)
      if (mode === 'readwrite') wrapper.tx.addEventListener('complete', () => events.push('complete'))
      return wrapper
    }
    browser.atomic.installAtomicIndexedDbWrites(backend, BFS)
    await new Promise<void>((resolve, reject) => backend.makeRootDirectory(e => e ? reject(e) : resolve()))
    events.length = 0
    BFS.initialize(backend)
    const fs = BFS.BFSRequire('fs')
    const run = (method, ...args): Promise<any> => new Promise((resolve, reject) => fs[method](...args, (e, value) => e ? reject(e) : resolve(value)))
    const read = path => run('readFile', path, 'utf8')
    let abortNext = false
    let transactions = 0
    const begin = backend.store.beginTransaction.bind(backend.store)
    backend.store.beginTransaction = mode => {
      const wrapper = begin(mode)
      if (mode === 'readwrite') {
        transactions++
        if (abortNext) {
          abortNext = false
          const commit = wrapper.commit
          // Abort after every put succeeded, but before transaction completion.
          wrapper.commit = callback => {
            // A real disk/quota abort exposes a DOMException with a read-only
            // numeric .code. Keep that error shape while aborting a native tx.
            Object.defineProperty(wrapper.tx, 'error', { value: new DOMException('Synthetic quota failure after put success', 'QuotaExceededError') })
            wrapper.tx.abort(); commit(callback)
          }
        }
      }
      return wrapper
    }
    const rejects = async (method, ...args) => {
      try { await run(method, ...args); return false } catch (_) { return true }
    }
    await run('writeFile', '/Contract.sol', 'original 中文', 'utf8')
    events.push('callback')
    const createTransactions = transactions
    transactions = 0
    abortNext = true
    const overwriteRejected = await rejects('writeFile', '/Contract.sol', 'replacement', 'utf8')
    const afterAbort = await read('/Contract.sol')
    const overwriteTransactions = transactions
    await run('writeFile', '/Contract.sol', 'retry ✓', 'utf8')
    const afterRetry = await read('/Contract.sol')
    abortNext = true
    const createRejected = await rejects('writeFile', '/Failed.sol', 'never committed', 'utf8')
    const missingNewFile = await rejects('stat', '/Failed.sol')
    await run('mkdir', '/folder')
    abortNext = true
    const renameRejected = await rejects('rename', '/Contract.sol', '/folder/Moved.sol')
    const afterRenameAbort = await read('/Contract.sol')
    const missingRenameTarget = await rejects('stat', '/folder/Moved.sol')
    await run('rename', '/Contract.sol', '/folder/Moved.sol')
    const afterRename = await read('/folder/Moved.sol')
    const exclusiveRejected = await rejects('writeFile', '/folder/Moved.sol', 'no overwrite', { flag: 'wx' })
    const directoryRejected = await rejects('writeFile', '/folder', 'no directory overwrite')
    await run('writeFile', '/binary', BFS.BFSRequire('buffer').Buffer.from([0, 255, 128, 10]))
    const binary = Array.from(await run('readFile', '/binary'))
    const sync = await new Promise((resolve, reject) => BFS.getFileSystem({ fs: 'InMemory' }, (e, fs) => e ? reject(e) : resolve(fs)))
    const mirror = await new Promise((resolve, reject) => BFS.FileSystem.AsyncMirror.Create({ sync, async: backend }, (e, fs) => e ? reject(e) : resolve(fs)))
    const controller = new browser.durable.DurableMirrorController(backend).install(mirror)
    BFS.initialize(mirror)
    abortNext = true
    fs.writeFileSync('/folder/Moved.sol', 'pending mirror bytes', 'utf8')
    const durabilityRejected = await controller.whenIdle().then(() => false, () => true)
    const failedStatus = controller.getStatus().state
    const failureName = controller.getStatus().error?.name
    let blockedWriteCode
    try { controller.assertWritable() } catch (error) { blockedWriteCode = error.code }
    BFS.initialize(backend)
    const durableOldBytes = await read('/folder/Moved.sol')
    BFS.initialize(mirror)
    await controller.retry()
    abortNext = true
    fs.mkdirSync('/retry-directory')
    const mkdirRejected = await controller.whenIdle().then(() => false, () => true)
    await controller.retry()
    fs.writeFileSync('/retry-directory/file.sol', 'after structural retry', 'utf8')
    await controller.whenIdle()
    BFS.initialize(backend)
    const recoveredBytes = await read('/folder/Moved.sol')
    const recoveredDirectory = await read('/retry-directory/file.sol')
    return { events: events.slice(0, 2), createTransactions, overwriteTransactions, overwriteRejected, afterAbort, afterRetry, createRejected, missingNewFile, renameRejected, afterRenameAbort, missingRenameTarget, afterRename, exclusiveRejected, directoryRejected, binary, durabilityRejected, failedStatus, failureName, blockedWriteCode, durableOldBytes, recoveredBytes, mkdirRejected, recoveredDirectory }
  })
  expect(result).toEqual({
    events: ['complete', 'callback'], createTransactions: 1, overwriteTransactions: 1,
    overwriteRejected: true, afterAbort: 'original 中文', afterRetry: 'retry ✓',
    createRejected: true, missingNewFile: true, renameRejected: true,
    afterRenameAbort: 'retry ✓', missingRenameTarget: true, afterRename: 'retry ✓',
    exclusiveRejected: true, directoryRejected: true, binary: [0, 255, 128, 10],
    durabilityRejected: true, failedStatus: 'failed', failureName: 'QuotaExceededError', durableOldBytes: 'retry ✓',
    blockedWriteCode: 'TRONIDE_STORAGE_UNAVAILABLE',
    recoveredBytes: 'pending mirror bytes', mkdirRejected: true, recoveredDirectory: 'after structural retry'
  })
})
