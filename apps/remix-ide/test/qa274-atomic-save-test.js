/* QA274 contract tests written before atomic-write implementation. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const { createRequire } = require('node:module')
const repo = path.resolve(__dirname, '../../..')
const req = createRequire(path.join(repo, 'package.json'))
req('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', esModuleInterop: false } })
const { RemixdClient } = req('./libs/remixd/src/services/remixdClient.ts')
const disk = createRequire(path.join(repo, 'libs/remixd/package.json'))('fs-extra')
function fixture () {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'owned-qa274-contract-')))
  const file = path.join(root, 'README.md'); fs.writeFileSync(file, 'original'); fs.chmodSync(file, 0o640)
  const events = []; const client = new RemixdClient(); client.emit = (...event) => events.push(event); client.sharedFolder(root)
  return { root, file, client, events, content: () => fs.readFileSync(file, 'utf8'), names: () => fs.readdirSync(root).sort() }
}
function write (h, mode, content) { return mode === 'set' ? h.client.set({ path: 'README.md', content }) : h.client.setIfUnchanged({ path: 'README.md', content, expectedContent: 'original', mutationToken: h.client.getMutationContext() }) }
const isStageFd = (h, fd) => typeof fd === 'number' && h.names().some(name => /^\.env\.tronide-write-[a-f0-9]{32}$/.test(name) && fs.statSync(path.join(h.root, name)).ino === fs.fstatSync(fd).ino)

for (const mode of ['set', 'cas']) {
  for (const content of ['', '中文\n🌱', 'x'.repeat(4 * 1024 * 1024)]) {
    test(`QA274 ${mode} complete replacement preserves mode and exact bytes length=${Buffer.byteLength(content)}`, async () => {
      const h = fixture(); assert.equal(await write(h, mode, content), true); assert.equal(h.content(), content); assert.equal(fs.statSync(h.file).mode & 0o777, 0o640); assert.deepEqual(h.names(), ['README.md'])
    })
  }
  for (const method of ['fsyncSync', 'renameSync']) {
    test(`QA274 ${mode} ${method} failure preserves original destination`, async () => {
      const h = fixture(); const old = disk[method]; const failure = new Error('synthetic ' + method + ' failure')
      disk[method] = (...args) => { if (method === 'fsyncSync' && !isStageFd(h, args[0])) return old(...args); throw failure }
      try { await assert.rejects(write(h, mode, 'replacement'), error => error === failure) } finally { disk[method] = old }
      assert.equal(h.content(), 'original'); assert.deepEqual(h.names(), ['README.md']); assert.deepEqual(h.events, [])
    })
  }
  test(`QA274 ${mode} read-only existing destination is not replaced through directory permission`, async () => {
    const h = fixture(); fs.chmodSync(h.file, 0o444)
    await assert.rejects(write(h, mode, 'replacement')); assert.equal(h.content(), 'original'); assert.equal(fs.statSync(h.file).mode & 0o777, 0o444)
  })
}
test('QA274 CAS rechecks bytes after staging and preserves a newer external edit', async () => {
  const h = fixture(); const sync = disk.fsyncSync
  disk.fsyncSync = (...args) => { const result = sync(...args); if (!isStageFd(h, args[0])) return result; fs.writeFileSync(h.file, 'external newer'); return result }
  try { let result; await assert.doesNotReject(async () => { result = await write(h, 'cas', 'replacement') }); assert.equal(result, false) } finally { disk.fsyncSync = sync }
  assert.equal(h.content(), 'external newer'); assert.deepEqual(h.names(), ['README.md'])
})
test('QA274 new file and shared queued writers retain full latest content', async () => {
  const h = fixture(); const second = new RemixdClient(); second.emit = () => {}; second.sharedFolder(h.root)
  assert.equal(await h.client.set({ path: 'new/nested.txt', content: 'new complete' }), true)
  assert.equal(fs.readFileSync(path.join(h.root, 'new/nested.txt'), 'utf8'), 'new complete')
  await Promise.all([h.client.set({ path: 'README.md', content: 'first'.repeat(100000) }), second.set({ path: 'README.md', content: 'second'.repeat(100000) })])
  assert.equal(h.content(), 'second'.repeat(100000))
})
for (const mode of ['set', 'cas']) {
  test(`QA274 ${mode} partial staged write failure preserves original destination`, async () => {
    const h = fixture(); const writeSync = disk.writeFileSync; const failure = new Error('synthetic partial-stage ENOSPC')
    disk.writeFileSync = (fd, ...args) => { if (!isStageFd(h, fd)) return writeSync(fd, ...args); fs.writeSync(fd, 'partial'); throw failure }
    try { await assert.rejects(write(h, mode, 'replacement'), error => error === failure) } finally { disk.writeFileSync = writeSync }
    assert.equal(h.content(), 'original'); assert.deepEqual(h.names(), ['README.md'])
  })
}
test('QA274 renamed or repermissioned destination during staging is not overwritten', async () => {
  for (const change of ['replace', 'permissions', 'remove']) {
    const h = fixture(); const sync = disk.fsyncSync
    disk.fsyncSync = (...args) => { const result = sync(...args); if (!isStageFd(h, args[0])) return result; if (change === 'permissions') fs.chmodSync(h.file, 0o444); else { fs.unlinkSync(h.file); if (change === 'replace') fs.writeFileSync(h.file, 'other file') } return result }
    try { await assert.rejects(write(h, 'set', 'replacement'), /destination changed/) } finally { disk.fsyncSync = sync }
    if (change === 'remove') assert.equal(fs.existsSync(h.file), false)
    else assert.equal(h.content(), change === 'replace' ? 'other file' : 'original')
    assert.equal(h.names().some(name => name.startsWith('.env.tronide-write-')), false)
  }
})
test('QA274 stale root and CAS owner after staging preserve original bytes', async () => {
  for (const mode of ['set', 'cas']) {
    const h = fixture(); const another = fixture(); const sync = disk.fsyncSync
    disk.fsyncSync = (...args) => { const result = sync(...args); if (!isStageFd(h, args[0])) return result; h.client.sharedFolder(another.root); return result }
    try {
      if (mode === 'cas') assert.equal(await write(h, mode, 'replacement'), false)
      else await assert.rejects(write(h, mode, 'replacement'), /shared folder changed/)
    } finally { disk.fsyncSync = sync }
    assert.equal(h.content(), 'original'); assert.equal(another.content(), 'original'); assert.deepEqual(h.names(), ['README.md'])
  }
})
test('QA274 hard-linked destination is refused rather than silently separating aliases', async () => {
  const h = fixture(); fs.linkSync(h.file, path.join(h.root, 'alias.md'))
  await assert.rejects(write(h, 'set', 'replacement'), /hard links/); assert.equal(h.content(), 'original'); assert.equal(fs.readFileSync(path.join(h.root, 'alias.md'), 'utf8'), 'original')
})
test('QA274 macOS native ACL and xattr survive replacement', { skip: process.platform !== 'darwin' }, async () => {
  const { execFileSync } = require('node:child_process'); const h = fixture()
  execFileSync('/bin/chmod', ['+a', 'everyone deny execute', h.file]); execFileSync('/usr/bin/xattr', ['-w', 'user.qa274', 'original metadata', h.file])
  const acl = () => execFileSync('/bin/ls', ['-lde', h.file], { encoding: 'utf8' }).split('\n').slice(1).join('\n')
  const before = acl(); assert.match(before, /deny execute/)
  await write(h, 'set', 'replacement'); assert.equal(h.content(), 'replacement'); assert.equal(acl(), before)
  assert.equal(execFileSync('/usr/bin/xattr', ['-p', 'user.qa274', h.file], { encoding: 'utf8' }).trim(), 'original metadata')
})
for (const backend of ['default', 'fs.watch']) {
  test(`QA274 ${backend} atomic replacement keeps notifications and later external edits visible`, async () => {
    const h = fixture(); const chokidar = createRequire(path.join(repo, 'libs/remixd/package.json'))('chokidar')
    const watch = chokidar.watch; let watcher
    chokidar.watch = (...args) => {
      if (backend === 'fs.watch') args[1] = { ...args[1], useFsEvents: false, usePolling: false }
      watcher = watch(...args); return watcher
    }
    try { h.client.setupNotifications(h.root) } finally { chokidar.watch = watch }
    try {
      await new Promise(resolve => watcher.once('ready', resolve))
      const changed = new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Own change notification was lost')), 3000); watcher.once('change', value => { clearTimeout(timer); resolve(value) }) })
      await write(h, 'set', 'complete new bytes'); await changed
      assert.deepEqual(h.events, [['fileChanged', 'README.md']])
      assert.equal(h.client.trackDownStreamUpdate[h.file], undefined)
      // Chokidar coalesces same-path changes for 50 ms. Separate the edits so
      // this checks stale own-write suppression, not two OS events in one window.
      await new Promise(resolve => setTimeout(resolve, 100))
      const external = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('External change notification was lost')), 3000)
        const emit = h.client.emit
        h.client.emit = (...args) => { emit(...args); if (args[0] === 'changed') { clearTimeout(timer); resolve(args) } }
      })
      // A separate disk change must not be swallowed by a stale own-write marker.
      fs.writeFileSync(h.file, 'external later bytes'); assert.deepEqual(await external, ['changed', 'README.md'])
      assert.equal(h.content(), 'external later bytes')
      assert.equal(h.events.some(event => event.some(value => String(value).includes('.tronide-write-'))), false)
    } finally { await watcher.close() }
  })
}

test('QA274 metadata-copy failure never falls back to replacing the original', async () => {
  const h = fixture(); const commands = require('node:child_process'); const target = process.platform === 'win32' ? disk : commands
  const method = process.platform === 'win32' ? 'copyFileSync' : 'execFileSync'; const original = target[method]; const failure = new Error('synthetic metadata copier unavailable')
  target[method] = () => { throw failure }
  try { await assert.rejects(write(h, 'set', 'replacement'), error => error === failure) } finally { target[method] = original }
  assert.equal(h.content(), 'original'); assert.deepEqual(h.names(), ['README.md'])
})
test('QA274 an existing staging name is never overwritten or cleaned up as owned', async () => {
  const h = fixture(); const crypto = require('node:crypto'); const random = crypto.randomBytes
  const temp = path.join(h.root, '.env.tronide-write-' + '00'.repeat(16)); fs.writeFileSync(temp, 'not ours')
  crypto.randomBytes = size => Buffer.alloc(size)
  try { await assert.rejects(write(h, 'set', 'replacement'), error => error.code === 'EEXIST') } finally { crypto.randomBytes = random }
  assert.equal(h.content(), 'original'); assert.equal(fs.existsSync(temp), true, 'the foreign staging name must still exist'); assert.equal(fs.readFileSync(temp, 'utf8'), 'not ours')
})

test('QA274 a renewed same-directory mutation context rejects an older staged save', async () => {
  const h = fixture(); const sync = disk.fsyncSync
  disk.fsyncSync = (...args) => { const result = sync(...args); if (!isStageFd(h, args[0])) return result; h.client.sharedFolder(h.root); return result }
  try { await assert.rejects(write(h, 'set', 'replacement'), /shared folder changed/) } finally { disk.fsyncSync = sync }
  assert.equal(h.content(), 'original'); assert.deepEqual(h.names(), ['README.md'])
})

test('QA274 cleanup-denied staging remains private to shared AI and source-export policy', async () => {
  const h = fixture(); const { Module } = require('node:module')
  const source = path.join(repo, 'libs/remix-code-reader/src/services/credential-path.js')
  const loaded = new Module(source, module); loaded.filename = source; loaded.paths = Module._nodeModulePaths(path.dirname(source))
  loaded._compile(req('typescript').transpileModule(fs.readFileSync(source, 'utf8'), { compilerOptions: { module: 1 } }).outputText, source)
  const rename = disk.renameSync; const unlink = disk.unlinkSync; const failure = new Error('synthetic commit denial')
  disk.renameSync = () => { throw failure }; disk.unlinkSync = () => { throw new Error('synthetic cleanup denied') }
  try { await assert.rejects(write(h, 'set', 'opaque new fixture bytes'), error => error === failure) } finally { disk.renameSync = rename; disk.unlinkSync = unlink }
  const remaining = h.names().filter(name => name !== 'README.md'); assert.equal(remaining.length, 2)
  assert.equal(h.content(), 'original'); for (const file of remaining) {
    assert.equal(loaded.exports.isCredentialPath(file), true)
    assert.equal(loaded.exports.isCredentialPath('nested/' + file), true)
  }
})

test('QA250 #258 reserved interrupted staging is hidden in both directory APIs, without deleting lookalikes', () => {
  const h = fixture(); const reserved = '.env.tronide-write-' + 'ab'.repeat(16)
  fs.writeFileSync(path.join(h.root, reserved), 'private staged content')
  fs.writeFileSync(path.join(h.root, '.env.tronide-write-not-a-stage'), 'ordinary file')
  fs.mkdirSync(path.join(h.root, 'nested')); fs.writeFileSync(path.join(h.root, 'nested', reserved), 'nested private content')
  assert.equal(Object.keys(h.client.list()).some(name => name.endsWith(reserved)), false)
  assert.equal(Object.keys(h.client.resolveDirectory({ path: './' })).some(name => name.endsWith(reserved)), false)
  assert.equal(Object.keys(h.client.resolveDirectory({ path: 'nested' })).some(name => name.endsWith(reserved)), false)
  assert.equal(fs.readFileSync(path.join(h.root, reserved), 'utf8'), 'private staged content', 'unregistered legacy staging must never be deleted by name')
  assert.ok(Object.keys(h.client.list()).includes('.env.tronide-write-not-a-stage'))
})

for (const size of [31, 32, 33]) {
  test(`QA250 #258 reserved staging basename has exactly ${size} hex characters`, async () => {
    const h = fixture(); const name = '.env.tronide-write-' + 'a'.repeat(size); fs.writeFileSync(path.join(h.root, name), 'fixture bytes')
    assert.equal(Object.hasOwn(h.client.list(), name), size !== 32)
    if (size === 32) await assert.rejects(h.client.get({ path: name }), /reserved/)
    else assert.equal((await h.client.get({ path: name })).content, 'fixture bytes')
  })
}

test('QA250 #259 five native deny-delete ACL refusals preserve source and leave no staging copies', { skip: process.platform !== 'darwin' }, async () => {
  const { execFileSync } = require('node:child_process'); const h = fixture()
  execFileSync('/bin/chmod', ['+a', 'everyone deny delete', h.file])
  const acl = () => execFileSync('/bin/ls', ['-lde', h.file], { encoding: 'utf8' }).split('\n').slice(1).join('\n')
  const before = acl()
  for (let attempt = 0; attempt < 5; attempt++) {
    await assert.rejects(write(h, 'set', 'draft ' + attempt))
    assert.equal(h.content(), 'original'); assert.equal(acl(), before)
    assert.deepEqual(h.names(), ['README.md'])
  }
})

test('QA250 #258 filesystems without hard-link support retain atomic saving without guessed crash cleanup', async () => {
  const h = fixture(); const link = disk.linkSync
  disk.linkSync = () => { throw Object.assign(new Error('filesystem has no hard links'), { code: 'ENOTSUP' }) }
  try { assert.equal(await write(h, 'set', 'complete replacement'), true) } finally { disk.linkSync = link }
  assert.equal(h.content(), 'complete replacement'); assert.deepEqual(h.names(), ['README.md'])
})

test('QA274 shutdown drains accepted saves, rejects later saves and is repeatable', async () => {
  const h = fixture(); const { stopFileWrites } = req('./libs/remixd/src/services/remixdClient.ts')
  const mkdir = h.client.createDir.bind(h.client); let release; let entered
  const waiting = new Promise(resolve => { entered = resolve }); const held = new Promise(resolve => { release = resolve })
  h.client.createDir = async args => { entered(); await held; return mkdir(args) }
  const first = h.client.set({ path: 'new/queued.md', content: 'first' }); await waiting
  const second = h.client.set({ path: 'new/queued.md', content: 'second complete' })
  let drained = false; const stopping = stopFileWrites().then(() => { drained = true }); const repeated = stopFileWrites()
  await assert.rejects(h.client.set({ path: 'README.md', content: 'must not write' }), /stopping/)
  await assert.rejects(write(h, 'cas', 'must not write'), /stopping/)
  assert.equal(drained, false); assert.equal(fs.existsSync(path.join(h.root, 'new')), false)
  release(); await Promise.all([first, second, stopping, repeated]); assert.equal(drained, true)
  assert.equal(fs.readFileSync(path.join(h.root, 'new/queued.md'), 'utf8'), 'second complete'); assert.equal(h.content(), 'original')
})
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  for (const mode of ['set', 'cas']) {
    test(`QA274 actual CLI ${signal} drains queued ${mode} with no network listeners`, { skip: process.platform === 'win32' }, async () => {
      const { spawn } = require('node:child_process'); const h = fixture()
      fs.writeFileSync(path.join(h.root, 'OWNED-QA274'), 'QA274 isolated drain fixture')
      // Forward only Node preload flags so normal mutation gates reach the
      // real CLI in this child; never turn it into a second test runner.
      const preloads = []
      for (let index = 0; index < process.execArgv.length; index++) {
        if (process.execArgv[index] === '--require' || process.execArgv[index] === '-r') preloads.push(process.execArgv[index], process.execArgv[++index])
      }
      const child = spawn(process.execPath, [...preloads, path.join(repo, 'scripts/qa274-cli-drain-fixture.cjs'), h.root, mode], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] })
      let exited = false; let output = ''; const applied = new Set()
      const collect = bytes => {
        output += bytes
        // Preserve the mutation runner's proof marker across the child boundary,
        // but do not dump CLI output or count a generic child failure as a kill.
        for (const match of output.matchAll(/^\[QA_MUTATION_APPLIED\] [^\r\n]+(?=\r?\n)/gm)) {
          if (!applied.has(match[0])) { applied.add(match[0]); process.stderr.write(match[0] + '\n') }
        }
      }
      child.stdout.on('data', collect); child.stderr.on('data', collect)
      const done = new Promise(resolve => child.once('exit', (code, signal) => { exited = true; resolve({ code, signal }) }))
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms)); const start = Date.now()
      try {
        while (!fs.existsSync(path.join(h.root, 'checkpoint.json')) && Date.now() - start < 10000) {
          if (exited) break
          await wait(10)
        }
        assert.equal(exited, false, output); assert.ok(fs.existsSync(path.join(h.root, 'checkpoint.json')), output)
        assert.equal(JSON.parse(fs.readFileSync(path.join(h.root, 'checkpoint.json'))).pid, child.pid)
        child.kill(signal)
        while (Date.now() - start < 10000) { if (exited || /Stopping: draining accepted file saves/.test(output)) break; await wait(10) }
        assert.match(output, /Stopping: draining accepted file saves/)
        child.kill(signal)
        while (Date.now() - start < 10000) { if (exited || /Still draining/.test(output)) break; await wait(10) }
        assert.equal(exited, false, 'The real CLI must not exit while an accepted write is still queued')
        assert.match(output, /draining accepted file saves/i)
        assert.match(output, /still draining/i)
        fs.writeFileSync(path.join(h.root, 'release'), 'release')
        let timeout
        const result = await Promise.race([done, new Promise((resolve, reject) => { timeout = setTimeout(() => reject(new Error('Owned CLI did not drain')), 10000) })]).finally(() => clearTimeout(timeout))
        assert.deepEqual(result, { code: 0, signal: null }, output)
        assert.ok(fs.existsSync(path.join(h.root, 'new/README.md')), output)
        assert.equal(fs.readFileSync(path.join(h.root, 'new/README.md'), 'utf8'), mode === 'cas' ? 'CAS complete' : 'first complete')
        assert.equal(h.content(), 'original')
      } finally { if (!exited) { child.kill('SIGKILL'); await done } }
    })
  }
}
