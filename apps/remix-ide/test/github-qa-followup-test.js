/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const { createRequire } = require('node:module')
const { uiError, uiErrorMessage, englishMessage } = require('../../../libs/remix-ui/i18n/messages')
const githubErrors = require('../src/lib/github-overload')

function callback (file, name, next, bindings) {
  const source = fs.readFileSync(require.resolve(file), 'utf8')
  const start = source.indexOf('const ' + name + ' =')
  const end = source.indexOf('const ' + next + ' =', start)
  assert.ok(start >= 0 && end > start)
  const code = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React } }).outputText
  // eslint-disable-next-line no-new-func -- Execute the production callback, isolating external I/O only.
  return new Function(...Object.keys(bindings), code + '; return ' + name)(...Object.values(bindings))
}
function gistTools (content = 'contract Test {}') {
  return {
    gistDescription: () => 'Synthetic QA fixture',
    gistPayloadConfirmation: () => 'exact preview',
    packageFiles: (_provider, _folder, done) => done(null, { 'file.sol': { content } })
  }
}
function gistFixture (response, content = 'contract Test {}', overrides = {}) {
  const modals = []; const requests = []
  const toGist = callback('../../../libs/remix-ui/file-explorer/src/lib/file-explorer.tsx', 'toGist', 'runScript', {
    ...githubErrors,
    uiError,
    uiErrorMessage,
    isUiError: require('../../../libs/remix-ui/i18n/messages').isUiError,
    React: { createElement: (type, props) => ({ type, props }) },
    I18nText: 'I18nText',
    fileSystem: { provider: { provider: {} } },
    state: { fileManager: { openedFiles: {}, _captureFileReadContext: () => ({}), _isFileReadContextCurrent: () => true } },
    registry: { get: () => ({ api: {} }) },
    githubAuth: { isConnected: () => true },
    loadGistPreview: async () => gistTools(content),
    name: 'qa',
    extractNameFromKey: value => value.split('/').pop(),
    toast: () => {},
    modal: (...args) => modals.push(args),
    githubRequest: async (path, options) => { requests.push({ path, options }); return response(requests.length) },
    ...overrides
  })
  const text = () => {
    const message = modals.at(-1)?.[1]
    return typeof message === 'string' ? message : englishMessage(message.props.message, message.props.values)
  }
  return { toGist, requests, modals, text, confirm: () => modals.at(-1)[3]() }
}
const outcomes = [
  [503, 'github_control_overloaded', '7', /temporarily busy.*7 seconds/],
  [429, 'rate_limited', '30', /limit reached.*30 seconds/],
  [413, 'request_body_too_large', '', /5 MiB.*Git panel/],
  [413, 'request_body_too_complex', '', /too complex.*Git panel/],
  [401, 'invalid_session', '', /session has expired.*Home tab/],
  [403, 'github_api_operation_not_allowed', '', /not supported.*Git panel/]
]
for (const [status, error, seconds, expected] of outcomes) {
  for (const mode of ['create', 'read-before-update', 'update']) {
    test(`QA254 ${mode} uses shared ${status}/${error} feedback`, async () => {
      const f = gistFixture(n => mode === 'update' && n === 1
        ? Response.json({ files: { 'file.sol': {} } })
        : Response.json({ error }, { status, headers: { 'Retry-After': seconds } }))
      await f.toGist(mode === 'create' ? undefined : 'gist-fixture', mode === 'create' ? undefined : 'gist')
      if (mode !== 'read-before-update') await f.confirm()
      assert.match(f.text(), expected)
      if (error === 'github_api_operation_not_allowed') assert.doesNotMatch(f.text(), /Gists permission|Reconnect/)
      assert.equal(f.requests.length, mode === 'update' ? 2 : 1, 'no write retry')
    })
  }
}
test('QA250 Gist checks serialized UTF-8 bytes before opening confirmation or sending a write', async () => {
  const f = gistFixture(() => Response.json({}), '界'.repeat(2 * 1024 * 1024))
  await f.toGist()
  assert.equal(f.requests.length, 0)
  assert.equal(f.modals.at(-1)[0], 'Publish to gist Failed')
  assert.match(f.text(), /5 MiB.*Git panel/)
})
for (const status of [422, 403, 502, 503]) {
  test('QA250 Gist preserves bounded plain diagnostic details: ' + status, async () => {
    const f = gistFixture(() => Response.json({ message: 'Validation Failed', error: 'upstream_failure' }, { status }))
    await f.toGist(); await f.confirm()
    assert.match(f.text(), /Validation Failed/)
    assert.doesNotMatch(f.text(), /Gists permission|Reconnect/)
    assert.equal(f.requests.length, 1)
  })
}
test('QA250 Gist does not echo known token or session values from a provider diagnostic', async () => {
  const f = gistFixture(() => Response.json({ message: 'Validation Failed. Bearer synthetic-secret-value X-TronIDE-Session: synthetic-session-value ' + 'x'.repeat(1000) }, { status: 422 }))
  await f.toGist(); await f.confirm()
  assert.match(f.text(), /Validation Failed/)
  assert.doesNotMatch(f.text(), /synthetic-secret-value|synthetic-session-value/)
  assert.ok(f.text().length < 700)
})
test('QA250 Gist redacts quoted credential fields in diagnostic text', async () => {
  const f = gistFixture(() => Response.json({ message: 'Validation Failed {"X-TronIDE-Session":"synthetic-session-value","apiKey":"synthetic-api-value"}' }, { status: 422 }))
  await f.toGist(); await f.confirm()
  assert.match(f.text(), /Validation Failed/)
  assert.doesNotMatch(f.text(), /synthetic-session-value|synthetic-api-value/)
})
test('Gist small payload confirmation can be cancelled without a write', async () => {
  const f = gistFixture(() => Response.json({ html_url: 'https://gist.github.com/fixture' }))
  await f.toGist(); assert.equal(f.requests.length, 0)
  f.modals.at(-1)[5](); assert.equal(f.requests.length, 0)
  await f.confirm(); assert.equal(f.requests.length, 1)
  assert.equal(f.modals.at(-1)[0], 'Gist is ready')
})

test('QA250 Gist preview load failure is recoverable without a write or a reload', async () => {
  let attempts = 0
  const f = gistFixture(() => Response.json({}), undefined, {
    loadGistPreview: async () => {
      if (++attempts === 1) throw new Error('Loading chunk gist-publish-preview failed')
      return gistTools()
    }
  })
  await f.toGist()
  assert.equal(f.modals.at(-1)[0], 'Publish to gist Failed')
  assert.equal(f.requests.length, 0)
  await f.toGist()
  assert.equal(f.modals.at(-1)[0], 'Create a public gist')
  assert.equal(f.modals.at(-1)[1], 'exact preview')
  assert.equal(attempts, 2)
  assert.equal(f.requests.length, 0, 'recovery still requires explicit publication confirmation')
})
for (const changeDuring of ['preview load', 'original gist read']) {
  test('QA250 Gist refuses a stale preview after ' + changeDuring, async () => {
    let current = true
    const f = gistFixture(() => { current = false; return Response.json({ files: {} }) }, undefined, {
      state: { fileManager: { openedFiles: {}, _captureFileReadContext: () => ({}), _isFileReadContextCurrent: () => current } },
      loadGistPreview: async () => {
        if (changeDuring === 'preview load') current = false
        return gistTools()
      }
    })
    await f.toGist('gist-fixture', 'gist')
    assert.equal(f.modals.at(-1)[0], 'Publish to gist Failed')
    assert.match(f.text(), /workspace changed/)
    assert.equal(f.requests.length, changeDuring === 'preview load' ? 0 : 1)
    assert.ok(f.requests.every(request => !request.options?.method), 'no write is sent')
  })
}

function loadGistPreviewModule () {
  const filename = require.resolve('../../../libs/remix-ui/file-explorer/src/lib/gist-preview.tsx')
  const requireLocal = createRequire(filename)
  const module = { exports: {} }
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText
  // eslint-disable-next-line no-new-func -- Exercise the production lazy module; replace only the locale context.
  new Function('require', 'module', 'exports', code)(id => id === '../../../i18n/react' ? { I18nText: ({ message, values }) => englishMessage(message, values) } : requireLocal(id), module, module.exports)
  return module.exports
}
test('QA250 lazy Gist packaging keeps live buffers, exclusions, path encoding and exact disclosure', async () => {
  const { packageFiles, gistPayloadConfirmation } = loadGistPreviewModule()
  const excluded = []
  const provider = {
    isFile: () => false,
    copyFolderToJson: async (_path, visitor) => {
      for (const [path, content] of Object.entries({ 'contracts/A.sol': 'old saved text', 'empty.sol': '', '.env': 'synthetic fixture', '.deps/a.sol': 'cached dependency', 'image.bin': 'data:image/png;base64,AP8=' })) visitor({ path, content })
    }
  }
  const files = await new Promise((resolve, reject) => packageFiles(provider, '/', (error, files) => error ? reject(error) : resolve(files), excluded, (path, saved) => path === 'contracts/A.sol' ? 'new editor buffer' : saved))
  assert.deepEqual(Object.keys(files), ['contracts...A.sol', 'empty.sol'])
  assert.equal(files['contracts...A.sol'].content, 'new editor buffer')
  assert.deepEqual(excluded, ['.env', '.deps/a.sol', 'image.bin'])
  const payload = { description: 'QA fixture', public: true, files: { ...files, 'deleted.sol': null } }
  const body = JSON.stringify(payload)
  const html = require('react-dom/server').renderToStaticMarkup(gistPayloadConfirmation(payload, body, 'QA public gist', 'update', excluded))
  assert.match(html, /Empty-file substitution:/)
  assert.match(html, /excluded|Excluded/)
  assert.match(html, /2 included.*1 deleted/)
  assert.match(html, new RegExp(new Blob([body]).size.toLocaleString() + ' bytes'))
  assert.match(html, /new editor buffer/)
  assert.doesNotMatch(html, /old saved text|synthetic fixture|cached dependency/)
})
test('QA250 lazy Gist packaging still blocks an explicitly selected credential file', async () => {
  const { packageFiles } = loadGistPreviewModule()
  const provider = { isFile: () => true, get: (_path, done) => done(null, 'synthetic fixture') }
  await assert.rejects(new Promise((resolve, reject) => packageFiles(provider, '.env', (error, files) => error ? reject(error) : resolve(files))), /cannot be published.*Credential files/)
})

function importFixture (metadata, bytes, file = 'file.txt') {
  const requests = []; const writes = []; const errors = []; let submit
  const importFile = callback('../src/app/ui/landing-page/landing-page.js', 'importGithubFileWithToken', 'commitCurrentFileToGithub', {
    githubSessionState: { connected: true },
    tooltip: () => {},
    uiError,
    uiMessage: require('../../../libs/remix-ui/i18n/runtime').uiMessage,
    fileManager: {
      captureWorkspaceMutationContext: () => 'captured-before-request',
      _workspaceBundleFileState: () => ({ exists: false }),
      _applyWorkspaceBundleFile: async (...args) => writes.push(args),
      open: async () => {}
    },
    modalDialogCustom: { prompt: (_title, _label, _value, fn) => { submit = fn } },
    yo: () => ({}),
    i18nText: text => text,
    loadGithubFileTools: async () => require('../src/lib/github-file-url'),
    decodeBase64Utf8: require('../src/lib/url-base64').decodeBase64Utf8,
    githubRequest: async (path, options) => { requests.push({ path, options }); return options?.raw ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : metadata },
    addNotification: () => {},
    showGithubRequestError: error => errors.push(error)
  })
  return { requests, writes, errors, async run () { importFile(); await submit('https://github.com/fixture/repo/blob/main/' + file) } }
}
for (const size of [1024 * 1024 + 1, 5 * 1024 * 1024]) {
  test(`QA255 imports ${size} bytes through same authorized raw Contents route without losing BOM`, async () => {
    const bytes = Buffer.concat([Buffer.from('\ufeff中文\r\n'), Buffer.alloc(size - 11, 97)])
    const f = importFixture({ type: 'file', encoding: 'none', content: '', size: bytes.length }, bytes)
    await f.run(); assert.deepEqual(f.errors, [])
    assert.equal(f.requests.length, 2)
    assert.equal(f.requests[1].path, f.requests[0].path)
    assert.match(f.requests[1].options.headers.Accept, /application\/vnd.github.raw/)
    assert.equal(f.writes[0][1], bytes.toString('utf8'))
    assert.equal(f.writes[0][3], 'captured-before-request')
  })
}
for (const bytes of [Buffer.from([0xff]), Buffer.from('binary\0file')]) {
  test('QA255 raw binary is rejected without writing', async () => {
    const f = importFixture({ type: 'file', encoding: 'none', content: '' }, bytes)
    await f.run(); assert.equal(f.writes.length, 0); assert.match(f.errors[0].message, /UTF-8 text files only/)
  })
}
for (const known of [true, false]) {
  test('QA250 oversized GitHub import cannot reach a workspace write, metadata known: ' + known, async () => {
    const bytes = Buffer.alloc(5 * 1024 * 1024 + 1, 97)
    const f = importFixture({ type: 'file', encoding: 'none', content: '', ...(known ? { size: bytes.length } : {}) }, bytes)
    await f.run()
    assert.equal(f.requests.length, known ? 1 : 2)
    assert.equal(f.writes.length, 0)
    assert.match(f.errors[0]?.message || '', /5 MiB.*Git panel/)
  })
}
test('QA255 directories are rejected without a raw request', async () => {
  const f = importFixture([{ type: 'file' }], Buffer.from('unused'))
  await f.run(); assert.equal(f.writes.length, 0); assert.equal(f.requests.length, 1)
  assert.match(f.errors[0].message, /Only single file imports/)
})
function loadTs (filename) {
  const requireLocal = createRequire(filename)
  const module = { exports: {} }
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  // eslint-disable-next-line no-new-func -- Execute the real reducer and utilities without an application bundle.
  new Function('require', 'module', 'exports', code)(id => id === '../utils' ? loadTs(require.resolve('../../../libs/remix-ui/file-explorer/src/lib/utils/index.ts')) : requireLocal(id), module, module.exports)
  return module.exports
}
const { fileSystemReducer: reduce } = loadTs(require.resolve('../../../libs/remix-ui/file-explorer/src/lib/reducers/fileSystem.ts'))
for (const directory of ['qa', 'parent']) {
  test(`QA251 #15 refreshed ${directory} metadata wins without discarding loaded descendants`, () => {
    const previous = { path: 'target', name: 'old name', isDirectory: true, child: { 'same.sol': { path: 'old/same.sol' }, 'kept.sol': { path: 'kept.sol' } } }
    let state = reduce(undefined, { type: 'FETCH_PROVIDER_SUCCESS', payload: { workspace: 'qa' } })
    const children = { target: previous }
    state = { ...state, files: { ...state.files, files: { qa: directory === 'qa' ? children : { parent: { path: 'parent', name: 'parent', isDirectory: true, child: children } } } } }
    const before = structuredClone(state.files)
    const fresh = { path: 'target', name: 'fresh name', isDirectory: true, child: { 'same.sol': { path: 'fresh/same.sol' } } }
    const next = reduce(state, { type: 'FOLDER_ADDED', payload: { path: directory, files: { [directory]: { target: fresh } } } })
    const actual = (directory === 'qa' ? next.files.files.qa : next.files.files.qa.parent.child).target
    assert.equal(actual.name, 'fresh name')
    assert.equal(actual.child['same.sol'].path, 'fresh/same.sol')
    assert.deepEqual(actual.child['kept.sol'], previous.child['kept.sol'])
    assert.deepEqual(state.files, before)
  })
}
for (const path of ['a/b/c', 'qa-chars/@scope/[id]', 'a/b']) {
  test('QA256 nested Git refresh hydrates all directories immediately: ' + path, () => {
    let state = reduce(undefined, { type: 'FETCH_PROVIDER_SUCCESS', payload: { workspace: 'qa' } })
    state = { ...state, files: { ...state.files, files: { qa: { kept: { path: 'kept', isDirectory: true, child: { 'stay.sol': { path: 'kept/stay.sol' } } } } }, expandPath: ['kept'] } }
    const before = { ...state, files: structuredClone(state.files) }
    const parts = path.split('/')
    state = reduce(state, { type: 'FOLDER_ADDED', payload: { path, files: { [parts.at(-1)]: { 'f.sol': { path: path + '/f.sol', name: 'f.sol', type: 'file', isDirectory: false } } } } })
    let files = state.files.files.qa
    for (let i = 0; i < parts.length; i++) {
      const node = files[parts[i]]
      assert.equal(node.path, parts.slice(0, i + 1).join('/'))
      assert.equal(node.isDirectory, true); assert.equal(node.name, parts[i]); assert.equal(node.type, 'folder')
      files = node.child
    }
    assert.equal(files['f.sol'].path, path + '/f.sol')
    const rootUpdate = { kept: { path: 'kept', isDirectory: true }, [parts[0]]: { path: parts[0], name: parts[0], type: 'folder', isDirectory: true } }
    state = reduce(state, { type: 'FOLDER_ADDED', payload: { path: 'qa', files: { qa: rootUpdate } } })
    assert.ok(state.files.files.qa[parts[0]].child, 'later root metadata does not discard loaded descendants')
    assert.deepEqual(state.files.files.qa.kept, before.files.files.qa.kept)
    assert.ok(state.files.expandPath.includes('kept'), 'existing expansion state is retained')
    assert.equal(before.files.files.qa[parts[0]], undefined, 'previous state is not mutated')
  })
}

test('QA257 refreshed root and nested listings remove deleted files without losing surviving subtrees or expansion', () => {
  let state = reduce(undefined, { type: 'FETCH_PROVIDER_SUCCESS', payload: { workspace: 'qa' } })
  const keep = { path: 'kept', isDirectory: true, child: { 'stay.sol': { path: 'kept/stay.sol' } } }
  state = { ...state, files: { ...state.files, files: { qa: { kept: keep, gone: { path: 'gone', isDirectory: true, child: { 'old.sol': { path: 'gone/old.sol' } } }, 'removed.sol': { path: 'removed.sol' } } }, expandPath: ['kept', 'gone'] } }
  const original = { ...state, files: structuredClone(state.files) }
  state = reduce(state, { type: 'FOLDER_ADDED', payload: { path: 'qa', files: { qa: { kept: { path: 'kept', isDirectory: true } } } } })
  assert.deepEqual(Object.keys(state.files.files.qa), ['kept'])
  assert.deepEqual(state.files.files.qa.kept.child, keep.child)
  assert.ok(state.files.expandPath.includes('kept'))
  state = reduce(state, { type: 'FOLDER_ADDED', payload: { path: 'kept', files: { kept: {} } } })
  assert.deepEqual(state.files.files.qa.kept.child, {})
  assert.ok(original.files.files.qa.gone && original.files.files.qa['removed.sol'], 'prior immutable state remains unchanged')
  assert.ok(original.files.files.qa.kept.child['stay.sol'])
})

const { normalizeGithubRemoteUrl } = require('../src/lib/git-url-security')
for (const repo of ['.github', '_repo', '-repo', 'a'.repeat(100)]) {
  test('QA207 clone accepts a legal repository name: ' + repo, () => {
    assert.equal(normalizeGithubRemoteUrl('https://github.com/org/' + repo + '.git'), 'https://github.com/org/' + repo + '.git')
  })
}
for (const url of ['https://github.com/org/.', 'https://github.com/org/..', 'https://github.com/org/a/../repo', 'https://github.com/org/%2e%2e/repo', 'https://github.com/org/repo\\other', 'https://github.com/org/' + 'a'.repeat(101)]) {
  test('QA207 rejects noncanonical/traversing repository URL: ' + url, () => assert.throws(() => normalizeGithubRemoteUrl(url)))
}

test('QA207 BOM Solidity import compiles with a real compiler while text imports preserve BOM', async () => {
  const solc = require('solc')
  const source = '\ufeff// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract ImportedBom { function value() external pure returns(uint) { return 42; } }'
  const compile = content => JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'ImportedBom.sol': { content } }, settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } } })))
  assert.ok(compile(source).errors.some(error => error.severity === 'error'), 'positive reproduction: solc rejects the unmodified BOM')
  const f = importFixture({ type: 'file', encoding: 'base64', content: Buffer.from(source).toString('base64') }, Buffer.alloc(0), 'ImportedBom.sol')
  await f.run(); assert.deepEqual(f.errors, [])
  assert.equal(f.writes[0][1], source.slice(1))
  const output = compile(f.writes[0][1])
  assert.ok(!output.errors?.some(error => error.severity === 'error'))
  assert.ok(output.contracts['ImportedBom.sol'].ImportedBom.evm.bytecode.object.length > 0)
})

require('./github-qa207-lifecycle-test')

for (const status of [404, 403]) {
  for (const mode of ['create', 'read-before-update', 'update']) {
    test(`QA250 #82 ${mode} preserves the ${status} cause-specific recovery`, async () => {
      const f = gistFixture(n => mode === 'update' && n === 1
        ? Response.json({ files: { 'file.sol': {} } })
        : Response.json({ message: status === 404 ? 'Not Found' : 'Resource not accessible by integration' }, { status }))
      await f.toGist(mode === 'create' ? undefined : 'gist-fixture', mode === 'create' ? undefined : 'gist')
      if (mode !== 'read-before-update') await f.confirm()
      if (status === 404) assert.match(f.text(), /(?:not.*found|not.*available).*deleted.*(?:permission|access)/i)
      else assert.match(f.text(), /Gists permission.*(?:Home|reconnect|connect)/i)
      assert.equal(f.requests.length, mode === 'update' ? 2 : 1, 'never replay a failed write')
      if (mode === 'read-before-update') assert.ok(f.requests.every(r => !r.options?.method), 'failed source read does not send a write')
    })
  }
}
for (const status of [403, 404]) {
  test(`QA250 #82 local preview status${status} is not diagnosed as a GitHub failure`, async () => {
    const f = gistFixture(() => Response.json({}), undefined, {
      loadGistPreview: async () => { throw Object.assign(new Error('Local preview unavailable'), { status }) }
    })
    await f.toGist()
    assert.match(f.text(), /Local preview unavailable/)
    assert.doesNotMatch(f.text(), /deleted|Gists permission|GitHub rejected|Reconnect/)
    assert.equal(f.requests.length, 0)
  })
}
test('QA250 #82 authored preview error is not replaced by a network keyword guess', async () => {
  const f = gistFixture(() => Response.json({}), undefined, {
    loadGistPreview: async () => { throw uiError('Synthetic preview requires a network choice.') }
  })
  await f.toGist(); assert.match(f.text(), /Synthetic preview requires a network choice\./)
  assert.equal(f.requests.length, 0)
})
for (const body of ['Authorization: Bearer synthetic-preview-secret', { message: 'Authorization: Bearer synthetic-preview-secret' }]) {
  test(`QA250 #82 unnormalized ${typeof body} preview body is not reflected as a GitHub diagnostic`, async () => {
    const f = gistFixture(() => Response.json({}), undefined, {
      loadGistPreview: async () => { throw Object.assign(new Error('Local preview unavailable'), { body }) }
    })
    await f.toGist(); assert.match(f.text(), /Local preview unavailable/)
    assert.doesNotMatch(f.text(), /synthetic-preview-secret/); assert.equal(f.requests.length, 0)
  })
}
test('QA250 #82 native fetch failure retains network recovery without a write retry', async () => {
  const f = gistFixture(() => { throw new TypeError('Failed to fetch') })
  await f.toGist(); assert.equal(f.requests.length, 0); await f.confirm()
  assert.match(f.text(), /network error.*check your connection and try again/i)
  assert.equal(f.requests.length, 1)
})
test('QA250 #82 authored error recognition rejects upstream lookalikes and generic display wrappers', () => {
  const { isUiError } = require('../../../libs/remix-ui/i18n/messages')
  assert.equal(typeof isUiError, 'function')
  const authored = uiError('Synthetic network instruction.')
  assert.equal(isUiError(authored), true)
  for (const value of [new Error(authored.message), { message: authored.message, values: {}, code: 'invalid_session' }, { ...authored }, uiErrorMessage(new Error('Failed to fetch')), null, 'Failed to fetch']) assert.equal(isUiError(value), false)
})
