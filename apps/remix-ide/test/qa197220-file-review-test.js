/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const privacy = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
const load = () => require('../../../libs/remix-code-reader/src/services/aiFileReview.js')
const publicSource = 'const example = `API_KEY = config.token`'
function fixture () {
  let content = publicSource; let revision = 1; let confirmations = 0
  const provider = { _connectionEpoch: 1 }
  const manager = {
    provider,
    generation: 1,
    _fileReadEpoch: 0,
    selected: 'source.js',
    fileProviderOf () { return this.provider },
    currentFile () { return this.selected },
    _captureFileReadContext () { return { epoch: this._fileReadEpoch, provider: this.provider, generation: this.generation } },
    _isFileReadContextCurrent (_path, context) { return context.epoch === this._fileReadEpoch && context.provider === this.provider && context.generation === this.generation }
  }
  const controller = new AbortController()
  const host = {
    _isMounted: true,
    _aiRequestConfigRevision: 1,
    _aiAbort: controller,
    _activeAiToolContext: { signal: controller.signal },
    props: {
      plugin: {
        call: async (_plugin, method) => {
          if (method === 'captureFileDisclosureContext') return JSON.stringify([manager.generation, manager._fileReadEpoch, manager.provider, manager.selected])
          if (method === 'getCurrentFile') return manager.selected
          if (method === 'readFile') return content
          if (method === 'resolveref') return 'head-' + revision
          if (method === 'readblob') return { blob: new TextEncoder().encode(publicSource) }
          throw new Error('Unexpected method ' + method)
        }
      }
    },
    _confirmToolAction: async options => { confirmations++; assert.equal(options.autoFocusButton, 'cancel'); assert.ok(JSON.stringify(options.body).includes('source.js')); return true }
  }
  return { host, manager, controller, provider, setContent: value => { content = value }, setHead: value => { revision = value }, count: () => confirmations }
}
test('QA197220 file review flags ambiguous members but never environment references or explicit operations', () => {
  for (const source of ['`API_KEY=config.token`', '`password = settings.auth.token`', '`API_KEY=qa.marker.literal`', '`apiKey: config.token`']) assert.equal(privacy.assertPublicAIFile('source.js', source), true)
  for (const source of ['API_KEY=process.env.API_KEY', 'apiKey=import.meta.env.KEY', 'password = None', 'secret = [a, b]', 'password = form?.password', 'password = config.getToken()']) assert.equal(privacy.assertPublicAIFile('source.js', source), false)
  for (const source of ['apiKey="qa-private-literal"', publicSource + '\npassword="qa-private-tail"']) assert.throws(() => privacy.assertPublicAIFile('source.js', source), /Credential and wallet/)
})
test('QA197220 file review approves exact named bytes without persisting blanket consent', async () => {
  const f = fixture()
  for (let index = 0; index < 2; index++) await load().reviewAIFile(f.host, await privacy.captureAIFileReview(f.host, 'source.js'), publicSource)
  assert.equal(f.count(), 2)
  assert.equal(f.host._isMounted, true)
})
for (const change of ['reject', 'content', 'generation', 'readEpoch', 'provider', 'connection', 'settings', 'stopEpoch', 'plugin', 'tool', 'controller', 'abort', 'unmount', 'readerFailure', 'dialogFailure']) {
  test('QA197220 file review rejects stale or declined consent: ' + change, async () => {
    const f = fixture(); const binding = await privacy.captureAIFileReview(f.host, 'source.js')
    f.host._confirmToolAction = async () => {
      if (change === 'reject') return false
      if (change === 'content') f.setContent(publicSource + '\nnew bytes')
      if (change === 'generation') f.manager.generation++
      if (change === 'readEpoch') f.manager._fileReadEpoch++
      if (change === 'provider') f.manager.provider = {}
      if (change === 'connection') f.provider._connectionEpoch++
      if (change === 'settings') f.host._aiRequestConfigRevision++
      if (change === 'stopEpoch') f.host._fileReviewEpoch = 1
      if (change === 'plugin') f.host.props.plugin = { ...f.host.props.plugin }
      if (change === 'tool') f.host._activeAiToolContext = {}
      if (change === 'controller') f.host._aiAbort = new AbortController()
      if (change === 'abort') f.controller.abort()
      if (change === 'unmount') f.host._isMounted = false
      if (change === 'readerFailure') f.host.props.plugin.call = async () => { throw new Error('synthetic read failed') }
      if (change === 'dialogFailure') throw new Error('synthetic dialog failed')
      return true
    }
    await assert.rejects(load().reviewAIFile(f.host, binding, publicSource), /File review was declined or changed|synthetic read failed|synthetic dialog failed/)
  })
}
test('QA197220 file review captures identity before the lazy module or modal can load', async () => {
  const f = fixture(); const binding = await privacy.captureAIFileReview(f.host, 'source.js'); f.manager.generation++
  await assert.rejects(load().reviewAIFile(f.host, binding, publicSource), /File review was declined or changed|synthetic read failed|synthetic dialog failed/); assert.equal(f.count(), 0)
})
test('QA197220 file review current selection and diff HEAD remain bound through approval', async () => {
  const current = fixture(); current.host._confirmToolAction = async () => { current.manager.selected = 'other.js'; return true }
  await assert.rejects(load().reviewAIFile(current.host, await privacy.captureAIFileReview(current.host, 'source.js'), publicSource, { current: true }))
  const diff = fixture(); diff.host._confirmToolAction = async () => { diff.setHead(2); return true }
  await assert.rejects(load().reviewAIFile(diff.host, await privacy.captureAIFileReview(diff.host, 'source.js'), publicSource, { diff: true, headOid: 'head-1', headText: publicSource, inHead: true, inWork: true }))
})

test('QA197220 file review rejection keeps the actual R0 executor structured and releases its context', async () => {
  const fs = require('node:fs'); const ts = require('typescript'); const { compileFunction } = require('node:vm')
  const source = fs.readFileSync(require.resolve('../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
  const ast = ts.createSourceFile('Chat.jsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
  let member
  function visit (node) { if (ts.isPropertyDeclaration(node) && node.name?.getText(ast) === 'executeAiTool') member = node.initializer; ts.forEachChild(node, visit) }
  visit(ast); assert.ok(member)
  const protocol = require('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js')
  const execution = require('../../../libs/remix-code-reader/src/services/aiToolExecutionResult.js')
  const policies = require('../../../libs/remix-code-reader/src/services/aiToolPolicies.js')
  const dependencies = { ...protocol, ...execution, ...policies }
  const previous = { old: true }
  const host = { _activeAiToolContext: previous, _prepareMcpTool: async () => {}, _executeAiTool: async () => { host._toolApprovalRejected = true; throw new Error('File not shared') } }
  const run = compileFunction('return (' + member.getText(ast) + ')', Object.keys(dependencies)).call(host, ...Object.values(dependencies))
  const result = await run('read_file', { path: 'source.js' }, { taskId: 'owned-qa-file-review' })
  assert.equal(result.ok, false); assert.equal(result.code, 'USER_REJECTED'); assert.equal(result.retryable, false)
  assert.equal(host._activeAiToolContext, previous)
  host._executeAiTool = async () => { throw new Error('unrelated read failure') }
  await assert.rejects(run('read_file', {}, { taskId: 'owned-qa-file-review' }), /unrelated read failure/)
  assert.equal(host._activeAiToolContext, previous)
})

test('QA197220 ambiguous member screening stays bounded for whitespace and long malformed access chains', () => {
  const { spawnSync } = require('node:child_process')
  const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const code = `const assert=require('node:assert/strict');const {hasAmbiguousCredentialExpression:check}=require(${JSON.stringify(service)});for(const n of [399999,400000,400001])assert.equal(check('password '+' '.repeat(n)+'oops'),false);for(const n of [29,30,31,10000]) {const text='API_KEY='+'obj.'.repeat(n)+'token';assert.equal(check(text),true);assert.equal(check(text+'!'),true);assert.equal(check(text+'?'),false);}`
  const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined)
  assert.equal(result.status, 0, result.stderr)
})

test('QA197220 file review copy localizes owned safety text and keeps path metadata literal', () => {
  const i18n = require('../../../libs/remix-ui/i18n')
  const copy = require('../../../libs/remix-code-reader/src/services/fileReviewCopy.js')
  const path = 'source/{path}<b>literal</b>.js'
  assert.deepEqual(copy.fileReviewWarning(path), { path, reason: copy.FILE_REVIEW_WARNING })
  try {
    for (const [locale, title, warning] of [['zh-CN', '发送给 AI 前复核文件', '分享前请复核此文件'], ['zh-TW', '傳送給 AI 前複核檔案', '分享前請複核此檔案']]) {
      i18n.setLocale(locale)
      assert.equal(i18n.t(copy.FILE_REVIEW_TITLE), title)
      assert.ok(i18n.t(copy.FILE_REVIEW_WARNING).includes(warning))
      assert.ok(i18n.t(copy.FILE_REVIEW_BODY, { path }).includes(path))
    }
  } finally { i18n.setLocale('en') }
})

test('QA197220 file review yields a private final validation for aggregate tools', async () => {
  const f = fixture()
  const validate = await load().reviewAIFile(f.host, await privacy.captureAIFileReview(f.host, 'source.js'), publicSource)
  assert.equal(typeof validate, 'function')
  f.setContent(publicSource + '\nchanged during another file dialog')
  await assert.rejects(validate(), /File review was declined or changed/)
  assert.equal(f.count(), 1)
})

test('QA197220 multi-file diff rechecks earlier file approvals before returning any source', async () => {
  const fs = require('node:fs')
  const source = fs.readFileSync(require.resolve('../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
  const start = source.indexOf("    if (name === 'git_diff') {", source.indexOf('  _executeAiTool ='))
  const end = source.indexOf("    if (name === '", start + 8)
  const protocol = require('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js')
  const dependencies = { ...protocol, ...privacy }
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const execute = new AsyncFunction('name', 'input', ...Object.keys(dependencies), 'const {plugin}=this.props;\n' + source.slice(start, end))
  let reviewed = 0; let stale = false
  const host = {
    props: {
      plugin: {
        call: async (_plugin, method) => {
          if (method === 'status') return [['first.js', 1, 2, 1], ['second.js', 1, 2, 1]]
          if (method === 'resolveref') return 'head'
          if (method === 'readblob') return { blob: new TextEncoder().encode('// baseline') }
          if (method === 'readFile') return publicSource
          throw new Error('Unexpected method ' + method)
        }
      }
    },
    _safeWorkspacePath: path => path,
    _decodeBlob: blob => new TextDecoder().decode(blob),
    _looksBinary: () => false,
    _unifiedDiff: () => ({ text: publicSource }),
    _reviewAIFile: async path => {
      reviewed++; if (path === 'second.js') stale = true
      return async () => { if (path === 'first.js' && stale) throw new Error('stale prior approval') }
    }
  }
  await assert.rejects(execute.call(host, 'git_diff', {}, ...Object.values(dependencies)), /stale prior approval/)
  assert.equal(reviewed, 2)
})

for (const scenario of ['ambiguous', 'ordinary', 'stale']) {
  test('QA197220 full-file search policy checks content beyond the matching line: ' + scenario, async () => {
    const f = fixture()
    const preview = '// public search sentinel'
    f.setContent(scenario === 'ambiguous' ? publicSource + '\n' + preview : scenario === 'ordinary' ? preview : '// no matching preview')
    f.host._reviewAIFile = async (path, content) => load().reviewAIFile(f.host, await privacy.captureAIFileReview(f.host, path), content)
    const run = () => load().reviewAISearchResults(f.host, [{ path: 'source.js', preview }])
    if (scenario === 'stale') await assert.rejects(run(), /File review was declined or changed/)
    else { await run(); assert.equal(f.count(), scenario === 'ambiguous' ? 1 : 0) }
  })
}

for (const scenario of ['prefix', 'suffix', 'both', 'ambiguous']) {
  test('QA197220 search review preserves actual clipped preview representation: ' + scenario, async () => {
    const { searchWorkspaceFiles } = require('../src/app/search/workspace-search.js')
    const f = fixture()
    const line = (scenario !== 'suffix' ? 'a'.repeat(80) : '') + 'needle' + (scenario !== 'prefix' ? 'z'.repeat(80) : '')
    const content = (scenario === 'ambiguous' ? publicSource + '\n' : '') + line
    f.setContent(content)
    const results = searchWorkspaceFiles([{ path: 'source.js', content }], 'needle').results
    assert.equal(results.length, 1)
    assert.ok(results[0].preview.includes('…'))
    f.host._reviewAIFile = async (path, value) => load().reviewAIFile(f.host, await privacy.captureAIFileReview(f.host, path), value)
    await load().reviewAISearchResults(f.host, results)
    assert.equal(f.count(), scenario === 'ambiguous' ? 1 : 0)
  })
}

test('QA197220 Git diff checks old and new privacy independently without joining credential heads across versions', async () => {
  const fs = require('node:fs')
  const source = fs.readFileSync(require.resolve('../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
  const start = source.indexOf("    if (name === 'git_diff') {", source.indexOf('  _executeAiTool ='))
  const end = source.indexOf("    if (name === '", start + 8)
  const dependencies = { ...require('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js'), ...privacy }
  const execute = new (Object.getPrototypeOf(async function () {}).constructor)('name', 'input', ...Object.keys(dependencies), 'const {plugin}=this.props;\n' + source.slice(start, end))
  for (const head of ['API_KEY=', 'apiKey:', 'password=']) {
    const work = '"Ordinary public documentation."'
    assert.equal(privacy.isPrivateAIFile('notes.md', head), false)
    assert.equal(privacy.isPrivateAIFile('notes.md', work), false)
    const host = {
      props: {
        plugin: {
          call: async (_plugin, method) => {
            if (method === 'status') return [['notes.md', 1, 2, 1]]
            if (method === 'resolveref') return 'head'
            if (method === 'readblob') return { blob: new TextEncoder().encode(head) }
            if (method === 'readFile') return work
            throw new Error(method)
          }
        }
      },
      _safeWorkspacePath: path => path,
      _decodeBlob: blob => new TextDecoder().decode(blob),
      _looksBinary: () => false,
      _unifiedDiff: (_path, before, after) => ({ text: before + '\n' + after }),
      _reviewAIFile: () => assert.fail('Neither version is ambiguous or private')
    }
    let result
    await assert.doesNotReject(async () => { result = await execute.call(host, 'git_diff', { path: 'notes.md' }, ...Object.values(dependencies)) })
    assert.equal(result.ok, true)
    assert.ok(result.summary.includes(head) && result.summary.includes(work))
  }
})
