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

const remoteUrl = 'https://github.com/tronide-test/clone-fixture.git'
const readme = 'Owned local clone fixture. No external Git service is contacted.\n'
const author = { name: 'TronIDE Test', email: 'test@example.com', timestamp: 1, timezoneOffset: 0 }
const pkt = text => Buffer.concat([Buffer.from((Buffer.byteLength(text) + 4).toString(16).padStart(4, '0')), Buffer.from(text)])

function storage () {
  const values = new Map()
  return { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) }
}

// Production panel/provider methods and isomorphic-git consume real local FS
// bytes. Only the plugin host and HTTP transport are synthetic. The transport
// serves a pack built from an owned repository, not a stubbed clone result.
async function fixture (run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-clone-context-'))
  const sourceDir = path.join(root, 'source')
  const remoteDir = path.join(root, 'remote')
  fs.mkdirSync(sourceDir)
  fs.mkdirSync(remoteDir)
  fs.writeFileSync(path.join(sourceDir, 'source-only.txt'), 'Keep the original workspace unchanged.\n')
  const state = { current: { name: 'source', absolutePath: sourceDir }, requests: [], refreshBeforeClone: false, refreshes: 0, beforeClone: null }
  const context = vm.createContext({ window: { remixFileSystem: fs, sessionStorage: storage(), localStorage: storage() }, URL, console, TextDecoder, setTimeout, clearTimeout })
  const modules = new Map()
  try {
    const remoteConfig = { fs, dir: remoteDir }
    await git.init({ ...remoteConfig, defaultBranch: 'main' })
    fs.writeFileSync(path.join(remoteDir, 'README.md'), readme)
    await git.add({ ...remoteConfig, filepath: 'README.md' })
    const head = await git.commit({ ...remoteConfig, message: 'test(git): create clone fixture', author })
    const { commit } = await git.readCommit({ ...remoteConfig, oid: head })
    const { tree } = await git.readTree({ ...remoteConfig, oid: commit.tree })
    const { packfile } = await git.packObjects({ ...remoteConfig, oids: [head, commit.tree, ...tree.map(entry => entry.oid)] })
    const http = {
      async request (options) {
        state.requests.push({ method: options.method, url: options.url })
        if (options.method === 'GET') {
          assert.match(options.url, /info\/refs\?service=git-upload-pack$/)
          return {
            statusCode: 200,
            statusMessage: 'OK',
            headers: { 'content-type': 'application/x-git-upload-pack-advertisement' },
            body: [Buffer.concat([pkt('# service=git-upload-pack\n'), Buffer.from('0000'), pkt(`${head} HEAD\0shallow side-band-64k symref=HEAD:refs/heads/main\n`), pkt(`${head} refs/heads/main\n`), Buffer.from('0000')])]
          }
        }
        assert.equal(options.method, 'POST')
        assert.match(options.url, /git-upload-pack$/)
        const chunks = []
        for await (const chunk of options.body) chunks.push(Buffer.from(chunk))
        assert.match(Buffer.concat(chunks).toString(), new RegExp(`want ${head}`))
        return {
          statusCode: 200,
          statusMessage: 'OK',
          headers: { 'content-type': 'application/x-git-upload-pack-result' },
          body: [Buffer.concat([pkt(`shallow ${head}\n`), Buffer.from('0000'), pkt('NAK\n'), pkt(Buffer.concat([Buffer.from([1]), Buffer.from(packfile)])), Buffer.from('0000')])]
        }
      }
    }
    const load = filename => {
      if (modules.has(filename)) return modules.get(filename).exports
      const module = { exports: {} }
      modules.set(filename, module)
      const localRequire = createRequire(filename)
      const requireFixture = request => {
        if (request === './git-clone-workflow' && state.failCloneChunkOnce) { state.failCloneChunkOnce = false; throw new Error('synthetic clone chunk unavailable') }
        if (request === '@remixproject/engine') return { Plugin: class { emit () {} } }
        if (request === '@remixproject/engine-web') return { ViewPlugin: class {} }
        if (request === 'csjs-inject') return () => ({})
        if (request.endsWith('/i18n/dom') || request.endsWith('/helper-tooltip')) return {}
        if (request === '../../lib/github-auth') return { getSession: () => null, isConnected: () => false }
        if (request === '../../lib/github-bff') return { GITHUB_BFF: { baseUrl: 'https://fixture.invalid' } }
        if (request === 'isomorphic-git/http/web') return http
        if (request === './git-review-provider' || request === './git-clone-workflow' || request === '../../lib/last-workspace') return load(localRequire.resolve(request))
        return localRequire(request)
      }
      const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 }, fileName: filename }).outputText
      vm.runInContext(`(function(require, module, exports) { ${js}\n})`, context, { filename })(requireFixture, module, module.exports)
      return module.exports
    }
    const Provider = load(path.resolve(__dirname, '../src/app/files/dgitProvider.js'))
    const provider = new Provider(() => ({ enabled: false }))
    provider.call = async (plugin, method) => {
      if (plugin === 'filePanel' && method === 'getCurrentWorkspace') return state.current
      if (plugin === 'fileManager' && method === 'refresh') return
      throw new Error(`Unexpected fixture provider call: ${plugin}.${method}`)
    }
    const Panel = load(path.resolve(__dirname, '../src/app/tabs/git-panel-tab.js')).GitPanelTab
    const panel = Object.create(Panel.prototype)
    panel.state = { currentBranch: '', historyDepth: 12 }
    panel._refreshGeneration = 0
    panel.update = () => {}
    panel.call = async (plugin, method, name, defaults) => {
      assert.equal(plugin, 'filePanel')
      if (method === 'getCurrentWorkspace') return state.current
      if (method === 'getWorkspaces') return fs.readdirSync(root).map(name => ({ name }))
      if (method === 'createWorkspace') {
        assert.equal(defaults, false, 'the actual clone path requests an empty workspace')
        const absolutePath = path.join(root, name)
        fs.mkdirSync(absolutePath)
        state.current = { name, absolutePath }
        return
      }
      if (method === 'setWorkspace') {
        state.current = { name, absolutePath: path.join(root, name) }
        return
      }
      throw new Error(`Unexpected fixture panel call: ${method}`)
    }
    panel._git = async (method, ...args) => {
      if (method === 'listRemotes' && state.refreshBeforeClone) {
        state.refreshBeforeClone = false
        state.refreshes++
        // Deterministically dispatch the workspace-change refresh after the
        // clone context read its branch, before clone validates that snapshot.
        // No sleep, altered branch result or stubbed status implementation.
        await panel._refreshOnce()
      }
      if (method === 'clone' && state.beforeClone) await state.beforeClone()
      return provider[method](...args)
    }
    await run({ root, sourceDir, state, provider, panel, head, window: context.window })
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

for (const concurrentRefresh of [false, true]) {
  test(`clone consumes the remote pack with workspace refresh ${concurrentRefresh ? 'between branch snapshot and mutation' : 'absent'}`, async () => {
    await fixture(async ({ state, panel, provider, sourceDir, head, window }) => {
      state.refreshBeforeClone = concurrentRefresh
      const name = await panel._cloneUrl(remoteUrl)
      const dir = state.current.absolutePath
      assert.equal(name, 'clone-fixture')
      assert.equal(state.refreshes, concurrentRefresh ? 1 : 0)
      assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), readme)
      assert.equal(fs.existsSync(path.join(dir, 'source-only.txt')), false)
      assert.equal(fs.readFileSync(path.join(sourceDir, 'source-only.txt'), 'utf8'), 'Keep the original workspace unchanged.\n')
      assert.equal(await git.resolveRef({ fs, dir, ref: 'HEAD' }), head)
      assert.equal(await git.currentBranch({ fs, dir }), 'main')
      assert.deepEqual(await git.listBranches({ fs, dir, remote: 'origin' }), ['HEAD', 'main'])
      assert.deepEqual(JSON.parse(JSON.stringify(await provider.status({}))), [['README.md', 1, 1, 1]])
      assert.equal(panel.state.unstaged.length, 0)
      assert.equal(panel.state.staged.length, 0)
      assert.deepEqual(state.requests.map(request => request.method), ['GET', 'POST'])
      assert.equal(window.sessionStorage.getItem('tronide.lastWorkspace'), name)
      assert.equal(provider._gitMutationOwner, null)
    })
  })
}

for (const drift of ['branch', 'workspace']) {
  test(`clone still refuses a real ${drift} change after the context snapshot`, async () => {
    await fixture(async ({ state, panel, provider, sourceDir, root }) => {
      state.beforeClone = async () => {
        if (drift === 'workspace') state.current = { name: 'source', absolutePath: sourceDir }
        else {
          await git.init({ fs, dir: state.current.absolutePath, defaultBranch: 'user-choice' })
          assert.equal(await git.currentBranch({ fs, dir: state.current.absolutePath }), 'user-choice')
        }
      }
      await assert.rejects(panel._cloneUrl(remoteUrl), new RegExp(`${drift === 'branch' ? 'Branch' : 'Workspace'} changed before the Git operation started`))
      assert.equal(state.requests.length, 0, 'context drift must be rejected before remote access')
      assert.equal(fs.existsSync(path.join(root, 'clone-fixture', 'README.md')), false)
      assert.equal(fs.readFileSync(path.join(sourceDir, 'source-only.txt'), 'utf8'), 'Keep the original workspace unchanged.\n')
      if (drift === 'branch') assert.equal(await git.currentBranch({ fs, dir: path.join(root, 'clone-fixture') }), 'user-choice')
      assert.equal(provider._gitMutationOwner, null)
    })
  })
}

test('refresh leaves an uninitialized workspace untouched; explicit initialization still works', async () => {
  await fixture(async ({ provider, panel, sourceDir }) => {
    await panel._refreshOnce()
    assert.equal(panel.state.initialized, false)
    assert.equal(fs.existsSync(path.join(sourceDir, '.git')), false)
    await provider.init({ expectedWorkspace: sourceDir, expectedBranch: '' })
    assert.equal(await git.currentBranch({ fs, dir: sourceDir }), 'main')
    await panel._refreshOnce()
    assert.equal(panel.state.initialized, true)
    assert.equal(panel.state.unstaged[0].filepath, 'source-only.txt')
  })
})

test('status still repairs existing unborn metadata, but does not invent HEAD for existing branches', async () => {
  await fixture(async ({ provider, sourceDir, panel }) => {
    const config = { fs, dir: sourceDir }
    await provider.init({})
    fs.unlinkSync(path.join(sourceDir, '.git/HEAD'))
    await panel._refreshOnce()
    assert.equal(await git.currentBranch(config), 'main')
    assert.equal(panel.state.currentBranch, 'main')
    assert.equal(panel.state.unstaged[0].filepath, 'source-only.txt')
    await git.add({ ...config, filepath: 'source-only.txt' })
    await git.commit({ ...config, message: 'test(git): preserve ambiguous HEAD', author })
    fs.unlinkSync(path.join(sourceDir, '.git/HEAD'))
    const matrix = await provider.status({})
    assert.deepEqual(JSON.parse(JSON.stringify(matrix)), [['source-only.txt', 0, 2, 2]])
    assert.equal(fs.existsSync(path.join(sourceDir, '.git/HEAD')), false)
  })
})


test('AI clone correlation is forwarded only for the engine AI caller and chunk failures allow retry', async () => {
  await fixture(async ({ panel, state }) => {
    panel.currentRequest = { from: 'aiPanel' }
    state.failCloneChunkOnce = true
    assert.equal((await panel.aiClone({ url: remoteUrl, transitionId: 'clone-1' })).ok, false)
    assert.equal(panel.state.busy, false)
    assert.equal(state.current.name, 'source')
    assert.equal(state.requests.length, 0)
    const call = panel.call; const forwarded = []
    panel.call = async (...args) => {
      if (args[1] === 'createWorkspace') forwarded.push(args[5])
      return call(...args)
    }
    assert.equal((await panel.aiClone({ url: remoteUrl, transitionId: 'clone-2' })).ok, true)
    panel.currentRequest = { from: 'externalPlugin' }
    assert.equal((await panel.aiClone({ url: remoteUrl, transitionId: 'forged' })).ok, true)
    assert.deepEqual(forwarded, ['clone-2', null])
  })
})

test('QA251 #34 failed AI clone rollback forwards the same transition identity', async () => {
  await fixture(async ({ panel, state, sourceDir }) => {
    panel.currentRequest = { from: 'aiPanel' }
    state.beforeClone = async () => { throw new Error('synthetic clone transport refusal') }
    const original = panel.call; const transitions = []
    panel.call = async (...args) => {
      if (args[1] === 'createWorkspace') transitions.push(['create', args[5]])
      if (args[1] === 'setWorkspace') transitions.push(['rollback', args[6]])
      return original(...args)
    }
    const result = await panel.aiClone({ url: remoteUrl, transitionId: 'clone-rollback-251' })
    assert.equal(result.ok, false)
    assert.deepEqual(transitions, [['create', 'clone-rollback-251'], ['rollback', 'clone-rollback-251']])
    assert.equal(state.current.absolutePath, sourceDir)
    assert.equal(fs.readFileSync(path.join(sourceDir, 'source-only.txt'), 'utf8'), 'Keep the original workspace unchanged.\n')
  })
})
