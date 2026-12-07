'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { planRestore, nextWorkspaceName, restoreDirectory } = require('../src/assets/plugins/restorebackupzip/restore-app')
const file = filename => ({ filename, directory: false })
const dir = filename => ({ filename, directory: true })

test('canonical backups preserve workspace, nested unicode paths and original entry objects', () => {
  const entry = file('.workspaces/中文 workspace/contracts/审计.sol')
  const plan = planRestore([dir('.workspaces/'), dir('.workspaces/中文 workspace/'), entry])
  assert.equal(plan.length, 1)
  assert.equal(plan[0].name, '中文 workspace')
  assert.deepEqual(plan[0].entries, [{ path: 'contracts/审计.sol', directory: false, entry }])
})

test('older workspace and all-browser exports normalize to the same layout', () => {
  for (const prefix of ['tronideBackup/', 'tronideBackup.workspaces/', 'tronideBackup/.workspaces/']) {
    const plan = planRestore([dir(prefix + 'Demo/'), file(prefix + 'Demo/contracts/A.sol')])
    assert.equal(plan[0].name, 'Demo')
    assert.equal(plan[0].entries[0].path, 'contracts/A.sol')
  }
})

test('broken flat header backups become one workspace instead of one empty workspace per file', () => {
  const plan = planRestore([file('tronideBackupAudit.sol'), file('tronideBackupcontracts/审计.sol'), file('tronideBackupasset.bin')], 'tronideBackup-original-20260911T031234567Z.zip')
  assert.equal(plan.length, 1)
  assert.equal(plan[0].name, 'original')
  assert.deepEqual(plan[0].entries.map(e => e.path), ['Audit.sol', 'contracts/审计.sol', 'asset.bin'])
  assert.equal(planRestore([file('tronideBackupA.sol')], 'renamed.zip')[0].name, 'Restored workspace')
})

test('rejects unsupported and unsafe archives before offering any imports', () => {
  for (const entries of [[], [file('A.sol')], [file('.workspaces/A.sol')], [file('/.workspaces/W/A.sol')], [file('.workspaces/W/../A.sol')], [file('.workspaces/W/a\\b')], [file('.workspaces/W/A.sol'), file('.workspaces/W/A.sol')]]) {
    assert.throws(() => planRestore(entries))
  }
  assert.throws(() => planRestore([file('tronideBackupA.sol')], 'tronideBackup-../evil-20260911T031234567Z.zip'))
})

test('explicitly empty workspace directories remain valid; restores never reuse existing names', () => {
  assert.deepEqual(planRestore([dir('.workspaces/Empty/')]), [{ name: 'Empty', entries: [] }])
  assert.equal(nextWorkspaceName('Demo', ['Demo', 'Demo1', 'Demo2']), 'Demo3')
  assert.equal(nextWorkspaceName('Demo', []), 'Demo')
})

test('restore creates empty directories and reuses real Git directories without changing their files', async (t) => {
  const fs = require('node:fs/promises')
  const path = require('node:path')
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'tronide-restore-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, '.git'))
  await fs.writeFile(path.join(root, '.git/HEAD'), 'ref: refs/heads/main\n')
  const client = {
    call: async (plugin, method, relative) => {
      assert.equal(plugin, 'fileManager')
      const target = path.join(root, relative)
      if (method === 'mkdir') return fs.mkdir(target)
      assert.equal(method, 'readdir')
      return fs.readdir(target)
    }
  }
  await restoreDirectory(client, 'empty')
  await restoreDirectory(client, '.git')
  assert.deepEqual(await fs.readdir(path.join(root, 'empty')), [])
  assert.equal(await fs.readFile(path.join(root, '.git/HEAD'), 'utf8'), 'ref: refs/heads/main\n')
  await fs.writeFile(path.join(root, 'collision'), 'keep me')
  await assert.rejects(restoreDirectory(client, 'collision'), { code: 'ENOTDIR' })
  assert.equal(await fs.readFile(path.join(root, 'collision'), 'utf8'), 'keep me')
})

test('restore recognizes plugin bridge EEXIST but still verifies the existing path is a readable directory', async () => {
  const calls = []
  const client = {
    call: async (plugin, method, path) => {
      calls.push([method, path])
      if (method === 'mkdir') throw new Error('Error from IDE : File already exists Cannot create directory .git')
      return { '.git/HEAD': { isDirectory: false } }
    }
  }
  await restoreDirectory(client, '.git')
  assert.deepEqual(calls, [['mkdir', '.git'], ['readdir', '.git']])
  client.call = async (plugin, method) => {
    if (method === 'mkdir') throw new Error('File already exists Cannot create directory .git')
    throw new Error('Permission denied')
  }
  await assert.rejects(restoreDirectory(client, '.git'), /Permission denied/)
})

test('restore does not turn denied mkdir or other storage failures into success', async () => {
  for (const message of ['Permission denied', 'Quota exceeded', 'Workspace changed']) {
    const calls = []
    const client = { call: async (plugin, method) => { calls.push(method); throw new Error(message) } }
    await assert.rejects(restoreDirectory(client, '.git'), { message })
    assert.deepEqual(calls, ['mkdir'])
  }
})

test('directory restore forwards the captured workspace generation to mkdir', async () => {
  const context = { workspace: 'restored', generation: 7 }
  const calls = []
  await restoreDirectory({ call: async (...args) => calls.push(args) }, 'empty', context)
  assert.deepEqual(calls, [['fileManager', 'mkdir', 'empty', context]])
})

test('QA221 Finder metadata is omitted and recorded without dropping similarly named workspace files', () => {
  const source = file('.workspaces/中文/contracts/A.sol')
  const skipped = []
  const plan = planRestore([
    dir('__MACOSX/'), file('__MACOSX/._A.sol'), file('.DS_Store'),
    dir('.workspaces/'), source, file('.workspaces/中文/.DS_Store'),
    file('.workspaces/中文/contracts/__MACOSX/keep.sol'), file('.workspaces/中文/.DS_Store.sol')
  ], 'Finder.zip', { onSkippedEntry: path => skipped.push(path) })
  assert.equal(plan.length, 1)
  assert.equal(plan[0].name, '中文')
  assert.deepEqual(plan[0].entries.map(e => e.path), ['contracts/A.sol', 'contracts/__MACOSX/keep.sol', '.DS_Store.sol'])
  assert.equal(plan[0].entries[0].entry, source)
  assert.deepEqual(skipped, ['__MACOSX/', '__MACOSX/._A.sol', '.DS_Store', '.workspaces/中文/.DS_Store'])
})

test('QA221 one enclosing directory is removed without changing workspace or payload identity', () => {
  for (const root of ['Finder Export', '中文', 'tronideBackup-copy']) {
    const entry = file(root + '/.workspaces/工作区/A.sol')
    const skipped = []
    const plan = planRestore([
      dir(root + '/'), dir(root + '/.workspaces/'), dir(root + '/.workspaces/Empty/'), entry,
      dir(root + '/__MACOSX/'), file(root + '/__MACOSX/._A.sol'), file(root + '/.DS_Store')
    ], 'renamed.zip', { onSkippedEntry: path => skipped.push(path) })
    assert.deepEqual(plan.map(p => p.name), ['Empty', '工作区'])
    assert.deepEqual(plan[0].entries, [])
    assert.deepEqual(plan[1].entries, [{ path: 'A.sol', directory: false, entry }])
    assert.deepEqual(skipped, [root + '/__MACOSX/', root + '/__MACOSX/._A.sol', root + '/.DS_Store'])
    assert.equal(planRestore([entry], 'renamed.zip')[0].name, '工作区', 'explicit wrapper directory entries are optional')
  }
})

test('QA221 Finder tolerance still rejects unsafe metadata, mixed roots, duplicates and metadata-only archives', () => {
  for (const bad of ['__MACOSX/../escape', '/__MACOSX/a', '__MACOSX/a\\b', '__MACOSX/a\0b', './.DS_Store', 'wrapper/../.DS_Store', '__MACOSX//a', 'C:/.workspaces/W/A.sol']) {
    assert.throws(() => planRestore([file('.workspaces/W/A.sol'), file(bad)]), /Unsafe path/, bad)
  }
  for (const entries of [
    [file('.DS_Store'), dir('__MACOSX/'), file('__MACOSX/._x')],
    [file('outer/inner/.workspaces/W/A.sol')],
    [file('one/.workspaces/W/A.sol'), file('two/.workspaces/W/B.sol')],
    [file('.workspaces/W/A.sol'), file('outer/.workspaces/W/B.sol')],
    [file('outer/.workspaces/W/A.sol'), file('outer/readme.txt')],
    [file('outer/.workspaces/W/A.sol'), file('outer/.workspaces/W/A.sol')]
  ]) assert.throws(() => planRestore(entries), /Unsupported backup layout|No supported workspaces|Duplicate path/)
})
