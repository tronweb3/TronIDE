/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const ts = require('typescript')
const git = require('isomorphic-git')
const { isGeneratedGitPath } = require('../src/lib/git-review')
const { lineDiff } = require('../src/lib/git-line-diff')

async function fixture (run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-git-review-'))
  const file = path.resolve(__dirname, '../src/app/files/dgitProvider.js')
  const localRequire = createRequire(file)
  const context = vm.createContext({ window: { remixFileSystem: fs }, console, TextDecoder })
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 } }).outputText
  const module = { exports: {} }
  const requireFixture = request => {
    if (request === './git-review-provider') {
      const helperFile = localRequire.resolve(request)
      const helper = { exports: {} }
      const js = ts.transpileModule(fs.readFileSync(helperFile, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 } }).outputText
      vm.runInContext(`(function(require, module, exports) { ${js}\n})`, context)(createRequire(helperFile), helper, helper.exports)
      return helper.exports
    }
    if (request === '@remixproject/engine') return { Plugin: class { emit () {} } }
    if (request === '../../lib/github-auth') return {}
    if (request === '../../lib/github-bff') return { GITHUB_BFF: { baseUrl: 'https://fixture.invalid' } }
    if (request === 'isomorphic-git/http/web') return {}
    return localRequire(request)
  }
  vm.runInContext(`(function(require, module, exports) { ${source}\n})`, context)(requireFixture, module, module.exports)
  const provider = new module.exports(() => ({ enabled: false }))
  provider.call = async (plugin, method) => {
    if (plugin === 'filePanel' && method === 'getCurrentWorkspace') return { absolutePath: dir }
    if (plugin === 'fileManager' && method === 'refresh') return true
    throw new Error(`${plugin}.${method}`)
  }
  const config = { fs, dir }
  const commit = () => git.commit({ ...config, message: 'test(git): save fixture', author: { name: 'Test User', email: 'test@example.com' } })
  const write = text => fs.writeFileSync(path.join(dir, 'file.txt'), text)
  const add = () => git.add({ ...config, filepath: 'file.txt' })
  try {
    await git.init({ ...config, defaultBranch: 'main' })
    await run({ provider, config, commit, write, add, dir })
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

test('generated directories are excluded at every depth without excluding lookalikes', () => {
  for (const file of ['contracts/artifacts/Storage.json', 'a/b/node_modules/foo.js', 'build/a', '.deps/a', 'x/cache/a', 'x\\dist\\a']) assert.equal(isGeneratedGitPath(file), true, file)
  for (const file of ['contracts/artifacts.sol', 'src/building/test.sol', 'contracts/cache.sol', 'README']) assert.equal(isGeneratedGitPath(file), false, file)
})

test('QA209 Review blocks every Git mutation without changing index, refs or files, then allows recovery', async () => {
  await fixture(async ({ provider, config, write, add, commit, dir }) => {
    write('committed'); await add(); const head = await commit()
    write('staged'); await add(); write('unsaved worktree')
    let enabled = true
    provider.getReviewContext = () => ({ enabled, workspace: dir, generation: 1 })
    const before = await git.statusMatrix(config)
    const commands = {
      init: {}, commit: { message: 'must not commit', author: { name: 'Test', email: 'test@example.com' } },
      add: { filepath: 'file.txt' }, resetIndex: { filepath: 'file.txt' },
      fetchRemote: {}, pushRemote: {}, addRemote: { remote: 'origin', url: 'https://github.com/test/repo.git' }
    }
    for (const [method, args] of Object.entries(commands)) {
      await assert.rejects(provider[method](args), error => error.code === 'REVIEW_MODE', method)
      assert.equal(provider._gitMutationOwner, null, method + ' does not acquire a lease')
    }
    assert.deepEqual(await git.statusMatrix(config), before)
    assert.equal(await git.resolveRef({ ...config, ref: 'HEAD' }), head)
    assert.deepEqual(await git.listRemotes(config), [])
    assert.equal(fs.readFileSync(path.join(dir, 'file.txt'), 'utf8'), 'unsaved worktree')
    enabled = false
    await provider.resetIndex({ filepath: 'file.txt' })
    assert.equal((await git.statusMatrix(config))[0][3], 1)
  })
})

test('line diff preserves additions, deletions, newline-only changes and reports limits', () => {
  assert.deepEqual(lineDiff('a\nb\n', 'a\nc\n').lines, [' a', '-b', '+c', ' '])
  assert.deepEqual(lineDiff('', 'new').lines, ['+new'])
  assert.deepEqual(lineDiff('old', '').lines, ['-old'])
  assert.deepEqual(lineDiff('same', 'same').lines, [])
  assert.notDeepEqual(lineDiff('same', 'same\n').lines, [])
  assert.equal(lineDiff('a\n'.repeat(1200), 'b\n'.repeat(1200)).limited, true)
})

test('diff separates HEAD, index and worktree, including unborn and deleted files', async () => {
  await fixture(async ({ provider, write, add, commit, dir }) => {
    const read = async staged => JSON.parse(JSON.stringify(await provider.fileDiff({ filepath: 'file.txt', staged })))
    write('first\n'); await add()
    assert.deepEqual(await read(true), { before: '', after: 'first\n', unsupported: false })
    await commit()
    write('staged\n'); await add(); write('working\n')
    assert.deepEqual(await read(true), { before: 'first\n', after: 'staged\n', unsupported: false })
    assert.deepEqual(await read(false), { before: 'staged\n', after: 'working\n', unsupported: false })
    fs.unlinkSync(path.join(dir, 'file.txt'))
    assert.equal((await read(false)).after, '')
    await assert.rejects(provider.fileDiff({ filepath: '../outside', staged: false }), /within the current workspace/)
    await assert.rejects(provider.fileDiff({ filepath: 'file.txt', staged: false, expectedWorkspace: '/other' }), /Workspace changed/)
  })
})

test('diff refuses binary and oversized content instead of misleading empty preview', async () => {
  await fixture(async ({ provider, write }) => {
    for (const text of ['binary\0content', 'x'.repeat(256 * 1024 + 1)]) {
      write(text)
      assert.equal((await provider.fileDiff({ filepath: 'file.txt', staged: false })).unsupported, true)
    }
  })
})

test('commit details show root and later changes, not the live working tree', async () => {
  await fixture(async ({ provider, write, add, commit }) => {
    write('first'); await add(); const root = await commit()
    write('second'); await add(); const next = await commit(); write('not committed')
    const first = await provider.commitDetails({ oid: root })
    const second = await provider.commitDetails({ oid: next })
    assert.equal(first.files[0].code, 'A')
    assert.equal(second.files[0].code, 'M')
    assert.equal(second.files[0].filepath, 'file.txt')
    assert.equal(second.oid, next)
    assert.equal(second.commit.parent[0], root)
  })
})

test('remote edits clear stale tracking refs but preserve files, index and local commits', async () => {
  await fixture(async ({ provider, config, write, add, commit, dir }) => {
    const oldUrl = 'https://github.com/test/old.git'
    const newUrl = 'https://github.com/test/new.git'
    write('source'); await add(); const head = await commit()
    await git.addRemote({ ...config, remote: 'origin', url: oldUrl })
    await git.writeRef({ ...config, ref: 'refs/remotes/origin/main', value: head })
    await git.setConfig({ ...config, path: 'branch.main.remote', value: 'origin' })
    await git.setConfig({ ...config, path: 'branch.main.merge', value: 'refs/heads/main' })
    const approved = { expectedWorkspace: dir, expectedBranch: 'main', expectedRemote: { name: 'origin', url: oldUrl } }
    await assert.rejects(provider.updateRemote({ ...approved, name: 'origin', url: 'not-a-url' }))
    assert.equal((await git.listRemotes(config))[0].url, oldUrl)
    await provider.updateRemote({ ...approved, name: 'origin', url: newUrl })
    assert.equal((await git.listRemotes(config))[0].url, newUrl)
    assert.deepEqual(await git.listBranches({ ...config, remote: 'origin' }), [])
    assert.equal(await git.getConfig({ ...config, path: 'branch.main.remote' }), undefined)
    assert.equal(await git.resolveRef({ ...config, ref: 'HEAD' }), head)
    assert.equal(fs.readFileSync(path.join(dir, 'file.txt'), 'utf8'), 'source')
    await assert.rejects(provider.updateRemote({ ...approved, name: 'origin', remove: true }), /Remote configuration changed/)
    await provider.updateRemote({ ...approved, expectedRemote: { name: 'origin', url: newUrl }, name: 'origin', remove: true })
    assert.deepEqual(await git.listRemotes(config), [])
    assert.equal(await git.resolveRef({ ...config, ref: 'HEAD' }), head)
  })
})

test('shallow commit metadata remains readable without inventing a changed-file list', async () => {
  await fixture(async ({ provider, write, add, commit, dir }) => {
    write('first'); await add(); const parent = await commit()
    write('second'); await add(); const oid = await commit()
    // Exact boundary of a depth-one clone: the parent object was not downloaded.
    fs.unlinkSync(path.join(dir, '.git/objects', parent.slice(0, 2), parent.slice(2)))
    const details = await provider.commitDetails({ oid })
    assert.equal(details.oid, oid)
    assert.equal(details.parentUnavailable, true)
    assert.equal(details.files.length, 0)
  })
})

function gitPanelFixture (provider) {
  const file = path.resolve(__dirname, '../src/app/tabs/git-panel-tab.js')
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 } }).outputText
  const module = { exports: {} }
  const requireFixture = request => {
    if (request === '@remixproject/engine-web') return { ViewPlugin: class {} }
    if (request === 'csjs-inject') return () => ({})
    return {}
  }
  vm.runInNewContext(`(function(require, module, exports) { ${source}\n})`, { console })(requireFixture, module, module.exports)
  const panel = Object.create(module.exports.GitPanelTab.prototype)
  panel.state = { currentBranch: '', historyDepth: 12 }
  panel._refreshGeneration = 0
  panel._git = (method, ...args) => provider[method](...args)
  panel.update = () => {}
  return panel
}

test('first refresh binds the repaired HEAD before accepting a stage click', async () => {
  await fixture(async ({ provider, write, dir }) => {
    write('not yet committed')
    fs.unlinkSync(path.join(dir, '.git/HEAD'))
    const panel = gitPanelFixture(provider)
    await panel._refreshOnce()
    assert.equal(panel.state.currentBranch, 'main')
    assert.equal(panel.state.unstaged[0].filepath, 'file.txt')
    const context = await panel._gitMutationContext()
    assert.equal(panel._requireRenderedGitContext(context, 'staging'), true)
  })
  await fixture(async ({ provider, write, add, commit, dir }) => {
    write('committed'); await add(); await commit()
    fs.unlinkSync(path.join(dir, '.git/HEAD'))
    const matrix = await provider.status({})
    assert.deepEqual(JSON.parse(JSON.stringify(matrix)), [['file.txt', 0, 2, 2]], 'index entries stay staged even when HEAD is unavailable')
    write('changed after staging')
    assert.deepEqual(JSON.parse(JSON.stringify(await provider.status({}))), [['file.txt', 0, 3, 2]])
    const panel = gitPanelFixture(provider)
    await panel._refreshOnce()
    assert.equal(panel.state.currentBranch, '')
    assert.equal(panel.state.initialized, true)
    assert.ok(panel.state.unstaged.length > 0)
    assert.equal(fs.existsSync(path.join(dir, '.git/HEAD')), false, 'ambiguous HEAD is not silently repaired')
  })
})

test('historical file diffs compare immutable commit trees, including root additions and deletions', async () => {
  await fixture(async ({ provider, config, write, add, commit, dir }) => {
    write('first\n'); await add(); const root = await commit()
    write('second\n'); await add(); const changed = await commit()
    await git.remove({ ...config, filepath: 'file.txt' }); const deleted = await commit()
    write('live staged\n'); await add(); write('live unsaved\n')
    const read = async oid => JSON.parse(JSON.stringify(await provider.fileDiff({ oid, filepath: 'file.txt', expectedWorkspace: dir })))
    assert.deepEqual(await read(root), { before: '', after: 'first\n', unsupported: false })
    assert.deepEqual(await read(changed), { before: 'first\n', after: 'second\n', unsupported: false })
    assert.deepEqual(await read(deleted), { before: 'second\n', after: '', unsupported: false })
    assert.equal(fs.readFileSync(path.join(dir, 'file.txt'), 'utf8'), 'live unsaved\n')
    assert.equal(await git.resolveRef({ ...config, ref: 'HEAD' }), deleted)
    await assert.rejects(provider.fileDiff({ oid: 'HEAD', filepath: 'file.txt' }), /Invalid commit ID/)
    await assert.rejects(provider.fileDiff({ oid: root, filepath: '../file.txt' }), /within the current workspace/)
    await assert.rejects(provider.fileDiff({ oid: root, filepath: 'file.txt', expectedWorkspace: '/other' }), /Workspace changed/)
  })
})

test('historical diffs retain binary, size, link and shallow-parent guardrails', async () => {
  await fixture(async ({ provider, config, write, add, commit, dir }) => {
    for (const text of ['binary\0content', 'x'.repeat(256 * 1024 + 1)]) {
      write(text); await add(); const oid = await commit()
      assert.equal((await provider.fileDiff({ oid, filepath: 'file.txt' })).unsupported, true)
    }
    fs.symlinkSync('/not-read-outside-workspace', path.join(dir, 'link'))
    await git.add({ ...config, filepath: 'link' }); const linked = await commit()
    assert.equal((await provider.fileDiff({ oid: linked, filepath: 'link' })).unsupported, true)
    write('last'); await add(); const oid = await commit()
    fs.unlinkSync(path.join(dir, '.git/objects', linked.slice(0, 2), linked.slice(2)))
    assert.equal((await provider.fileDiff({ oid, filepath: 'file.txt' })).parentUnavailable, true)
  })
})
