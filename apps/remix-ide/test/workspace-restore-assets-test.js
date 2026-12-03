'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const vm = require('node:vm')

test('actual build hook versions restore scripts by emitted content without changing stable URLs unnecessarily', (t) => {
  const output = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tronide-restore-assets-'))
  t.after(() => fs.rmSync(output, { recursive: true, force: true }))
  const pluginPath = 'assets/plugins/restorebackupzip'
  fs.mkdirSync(path.join(output, pluginPath), { recursive: true })
  const index = path.join(output, pluginPath, 'index.html')
  fs.writeFileSync(index, fs.readFileSync(path.join(__dirname, '../src', pluginPath, 'index.html')))
  fs.writeFileSync(path.join(output, pluginPath, 'restore-app.js'), 'restore v1')
  fs.writeFileSync(path.join(output, pluginPath, 'bundle.js'), 'vendor v1')
  fs.writeFileSync(path.join(output, 'main.js'), 'main v1')
  fs.writeFileSync(path.join(output, 'runtime.js'), 'runtime v1')
  fs.writeFileSync(path.join(output, 'backup-restore.js'), 'locale entry v1')
  const runnerPath = 'assets/plugins/scriptRunner'
  fs.mkdirSync(path.join(output, runnerPath), { recursive: true })
  fs.writeFileSync(path.join(output, runnerPath, 'index.html'), fs.readFileSync(path.join(__dirname, '../src', runnerPath, 'index.html')))
  fs.writeFileSync(path.join(output, runnerPath, 'script-runner.js'), 'runner v1')
  fs.writeFileSync(path.join(output, runnerPath, 'console-bridge.js'), 'console v1')
  fs.writeFileSync(path.join(output, 'index.html'), '<script src="main.js"></script>')
  const source = fs.readFileSync(path.join(__dirname, '../webpack.config.js'), 'utf8')
  const start = source.indexOf('class VersionedEntrypointAssetsPlugin')
  const end = source.indexOf('\n// Nx 15', start)
  assert.ok(start >= 0 && end > start)
  const Plugin = vm.runInNewContext(source.slice(start, end) + '\nVersionedEntrypointAssetsPlugin', {
    fs, path, crypto, packageJson: { version: 'test' }, process: { env: {} }
  })
  let done
  new Plugin().apply({ hooks: { done: { tap: (name, callback) => { done = callback } } } })
  const build = () => done({ compilation: { outputOptions: { path: output }, compiler: { options: { mode: 'production' } } } })
  const digest = text => crypto.createHash('md5').update(text).digest('hex').slice(0, 12)
  build()
  const first = fs.readFileSync(index, 'utf8')
  assert.ok(first.includes(`restore-app.js?v=${digest('restore v1')}`))
  assert.ok(first.includes(`bundle.js?v=${digest('vendor v1')}`))
  assert.ok(first.includes(`/runtime.js?v=${digest('runtime v1')}`))
  assert.ok(first.includes(`/backup-restore.js?v=${digest('locale entry v1')}`))
  const runnerHtml = fs.readFileSync(path.join(output, runnerPath, 'index.html'), 'utf8')
  assert.ok(runnerHtml.includes(`script-runner.js?v=${digest('runner v1')}`))
  assert.ok(runnerHtml.includes(`console-bridge.js?v=${digest('console v1')}`))
  assert.ok(fs.readFileSync(path.join(output, 'index.html'), 'utf8').includes(`main.js?v=${digest('main v1')}`))
  build()
  assert.equal(fs.readFileSync(index, 'utf8'), first)
  fs.writeFileSync(path.join(output, pluginPath, 'restore-app.js'), 'restore v2')
  build()
  const second = fs.readFileSync(index, 'utf8')
  assert.ok(second.includes(`restore-app.js?v=${digest('restore v2')}`))
  assert.ok(second.includes(`bundle.js?v=${digest('vendor v1')}`))
  assert.equal((second.match(/restore-app\.js\?v=/g) || []).length, 1)
})

test('remembered restore permissions are bound to every executable source file', () => {
  const root = path.resolve(__dirname, '../../..')
  const hash = crypto.createHash('sha256')
  for (const name of ['apps/remix-ide/src/assets/plugins/restorebackupzip/index.html', 'apps/remix-ide/src/assets/plugins/restorebackupzip/bundle.js', 'apps/remix-ide/src/assets/plugins/restorebackupzip/restore-app.js', 'apps/remix-ide/src/assets/plugins/restorebackupzip/locales.json', 'apps/remix-ide/src/backup-restore-entry.js', 'libs/remix-ui/i18n/runtime.js']) {
    hash.update(name); hash.update('\0'); hash.update(fs.readFileSync(path.join(root, name))); hash.update('\0')
  }
  const manager = fs.readFileSync(path.join(__dirname, '../src/remixAppManager.js'), 'utf8')
  const start = manager.indexOf("name: 'restorebackupzip'")
  assert.ok(manager.slice(start, manager.indexOf('return plugins.map', start)).includes(`hash: 'sha256:${hash.digest('hex')}'`))
})

test('bundled ZIP decoders accept intact CRC32 and reject damaged content in both execution paths', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/assets/plugins/restorebackupzip/bundle.js'), 'utf8')
  // Exercise the actual pinned codec classes, including the embedded worker
  // copy. No network/DOM/plugin bridge is involved in this narrow CRC control.
  const tableStart = source.indexOf('K=[];for(let e=0;e<256;e++)')
  const crcEnd = source.indexOf(',G={', tableStart)
  assert.ok(tableStart >= 0 && crcEnd > tableStart)
  const CRC = vm.runInNewContext('let ' + source.slice(tableStart, crcEnd) + ';X')
  for (const name of ['De', 'L']) {
    const start = source.indexOf(`class ${name}{constructor(e,{signature:`)
    const end = source.indexOf('class ', start + 6)
    assert.ok(start >= 0 && end > start)
    const Decoder = vm.runInNewContext(source.slice(start, end) + ';' + name, {
      X: CRC, t: CRC, ge: class {}, _: class {}, Le: 'Invalid signature', Uint8Array, DataView
    })
    for (const [content, signature] of [['123456789', 0xcbf43926], ['', 0]]) {
      const decoder = new Decoder(null, { signature, signed: true, compressed: false }, { chunkSize: 64 })
      const bytes = new Uint8Array(Buffer.from(content))
      assert.deepEqual(await decoder.append(bytes), bytes)
      await decoder.flush()
    }
    const damaged = new Decoder(null, { signature: 0xcbf43926, signed: true, compressed: false }, { chunkSize: 64 })
    await damaged.append(new Uint8Array(Buffer.from('12345678X')))
    await assert.rejects(damaged.flush(), /Invalid signature/)
  }
})
