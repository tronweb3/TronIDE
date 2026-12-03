/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const source = fs.readFileSync(require.resolve('../src/app/ui/landing-page/landing-page.js'), 'utf8')
const fileTools = require('../src/lib/github-file-url')
const changedMessage = 'GitHub connection changed. This commit was not sent. Confirm the account and try again.'
const destination = 'https://github.com/fixture/repo/blob/main/A.sol'

function fixture (hook = () => {}) {
  const state = { session: 'synthetic-session-A', requests: [], notifications: [], errors: [], stages: [] }
  let submit; let cancel; let prompted
  const stage = async (name, detail) => { state.stages.push(name); return hook(name, state, detail) }
  const bindings = {
    githubAuth: { getSession: () => state.session },
    githubSessionState: { get connected () { return Boolean(state.session) } },
    uiError: message => new Error(message),
    tooltip: error => state.errors.push(String(error?.message || error)),
    fileManager: {
      getOpenedFiles: async () => { await stage('opened-files'); return { 'A.sol': {} } },
      currentFile: () => 'A.sol',
      captureWorkspaceMutationContext: async () => ({ workspace: 'A', generation: 1 }),
      readFile: async () => { await stage('source-read'); return 'contract A {}' }
    },
    modalDialogCustom: { prompt: (_title, _label, _value, accepted, cancelled) => { submit = accepted; cancel = cancelled; prompted() } },
    loadGithubFileTools: async () => { await stage('load-tools'); return fileTools },
    githubRequest: async (path, options = {}) => {
      if (!state.session) throw new Error('Connect GitHub first.')
      // Model the actual existing BFF contract: an omitted session follows the
      // current connection, whereas an explicit session stays pinned.
      const request = { path, options, session: options.session === undefined ? state.session : options.session }
      state.requests.push(request)
      await stage(options.method === 'PUT' ? 'put' : path.includes('/contents?') ? 'resolve' : 'lookup', request)
      if (options.method === 'PUT') return { commit: { sha: 'confirmed' } }
      if (/[?&]ref=refs%2Fheads%2Ffeature$/.test(path)) throw Object.assign(new Error('Missing single-segment ref'), { status: 404 })
      return path.includes('/contents?') ? [] : { sha: 'before' }
    },
    encodeBase64Utf8: text => Buffer.from(text).toString('base64'),
    addNotification: (...args) => state.notifications.push(args),
    showGithubRequestError: error => state.errors.push(error.message)
  }
  const start = source.indexOf('    const commitCurrentFileToGithub =')
  const end = source.indexOf('    const readWorkspaceDirectory =', start)
  assert.ok(start > 0 && end > start)
  // eslint-disable-next-line no-new-func -- Execute the actual trusted Home callback with isolated dependencies.
  const commit = new Function(...Object.keys(bindings), source.slice(start, end) + '; return commitCurrentFileToGithub')(...Object.values(bindings))
  return {
    state,
    async run (url = destination, cancelled = false) {
      submit = null
      const opened = new Promise(resolve => { prompted = resolve })
      const operation = commit()
      await Promise.race([opened, operation])
      if (submit) {
        if (cancelled) cancel()
        else await submit(url)
      }
      await operation
    }
  }
}

test('Normal commit binds resolution, lookup and PUT to the session at the click', async () => {
  const f = fixture()
  await f.run('https://github.com/fixture/repo/blob/feature/topic/A.sol')
  assert.deepEqual(f.state.errors, [])
  assert.equal(f.state.requests.length, 5)
  assert.deepEqual(f.state.requests.slice(0, 4).map(request => new URL('https://fixture.invalid' + request.path).searchParams.get('ref')), ['refs/heads/feature', 'refs/heads/feature', 'refs/heads/feature/topic', 'refs/heads/feature/topic'])
  assert.ok(f.state.requests.every(request => request.options.session === 'synthetic-session-A'))
  const write = f.state.requests[4]
  assert.equal(write.options.method, 'PUT')
  assert.deepEqual(JSON.parse(write.options.body), { message: 'Update A.sol from TronIDE', content: Buffer.from('contract A {}').toString('base64'), branch: 'feature/topic', sha: 'before' })
  assert.equal(f.state.notifications[0][0], 'GitHub commit created')
})

test('An ordinary new-file 404 still permits one explicit-session PUT without a SHA', async () => {
  const f = fixture(stage => {
    if (stage === 'lookup') {
      const error = new Error('Synthetic missing file')
      error.status = 404
      throw error
    }
  })
  await f.run()
  assert.deepEqual(f.state.errors, [])
  const writes = f.state.requests.filter(request => request.options.method === 'PUT')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].options.session, 'synthetic-session-A')
  assert.equal(JSON.parse(writes[0].options.body).sha, null)
})

for (const boundary of ['opened-files', 'load-tools', 'source-read', 'lookup']) {
  test('An identity change at ' + boundary + ' cannot send the old commit', async () => {
    let changed = false
    const f = fixture((stage, state) => { if (stage === boundary && !changed) { changed = true; state.session = 'synthetic-session-B' } })
    await f.run()
    assert.equal(changed, true, 'the actual callback reached the selected boundary')
    assert.equal(f.state.requests.filter(request => request.options.method === 'PUT').length, 0)
    assert.deepEqual(f.state.errors, [changedMessage])
    assert.equal(f.state.notifications.length, 0)
    assert.ok(f.state.requests.every(request => request.options.session === 'synthetic-session-A'))
  })
}

test('Disconnect while the existing-file read is pending prevents a later PUT', async () => {
  const f = fixture((stage, state) => { if (stage === 'lookup') state.session = null })
  await f.run()
  assert.equal(f.state.requests.filter(request => request.options.method === 'PUT').length, 0)
  assert.deepEqual(f.state.errors, [changedMessage])
})

for (const ref of ['feature', 'feature/topic/folder']) {
  test('Slash-ref fallback cannot continue under a new session after probing ' + ref, async () => {
    const f = fixture((stage, state, request) => {
      if (stage === 'resolve' && new URL('https://fixture.invalid' + request.path).searchParams.get('ref') === 'refs/heads/' + ref) {
        state.session = 'synthetic-session-B'
        const error = new Error('Synthetic missing ref')
        error.status = 404
        throw error
      }
    })
    await f.run('https://github.com/fixture/repo/blob/feature/topic/folder/A.sol')
    assert.equal(f.state.requests.length, ref === 'feature' ? 2 : 3)
    assert.equal(new URL('https://fixture.invalid' + f.state.requests.at(-1).path).searchParams.get('ref'), 'refs/heads/' + ref)
    assert.ok(f.state.requests.every(request => request.options.session === 'synthetic-session-A' && request.options.method !== 'PUT'))
    assert.deepEqual(f.state.errors, [changedMessage])
  })
}

test('A fresh, explicit commit after the blocked operation uses the new connection', async () => {
  let changed = false
  const f = fixture((stage, state) => { if (stage === 'lookup' && !changed) { changed = true; state.session = 'synthetic-session-B' } })
  await f.run()
  assert.equal(f.state.requests.filter(request => request.options.method === 'PUT').length, 0)
  assert.deepEqual(f.state.errors, [changedMessage])
  const boundary = f.state.requests.length
  await f.run()
  const fresh = f.state.requests.slice(boundary)
  assert.equal(fresh.length, 2)
  assert.ok(fresh.every(request => request.options.session === 'synthetic-session-B'))
  assert.equal(fresh[1].options.method, 'PUT')
  assert.equal(f.state.notifications.length, 1)
  assert.deepEqual(f.state.errors, [changedMessage], 'the new explicit action does not inherit the cancelled identity')
})

test('An already sent PUT remains a sent write after the connection changes', async () => {
  const f = fixture((stage, state) => { if (stage === 'put') state.session = 'synthetic-session-B' })
  await f.run()
  const writes = f.state.requests.filter(request => request.options.method === 'PUT')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].options.session, 'synthetic-session-A')
  assert.deepEqual(f.state.errors, [], 'do not falsely claim the already sent commit was cancelled')
  assert.equal(f.state.notifications.length, 1)
})

test('An already sent PUT failure is not replaced by a false not-sent message or retry', async () => {
  const f = fixture((stage, state) => {
    if (stage === 'put') { state.session = 'synthetic-session-B'; throw new Error('Synthetic uncertain write response') }
  })
  await f.run()
  assert.equal(f.state.requests.filter(request => request.options.method === 'PUT').length, 1)
  assert.deepEqual(f.state.errors, ['Synthetic uncertain write response'])
  assert.equal(f.state.notifications.length, 0)
})

test('Ordinary prompt cancellation sends no GitHub requests', async () => {
  const f = fixture()
  await f.run(destination, true)
  assert.deepEqual(f.state.requests, [])
  assert.deepEqual(f.state.errors, [])
})
