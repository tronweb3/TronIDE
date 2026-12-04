/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os'); const { spawn } = require('node:child_process')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', esModuleInterop: false } })
const { RemixdClient } = require('../../../libs/remixd/src/services/remixdClient.ts')
const { recoverInterruptedStages } = require('../../../libs/remixd/src/staging-recovery.ts')
const repo = path.resolve(__dirname, '../../..')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
for (const changed of ['none', 'replace', 'symlink', 'hardlink', 'other-root', 'unlink-recreate', 'anchor-replaced', 'after-rename', 'size8191', 'size8192', 'size8193', 'before-rename-unique', 'duplicate-original', 'manual-edit']) {
  test(`QA250 #258 real SIGKILL recovery preserves ownership boundary: ${changed}`, { skip: process.platform === 'win32' }, async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa250-owned-kill-')))
    const file = path.join(root, '.env'); fs.writeFileSync(file, 'original private bytes')
    const tmp = path.join(root, 'registry-tmp'); fs.mkdirSync(tmp)
    // Hold after the real inode registry and native metadata copy, before writing
    // the new content. No wallet, listeners, fake signal handlers or copied save.
    const program = `require('ts-node').register({transpileOnly:true,compilerOptions:{module:'CommonJS',esModuleInterop:false}});
      const fs=require('fs-extra'), native=require('fs'), path=require('path');
      const {atomicWriteFile}=require('./libs/remixd/src/atomic-write.ts');
      const truncate=fs.ftruncateSync, rename=fs.renameSync;
      const hold=()=>{native.writeFileSync(path.join(process.argv[1],'checkpoint'),'held');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20000)};
      fs.ftruncateSync=(...args)=>{if(process.argv[2]==='duplicate-original')hold();const value=truncate(...args);if(!['after-rename','before-rename-unique'].includes(process.argv[2]))hold();return value};
      fs.renameSync=(...args)=>{if(process.argv[2]==='before-rename-unique')hold();const value=rename(...args);if(process.argv[2]==='after-rename')hold();return value};
      atomicWriteFile(path.join(process.argv[1],'.env'),'complete new private bytes',()=>true,process.argv[1]);`
    const child = spawn(process.execPath, ['-e', program, root, changed], { cwd: repo, env: { ...process.env, TMPDIR: tmp }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''; child.stderr.on('data', x => { stderr += x }); let exited = false
    const done = new Promise(resolve => child.once('exit', (code, signal) => { exited = true; resolve({ code, signal }) }))
    const oldTmp = process.env.TMPDIR
    try {
      const start = Date.now()
      while (!fs.existsSync(path.join(root, 'checkpoint')) && Date.now() - start < 10000) { if (exited) break; await wait(10) }
      assert.equal(exited, false, stderr); assert.ok(fs.existsSync(path.join(root, 'checkpoint')), stderr)
      const registryDir = path.join(tmp, `tronide-remixd-staging-${process.getuid()}`)
      const entry = JSON.parse(fs.readFileSync(path.join(registryDir, fs.readdirSync(registryDir)[0]), 'utf8'))
      const stage = path.basename(entry.temp); assert.ok(stage)
      process.env.TMPDIR = tmp
      const client = new RemixdClient(); client.sharedFolder(root)
      assert.equal(fs.existsSync(path.join(root, stage)), changed !== 'after-rename', 'live helper staging must not be reclaimed')
      assert.equal(Object.keys(client.list()).some(name => name.includes(stage)), false)
      child.kill('SIGKILL'); assert.deepEqual(await done, { code: null, signal: 'SIGKILL' })
      const stagedPath = path.join(root, stage)
      if (changed === 'replace' || changed === 'symlink') { fs.renameSync(stagedPath, path.join(root, 'owned-original-stage')); if (changed === 'replace') fs.writeFileSync(stagedPath, 'unrelated replacement'); else fs.symlinkSync(file, stagedPath) }
      if (changed === 'manual-edit') fs.writeFileSync(stagedPath, 'x'.repeat(Buffer.byteLength('original private bytes')))
      if (changed === 'unlink-recreate') { fs.unlinkSync(stagedPath); fs.writeFileSync(stagedPath, 'unrelated recreated bytes') }
      if (changed === 'anchor-replaced') { fs.renameSync(entry.anchor, path.join(root, 'old-owned-anchor')); fs.writeFileSync(entry.anchor, 'unrelated anchor') }
      if (changed.startsWith('size')) {
        const record = path.join(registryDir, fs.readdirSync(registryDir)[0]); const value = fs.readFileSync(record, 'utf8'); const size = Number(changed.slice(4)); assert.ok(value.length < size)
        fs.writeFileSync(record, value + ' '.repeat(size - Buffer.byteLength(value)))
      }
      if (changed === 'hardlink') fs.linkSync(stagedPath, path.join(root, 'other-alias'))
      const recoveryRoot = changed === 'other-root' ? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa250-other-root-'))) : root
      recoverInterruptedStages(recoveryRoot)
      const reclaimed = ['none', 'after-rename', 'size8191', 'size8192', 'duplicate-original'].includes(changed)
      assert.equal(fs.readFileSync(file, 'utf8'), changed === 'after-rename' ? 'complete new private bytes' : 'original private bytes')
      assert.equal(fs.existsSync(stagedPath), !reclaimed)
      const registry = path.join(tmp, `tronide-remixd-staging-${process.getuid()}`)
      assert.equal(fs.readdirSync(registry).length, reclaimed ? 0 : 1)
      if (changed === 'before-rename-unique') assert.equal(fs.readFileSync(stagedPath, 'utf8'), 'complete new private bytes')
      if (changed === 'manual-edit') assert.equal(fs.readFileSync(stagedPath, 'utf8'), 'x'.repeat(Buffer.byteLength('original private bytes')))
      if (changed === 'replace') assert.equal(fs.readFileSync(stagedPath, 'utf8'), 'unrelated replacement')
    } finally {
      if (oldTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = oldTmp
      if (!exited) { child.kill('SIGKILL'); await done }
    }
  })
}

const { isDuplicateContent } = require('../../../libs/remixd/src/staging-recovery.ts')
for (const size of [65535, 65536, 65537]) {
  test(`QA250 #258 recovery content comparison covers exact buffer boundary ${size}`, () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa250-compare-')))
    const source = path.join(root, 'stage'); const target = path.join(root, 'destination')
    fs.writeFileSync(source, 'a'.repeat(size)); fs.writeFileSync(target, 'a'.repeat(size))
    assert.equal(isDuplicateContent(source, target), true)
    fs.writeFileSync(target, 'a'.repeat(size - 1) + 'b')
    assert.equal(isDuplicateContent(source, target), false, 'a different final byte must survive at every boundary')
    fs.unlinkSync(target); assert.equal(isDuplicateContent(source, target), false)
  })
}
