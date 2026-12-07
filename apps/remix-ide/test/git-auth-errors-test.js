/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const ts = require('typescript')
const git = require('isomorphic-git')

const sourceRoot = path.resolve(__dirname, '../src')
const remote = 'https://github.com/tronide-test/auth-fixture.git'
const sessionMessage = 'GitHub session has expired or was revoked. Connect GitHub again from the Home tab, then try again.'

function storage () {
  const values = new Map()
  return { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) }
}

// Load the real provider, BFF client and session store together. Only plugin
// hosting and the two HTTP transports are fixtures; isomorphic-git's actual
// authentication/retry code and the BFF's session invalidation are exercised.
async function fixture (run, { empty = false, failAccessLoadOnce = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-git-auth-'))
  const state = { gitStatus: 401, accessStatus: 401, accessBody: { error: 'invalid_session' }, gitRequests: [], accessRequests: [], gitAccessLoads: 0 }
  const window = { remixFileSystem: fs, sessionStorage: storage(), localStorage: storage() }
  const context = vm.createContext({ window, URL, URLSearchParams, Headers, console: { ...console, debug () {} }, process: { env: { TRONIDE_GITHUB_BFF_ORIGIN: 'https://bff.fixture.test/tronide-github-bff' } } })
  const modules = new Map()
  const http = {
    async request (options) {
      state.gitRequests.push(options)
      if (state.gitError) throw state.gitError
      if (state.gitResponse) return state.gitResponse(options)
      return { statusCode: state.gitStatus, statusMessage: 'Fixture Git response', headers: { 'content-type': 'application/json' }, body: [Buffer.from('{}')] }
    }
  }
  function load (filename) {
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }
    modules.set(filename, module)
    const localRequire = createRequire(filename)
    const requireFixture = request => {
      if (request === '@remixproject/engine') return { Plugin: class { emit () {} } }
      if (request === 'isomorphic-git/http/web') return http
      if (/github-git-access$/.test(request)) {
        state.gitAccessLoads++
        if (failAccessLoadOnce && state.gitAccessLoads === 1) throw new Error('Synthetic Git access chunk failed to load')
      }
      if (/github-(auth|bff)(\.js)?$/.test(request)) return load(localRequire.resolve(request))
      return localRequire(request)
    }
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 }, fileName: filename
    }).outputText
    vm.runInContext(`(function(require, module, exports) { ${source}\n})`, context, { filename })(requireFixture, module, module.exports)
    return module.exports
  }
  try {
    const auth = load(path.join(sourceRoot, 'lib/github-auth.js'))
    auth.setSession('synthetic-session-a', 'fixture-user')
    window.fetch = async (url, init) => {
      state.accessRequests.push({ url, init })
      if (state.restResponse) return state.restResponse(url, init)
      if (state.beforeAccessResponse) state.beforeAccessResponse(auth)
      return new Response(JSON.stringify(state.accessBody), { status: state.accessStatus, headers: { 'content-type': 'application/json' } })
    }
    const Provider = load(path.join(sourceRoot, 'app/files/dgitProvider.js'))
    const provider = new Provider(() => ({ enabled: false }))
    provider.call = async (plugin, method) => {
      if (plugin === 'filePanel' && method === 'getCurrentWorkspace') return { absolutePath: dir }
      if (plugin === 'fileManager' && method === 'refresh') return
      if (plugin === 'fileManager' && method === 'saveCurrentFileChecked') return true
      throw new Error(`Unexpected fixture plugin call: ${plugin}.${method}`)
    }
    let head
    if (!empty) {
      await git.init({ fs, dir, defaultBranch: 'main' })
      fs.writeFileSync(path.join(dir, 'fixture.md'), 'Harmless local auth regression fixture.\n')
      await git.add({ fs, dir, filepath: 'fixture.md' })
      head = await git.commit({ fs, dir, message: 'test(github): create auth regression fixture', author: { name: 'TronIDE Test User', email: 'test@example.com' } })
      await git.addRemote({ fs, dir, remote: 'origin', url: remote })
    }
    await run({ provider, auth, bff: load(path.join(sourceRoot, 'lib/github-bff.js')), state, dir, head })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

for (const operation of ['pushRemote', 'fetchRemote', 'pullRemote', 'clone']) {
  test(`${operation}: rejected BFF session is not reported as user cancellation`, async () => {
    await fixture(async ({ provider, auth, state, dir, head }) => {
      await assert.rejects(provider[operation]({ url: remote }), error => {
        assert.equal(error.message, sessionMessage)
        assert.notEqual(error.code, 'UserCanceledError')
        return true
      })
      assert.equal(state.gitRequests.length, 2, 'one initial request and at most one authentication retry')
      assert.equal(state.accessRequests.length, 1, 'one session-aware repository diagnosis')
      assert.equal(auth.isConnected(), false, 'confirmed invalid handle is cleared')
      assert.equal(provider._gitMutationOwner, null, 'failure releases the Git mutation lease')
      if (head) assert.equal(await git.resolveRef({ fs, dir, ref: 'HEAD' }), head, 'local commit is not changed')
    }, { empty: operation === 'clone' })
  })
}

for (const status of [401, 403, 404]) {
  test(`repository HTTP ${status} keeps a valid session and shows repository access guidance`, async () => {
    await fixture(async ({ provider, auth, state }) => {
      state.gitStatus = status
      state.accessStatus = 200
      state.accessBody = { required: true, installed: true, accessible: false }
      await assert.rejects(provider.pushRemote({}), /could not write.*write permission, App repository selection and branch rules/i)
      assert.equal(auth.getSession(), 'synthetic-session-a')
      assert.equal(state.gitRequests.length, status === 401 ? 2 : 1)
      assert.equal(state.accessRequests.length, 1)
    })
  })
}

test('write denial does not tell users to authorize a third-party repository', async () => {
  await fixture(async ({ provider, auth, state }) => {
    state.gitStatus = 403
    state.accessStatus = 200
    state.accessBody = { required: true, installed: false, accessible: false }
    await assert.rejects(provider.pushRemote({}), /could not write.*write permission/i)
    assert.equal(auth.isConnected(), true)
  })
})

test('confirmed upstream authorization revocation also gives the reconnect action', async () => {
  await fixture(async ({ provider, auth, state }) => {
    state.accessBody = { error: 'authorization_revoked' }
    await assert.rejects(provider.pushRemote({}), { message: sessionMessage })
    assert.equal(auth.isConnected(), false)
  })
})

test('verified accessible repositories are not mislabeled as unselected', async () => {
  await fixture(async ({ provider, auth, state }) => {
    state.gitStatus = 403
    state.accessStatus = 200
    state.accessBody = { required: true, installed: true, accessible: true }
    await assert.rejects(provider.pushRemote({}), /could not write.*write permission.*branch rules/i)
    assert.equal(auth.isConnected(), true)
  })
})

test('an unavailable repository diagnosis preserves the HTTP error and session', async () => {
  await fixture(async ({ provider, auth, state }) => {
    state.accessStatus = 503
    state.accessBody = { error: 'unavailable' }
    await assert.rejects(provider.pushRemote({}), error => error.code === 'HttpError' && error.data.statusCode === 401)
    assert.equal(auth.getSession(), 'synthetic-session-a')
    assert.equal(state.gitRequests.length, 2)
    assert.equal(state.accessRequests.length, 1)
  })
})

test('a late 401 never clears or declares expiry of a newer reconnected session', async () => {
  await fixture(async ({ provider, auth, state }) => {
    state.beforeAccessResponse = auth => auth.setSession('synthetic-session-b', 'fixture-user')
    await assert.rejects(provider.pushRemote({}), error => error.code === 'HttpError' && !error.message.includes('session has expired'))
    assert.equal(auth.getSession(), 'synthetic-session-b')
    assert.equal(state.accessRequests.length, 1)
  })
})

test('genuine cancellation and transport failures are not relabeled as session expiry', async () => {
  for (const error of [new git.Errors.UserCanceledError(), new Error('Failed to fetch')]) {
    await fixture(async ({ provider, auth, state }) => {
      state.gitError = error
      await assert.rejects(provider.pushRemote({}), thrown => thrown === error)
      assert.equal(state.accessRequests.length, 0)
      assert.equal(auth.getSession(), 'synthetic-session-a')
      assert.equal(provider._gitMutationOwner, null)
    })
  }
})

test('successful no-op Push keeps its result and does not add a repository/session lookup', async () => {
  await fixture(async ({ provider, auth, state, head }) => {
    const pkt = value => (Buffer.byteLength(value) + 4).toString(16).padStart(4, '0') + value
    state.gitResponse = options => ({
      statusCode: 200,
      statusMessage: 'OK',
      headers: { 'content-type': options.method === 'GET' ? 'application/x-git-receive-pack-advertisement' : 'application/x-git-receive-pack-result' },
      body: [Buffer.from(options.method === 'GET'
        ? pkt('# service=git-receive-pack\n') + '0000' + pkt(`${head} refs/heads/main\0report-status side-band-64k\n`) + '0000'
        : pkt('\x01' + pkt('unpack ok\n') + pkt('ok refs/heads/main\n') + '0000') + '0000')]
    })
    const result = await provider.pushRemote({})
    assert.equal(result.ok, true)
    assert.equal(state.gitRequests.length, 2)
    assert.equal(state.accessRequests.length, 0)
    assert.equal(auth.getSession(), 'synthetic-session-a')
    assert.ok(state.gitRequests.every(request => request.headers['X-TronIDE-Session'] === 'synthetic-session-a'))
    assert.ok(state.gitRequests.every(request => !Object.keys(request.headers).some(key => key.toLowerCase() === 'authorization')))
    assert.equal(provider._gitMutationOwner, null)
  })
})

for (const target of ['missing.sol?ref=main', 'LICENSE?ref=missing-branch']) {
  test(`readable repository: ${target} never suggests installing the App`, async () => {
    await fixture(async ({ bff, auth, state }) => {
      state.restResponse = async url => new Response(JSON.stringify(url.endsWith('/contents') ? [] : { message: 'Not Found' }), { status: url.endsWith('/contents') ? 200 : 404 })
      await assert.rejects(bff.githubRepositoryRequest('/repos/public/repo/contents/' + target), error => {
        assert.equal(error.code, 'file_not_found')
        assert.match(error.message, /file or branch not found/)
        assert.equal(error.installUrl, undefined)
        return true
      })
      assert.equal(state.accessRequests.length, 2)
      assert.ok(state.accessRequests.every(item => !item.url.includes('repository-access')))
      assert.equal(auth.isConnected(), true)
    })
  })
}

for (const owner of [false, true]) test(`inaccessible repository: ${owner ? 'owner receives installation management' : 'collaborator receives owner guidance without management'}`, async () => {
  await fixture(async ({ bff, auth, state }) => {
    if (owner) auth.setSession('synthetic-session-a', 'PRIVATE')
    state.restResponse = async url => new Response(JSON.stringify(url.includes('repository-access')
      ? { required: true, installed: false, accessible: false, installUrl: 'https://github.com/apps/tronide/installations/new' }
      : { message: 'Not Found' }), { status: url.includes('repository-access') ? 200 : 404 })
    await assert.rejects(bff.githubRepositoryRequest('/repos/private/repo/contents/file.sol'), error => {
      assert.equal(error.code, 'installation_required')
      assert.equal(error.canManageRepositoryAccess, owner)
      assert.equal(error.installUrl, owner ? 'https://github.com/apps/tronide/installations/new' : '')
      assert.match(error.message, /ask the repository owner for access/)
      return true
    })
    assert.equal(state.accessRequests.length, 3)
    assert.equal(auth.getSession(), 'synthetic-session-a', 'repository denial never clears a valid session')
  })
})

test('successful imports and writes do not acquire a contents-read probe', async () => {
  await fixture(async ({ bff, state }) => {
    state.restResponse = async url => new Response(JSON.stringify(url.includes('repository-access') ? { required: true, accessible: true } : {}), { status: 200 })
    assert.equal((await bff.githubRepositoryRequest('/repos/public/repo/contents/LICENSE')).status, 200)
    assert.equal(state.accessRequests.length, 1)
    state.restResponse = async url => new Response(JSON.stringify(url.includes('repository-access') ? { required: true, accessible: true } : {}), { status: url.includes('repository-access') ? 200 : 404 })
    await assert.rejects(bff.githubRepositoryRequest('/repos/public/repo/contents/LICENSE', { method: 'PUT' }), error => error.code === 'repository_write_denied' && error.status === 404)
    assert.equal(state.accessRequests.length, 2, 'write denial is not retried or probed as a read')
    assert.ok(!state.accessRequests.some(item => item.url.endsWith('/contents')))
  })
})

test('session expiry during the contents probe is preserved, not mislabeled as missing-file access', async () => {
  await fixture(async ({ bff, auth, state }) => {
    state.restResponse = async url => new Response('{}', { status: url.endsWith('/contents') ? 401 : 404 })
    assert.equal((await bff.githubRepositoryRequest('/repos/public/repo/contents/file.sol')).status, 401)
    assert.equal(auth.isConnected(), false)
    assert.equal(state.accessRequests.length, 2)
  })
})


test('QA199 Git read refusal for another owner keeps the account and gives neutral access guidance', async () => {
  await fixture(async ({ provider, auth, state }) => {
    state.gitStatus = 404; state.accessStatus = 200
    state.accessBody = { required: true, installed: false, accessible: false }
    await assert.rejects(provider.fetchRemote({}), error => /account permission.*repository owner/.test(error.message) && !/Grant TronIDE/.test(error.message))
    assert.equal(auth.getSession(), 'synthetic-session-a')
  })
})

test('QA251 M16: Git read access diagnosis preserves control overload and the connected session', async () => {
  for (const operation of ['fetchRemote', 'pullRemote', 'clone']) await fixture(async ({ provider, auth, state }) => {
    state.gitStatus = 403; state.accessStatus = 503
    state.accessBody = { error: 'github_control_overloaded' }
    state.restResponse = async () => new Response(JSON.stringify(state.accessBody), { status: 503, headers: { 'retry-after': '8' } })
    await assert.rejects(provider[operation]({ url: remote }), error => error.code === 'github_control_overloaded' && error.status === 503)
    assert.equal(auth.getSession(), 'synthetic-session-a')
    assert.equal(state.accessRequests.length, 1, 'read operation does not automatically retry the overload')
  }, { empty: operation === 'clone' })
})

for (const operation of ['clone', 'fetchRemote', 'pullRemote', 'pushRemote']) {
  test('QA251 real Git provider preserves transport overload for ' + operation, async () => {
    await fixture(async ({ provider, auth, state }) => {
      state.gitResponse = () => ({ statusCode: 503, statusMessage: 'Busy', headers: { 'content-type': 'application/json', 'retry-after': '7' }, body: [Buffer.from('{"error":"github_git_overloaded"}')] })
      await assert.rejects(provider[operation]({ url: remote }), error => {
        assert.equal(error.code, 'github_git_overloaded')
        assert.equal(error.status, 503)
        assert.match(error.message, /7 seconds/)
        return true
      })
      assert.equal(state.gitRequests.length, 1, 'writes and reads are not replayed on overload')
      assert.equal(state.accessRequests.length, 0, 'transport overload does not require permission diagnosis')
      assert.equal(auth.getSession(), 'synthetic-session-a')
      assert.equal(provider._gitMutationOwner, null)
    }, { empty: operation === 'clone' })
  })
}

test('QA207 cold Git chunk failure preserves its error, unlocks, and permits an explicit retry', async () => {
  await fixture(async ({ provider, state }) => {
    await assert.rejects(provider.fetchRemote({}), /Synthetic Git access chunk failed to load/)
    assert.equal(provider._gitMutationOwner, null)
    assert.equal(state.gitRequests.length, 0)
    state.gitError = new Error('Synthetic transport reached after explicit retry')
    await assert.rejects(provider.fetchRemote({}), /Synthetic transport reached after explicit retry/)
    assert.equal(state.gitAccessLoads, 2)
    assert.equal(state.gitRequests.length, 1)
    assert.equal(provider._gitMutationOwner, null)
  }, { failAccessLoadOnce: true })
})

for (const operation of ['clone', 'fetchRemote', 'pullRemote']) test(`QA207 ${operation}: an expired session reads a public Git repository in one operation`, { timeout: 8000 }, async () => {
  await fixture(async ({ provider, auth, state, dir, head }) => {
    if (operation === 'pullRemote') {
      const call = provider.call
      provider.call = async (plugin, method, ...args) => {
        if (plugin === 'fileManager' && method === 'beginWorkspaceRewrite') return 'qa207-rewrite'
        if (plugin === 'fileManager' && ['endWorkspaceRewrite', 'reconcileOpenFilesAfterRewrite'].includes(method)) return true
        return call(plugin, method, ...args)
      }
    }
    const targetDir = operation === 'clone' ? path.join(dir, 'public-clone') : dir
    if (operation === 'clone') {
      fs.mkdirSync(targetDir)
      const call = provider.call
      provider.call = async (plugin, method, ...args) => plugin === 'filePanel' && method === 'getCurrentWorkspace'
        ? { absolutePath: targetDir }
        : call(plugin, method, ...args)
    }
    const { spawnSync } = require('node:child_process')
    const pkt = value => (Buffer.byteLength(value) + 4).toString(16).padStart(4, '0') + value
    state.gitResponse = async options => {
      if (state.gitRequests.length === 1) return { statusCode: 401, headers: { 'content-type': 'application/json' }, body: [Buffer.from('{"error":"invalid_session"}')] }
      assert.equal(options.headers['X-TronIDE-Session'], undefined, 'public retry and upload-pack read are anonymous')
      const discovery = options.method === 'GET'
      const chunks = []
      if (!discovery) for await (const chunk of options.body) chunks.push(Buffer.from(chunk))
      // Actual Git produces protocol packets/packs; do not invent a permissive
      // smart-HTTP response that can disagree with isomorphic-git consumers.
      const server = spawnSync('git', ['upload-pack', '--stateless-rpc', ...(discovery ? ['--advertise-refs'] : []), dir], { input: Buffer.concat(chunks), timeout: 3000 })
      assert.equal(server.status, 0, String(server.stderr))
      return {
        statusCode: 200, statusMessage: 'OK',
        headers: { 'content-type': discovery ? 'application/x-git-upload-pack-advertisement' : 'application/x-git-upload-pack-result' },
        body: [discovery ? Buffer.concat([Buffer.from(pkt('# service=git-upload-pack\n') + '0000'), server.stdout]) : server.stdout]
      }
    }
    await provider[operation]({ url: remote, ...(operation === 'pullRemote' ? { author: { name: 'TronIDE Test User', email: 'test@example.com' } } : {}) })
    assert.equal(auth.getSession(), '')
    assert.equal(state.accessRequests.length, 1, 'only the rejected session is validated')
    assert.equal(new URL(state.accessRequests[0].url).pathname.endsWith('/session'), true)
    assert.equal(await git.resolveRef({ fs, dir: targetDir, ref: operation === 'clone' ? 'HEAD' : 'refs/remotes/origin/main' }), head)
    if (operation === 'clone') assert.equal(fs.readFileSync(path.join(targetDir, 'fixture.md'), 'utf8'), 'Harmless local auth regression fixture.\n')
    assert.equal(provider._gitMutationOwner, null)
  })
})
