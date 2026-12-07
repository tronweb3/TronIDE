/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// TRONIDE-301: the AI approval lifecycle, executed for real with Ant's
// Modal.confirm captured. Covers the keyboard handoff guard between
// consecutive approvals, latched Escape rejection, and focus returning to the
// chat input after the last approval even when the tool opened an editor.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' })
global.window = dom.window; global.document = dom.window.document
const React = require('react')

const file = require.resolve('../../../libs/remix-code-reader/src/components/Chat/approval-dialog.js')
let dialogs = []
const stubs = {
  'antd/lib/modal': { __esModule: true, default: { confirm: options => { const handle = { options, destroyed: false, destroy () { handle.destroyed = true } }; dialogs.push(handle); return handle } } },
  '../../../../remix-ui/i18n/react': { I18nText: () => null },
  '../../../../remix-ui/i18n/runtime': { registerMessages () {}, uiMessage: message => message },
  '../../../../remix-ui/i18n/messages': { joinUiMessages: (parts, separator) => parts.filter(Boolean).join(separator) },
  '../../services/aiTaskProtocol': { AI_TASK_STATUS: { WAITING_FOR_USER: 'waiting', RUNNING: 'running' } },
  '../../../../../apps/remix-ide/src/app/udapp/ai-preflight-copy': { formatAIPreflightMessage: () => '' },
  '../../locales/approvals/zh-CN.json': {},
  '../../locales/approvals/zh-TW.json': {},
  react: React
}
const loaded = { exports: {} }
// eslint-disable-next-line no-new-func -- execute the transpiled production module with stubbed presentation dependencies
new Function('require', 'exports', 'module', ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)(name => {
  if (Object.hasOwn(stubs, name)) return stubs[name]
  throw new Error('unexpected dependency ' + name)
}, loaded.exports, loaded)
const { confirmAIAction } = loaded.exports

const realNow = Date.now
let clock = 1_000_000
test.beforeEach(() => { clock += 10_000; Date.now = () => clock; dialogs = []; document.body.replaceChildren() })
test.afterEach(() => { Date.now = realNow })

function host () {
  return { _recordAiTaskEvent () {}, _aiApprovalFocus: null, _aiApprovalKeyUntil: 0 }
}
function chatInput () {
  const input = document.createElement('textarea'); input.className = 'chat-input'
  document.body.appendChild(input); input.focus()
  return input
}
// The modal surface Ant would render; focus inside it is "inside the dialog".
function surface (handle) {
  const wrap = document.createElement('div'); wrap.className = 'ant-modal-wrap'; wrap.setAttribute('role', 'dialog')
  const ok = document.createElement('button'); ok.textContent = 'Approve'; wrap.appendChild(ok)
  document.body.appendChild(wrap)
  handle.options.wrapProps.onFocusCapture({ currentTarget: wrap })
  return { wrap, ok }
}
const ask = (self, title = 'create_file a.sol') => confirmAIAction.call(self, { title, body: 'contract A {}' }, { toolName: 'create_file' })
const keyClick = (handle, button = 'okButtonProps') => handle.options[button].onClickCapture({ detail: 0 })
const mouseClick = (handle, button = 'okButtonProps') => handle.options[button].onClickCapture({ detail: 1 })
const enter = (handle, init = {}) => { const event = { key: 'Enter', repeat: false, defaultPrevented: false, preventDefault () { this.defaultPrevented = true }, ...init }; handle.options.okButtonProps.onKeyDown(event); return event.defaultPrevented }

test('the last approval returns focus to the chat input even after the tool opened an editor', async () => {
  const self = host(); const input = chatInput()
  const pending = ask(self); const [first] = dialogs; const { ok } = surface(first)
  ok.focus()
  first.options.onOk()
  assert.equal(await pending, true)
  // create_file/edit_file opens the new file; the editor takes focus.
  const editor = document.createElement('textarea'); editor.className = 'ace_text-input'; document.body.appendChild(editor); editor.focus()
  first.options.afterClose()
  assert.equal(document.activeElement, input, 'Enter or the next question must not go into the opened file')
})

test('an older approval never takes focus from the next approval', async () => {
  const self = host(); const input = chatInput()
  const a = ask(self); const [first] = dialogs; surface(first).ok.focus()
  first.options.onOk(); assert.equal(await a, true)
  const b = ask(self, 'create_file b.sol'); const second = dialogs[1]; const next = surface(second)
  next.ok.focus()
  first.options.afterClose()
  assert.equal(document.activeElement, next.ok, 'the closing approval leaves focus on the next one')
  second.options.onOk(); assert.equal(await b, true)
  second.options.afterClose()
  assert.equal(document.activeElement, input)
})

test('a newer non-approval dialog keeps focus when the approval closes', async () => {
  const self = host(); chatInput()
  const pending = ask(self); const [first] = dialogs; surface(first).ok.focus()
  first.options.onOk(); await pending
  const other = document.createElement('div'); other.id = 'modal-dialog'; const button = document.createElement('button'); other.appendChild(button); document.body.appendChild(other)
  button.focus()
  first.options.afterClose()
  assert.equal(document.activeElement, button)
})

test('a keyboard confirmation guards only the next approval for 500 ms', async () => {
  const self = host(); chatInput()
  const a = ask(self); const [first] = dialogs
  keyClick(first); first.options.onOk(); assert.equal(await a, true)
  const b = ask(self, 'create_file b.sol'); const second = dialogs[1]
  assert.equal(enter(second), true, 'the second press of a double Enter does not approve')
  clock += 499
  assert.equal(enter(second), true)
  clock += 1
  assert.equal(enter(second), false, 'a deliberate Enter after the window approves')
  second.options.onOk(); assert.equal(await b, true)
})

test('a keyboard rejection guards the next approval as well', async () => {
  const self = host(); chatInput()
  const a = ask(self); const [first] = dialogs
  keyClick(first, 'cancelButtonProps'); first.options.onCancel(); assert.equal(await a, false)
  ask(self, 'create_file b.sol'); const second = dialogs[1]
  clock += 150
  assert.equal(enter(second), true)
})

test('a pointer confirmation does not guard the next approval (TRONIDE-250)', async () => {
  const self = host(); chatInput()
  const a = ask(self); const [first] = dialogs
  mouseClick(first); first.options.onOk(); await a
  ask(self, 'create_file b.sol')
  assert.equal(enter(dialogs[1]), false)
})

test('held Enter repeats never approve', () => {
  const self = host(); chatInput()
  ask(self)
  assert.equal(enter(dialogs[0], { repeat: true }), true)
})

test('Escape latches the rejection; Enter during the exit motion cannot approve', async () => {
  const self = host(); chatInput()
  const pending = ask(self); const [first] = dialogs
  first.options.wrapProps.onKeyDownCapture({ key: 'Escape' })
  assert.equal(enter(first), true, 'a settled approval ignores Enter')
  first.options.onOk()
  assert.equal(await pending, false)
  ask(self, 'create_file b.sol')
  clock += 150
  assert.equal(enter(dialogs[1]), true, 'Escape also guards the next approval')
})

test('an approval aborted before mount does not leak stale focus ownership', async () => {
  const self = host(); const firstInput = chatInput()
  const controller = new AbortController()
  const pending = confirmAIAction.call(self, { title: 'create_file a.sol', body: 'contract A {}' }, { toolName: 'create_file', signal: controller.signal })
  controller.abort()
  assert.equal(await pending, false)
  assert.equal(self._aiApprovalFocus, null)
  const secondInput = chatInput()
  assert.notEqual(secondInput, firstInput)
  const next = ask(self, 'create_file b.sol'); const second = dialogs[1]; surface(second).ok.focus()
  second.options.onOk(); assert.equal(await next, true)
  second.options.afterClose()
  assert.equal(document.activeElement, secondInput)
})

function loadOpenApprovedFile () {
  const chatFile = require.resolve('../../../libs/remix-code-reader/src/components/Chat/index.js')
  const src = fs.readFileSync(chatFile, 'utf8')
  const start = src.indexOf('_openApprovedFile = async (plugin, path')
  assert.notEqual(start, -1, '_openApprovedFile must exist in Chat/index.js')
  const bodyStart = src.indexOf('=> {', start)
  assert.notEqual(bodyStart, -1, '_openApprovedFile arrow body must exist')
  let depth = 0; let end = -1
  for (let i = bodyStart + 3; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) { end = i + 1; break }
  }
  assert.notEqual(end, -1, '_openApprovedFile body must be balanced')
  const code = `exports.make = () => class { ${src.slice(start, end)} }`
  const mod = { exports: {} }
  // eslint-disable-next-line no-new-func -- execute the real production _openApprovedFile against JSDOM
  new Function('exports', ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(mod.exports)
  return mod.exports.make()
}

test('QA301 _openApprovedFile returns focus immediately during modal exit animation', async () => {
  const Host = loadOpenApprovedFile()
  const instance = new Host()
  const input = chatInput()
  const wrap = document.createElement('div'); wrap.className = 'ant-modal-wrap'; wrap.setAttribute('role', 'dialog')
  const ok = document.createElement('button'); ok.textContent = 'Create'; wrap.appendChild(ok); document.body.appendChild(wrap)
  const editorWrap = document.createElement('div'); editorWrap.className = 'ace_editor'
  const aceInput = document.createElement('textarea'); aceInput.className = 'ace_text-input'; editorWrap.appendChild(aceInput); document.body.appendChild(editorWrap)
  instance._textAreaEl = () => input
  instance._aiApprovalFocus = { trigger: input }
  ok.focus()
  const calls = []
  const plugin = { call: async (...args) => { calls.push(args); aceInput.focus(); return true } }
  await instance._openApprovedFile(plugin, 'qa301-fast.sol')
  assert.deepEqual(calls, [['fileManager', 'open', 'qa301-fast.sol', { focus: false }]], 'approved file open must opt out of Ace editor.focus() and its deferred timer')
  assert.equal(document.activeElement, input, 'focus must leave Ace immediately before afterClose (~40-250 ms window)')
})

test('QA301 Editor._switchSession skips editor.focus() when options.focus is false', () => {
  const editorSrc = fs.readFileSync(require.resolve('../../../apps/remix-ide/src/app/editor/editor.js'), 'utf8')
  const start = editorSrc.indexOf('_switchSession (path, options) {')
  assert.notEqual(start, -1, '_switchSession must accept options')
  let depth = 0; let end = -1
  for (let i = editorSrc.indexOf('{', start); i < editorSrc.length; i++) {
    if (editorSrc[i] === '{') depth++
    else if (editorSrc[i] === '}' && --depth === 0) { end = i + 1; break }
  }
  assert.notEqual(end, -1)
  const mod = { exports: {} }
  // eslint-disable-next-line no-new-func -- execute the real production _switchSession method
  new Function('exports', `exports.fn = function ${editorSrc.slice(start + '_switchSession'.length, end)}`)(mod.exports)
  let focuses = 0
  const fake = {
    sessions: { 'a.sol': { id: 'a' } },
    readOnlySessions: {},
    _deps: { config: { get: () => false } },
    resize () {},
    editor: { setSession () {}, setReadOnly () {}, focus () { focuses++ } }
  }
  mod.exports.fn.call(fake, 'a.sol', { focus: false })
  assert.equal(focuses, 0, 'opening an approved file must never call Ace editor.focus()')
  mod.exports.fn.call(fake, 'a.sol')
  assert.equal(focuses, 1, 'ordinary user file open keeps focusing the editor')
})

test('QA301 _openApprovedFile returns focus after afterClose under CPU throttling', async () => {
  const Host = loadOpenApprovedFile()
  const instance = new Host()
  const input = chatInput()
  const editorWrap = document.createElement('div'); editorWrap.className = 'ace_editor'
  const aceInput = document.createElement('textarea'); aceInput.className = 'ace_text-input'; editorWrap.appendChild(aceInput); document.body.appendChild(editorWrap)
  instance._textAreaEl = () => input
  instance._aiApprovalFocus = null
  input.focus()
  const plugin = { call: async () => { aceInput.focus(); return true } }
  await instance._openApprovedFile(plugin, 'qa301-throttled.sol')
  assert.equal(document.activeElement, input, 'late file open after afterClose must not leave focus in Ace')
})

test('QA301 _openApprovedFile never steals focus from a newer dialog', async () => {
  const Host = loadOpenApprovedFile()
  const instance = new Host()
  const input = chatInput()
  const other = document.createElement('div'); other.className = 'ant-modal-wrap'; other.setAttribute('role', 'dialog')
  const btn = document.createElement('button'); other.appendChild(btn); document.body.appendChild(other)
  instance._textAreaEl = () => input
  instance._aiApprovalFocus = { trigger: input }
  const plugin = { call: async () => { btn.focus(); return true } }
  await instance._openApprovedFile(plugin, 'qa301-modal.sol')
  assert.equal(document.activeElement, btn)
})

test('QA301 afterClose falls back to chat input when trigger button is disabled', async () => {
  const self = host(); const input = chatInput()
  const sendBtn = document.createElement('button'); document.body.appendChild(sendBtn); sendBtn.focus()
  self._textAreaEl = () => input
  const pending = ask(self); const [first] = dialogs; surface(first).ok.focus()
  sendBtn.disabled = true
  first.options.onOk(); assert.equal(await pending, true)
  const editor = document.createElement('textarea'); editor.className = 'ace_text-input'; document.body.appendChild(editor); editor.focus()
  first.options.afterClose()
  assert.equal(document.activeElement, input)
})

test('QA323 every AI tool file open opts out of editor focus and _openApprovedFile propagates errors when requested', async () => {
  const chatFile = require.resolve('../../../libs/remix-code-reader/src/components/Chat/index.js')
  const src = fs.readFileSync(chatFile, 'utf8')
  const openCalls = [...src.matchAll(/plugin\.call\(\s*'fileManager'\s*,\s*'open'\s*,([^\n)]*)\)/g)]
  assert.ok(openCalls.length >= 2, 'expected direct fileManager.open calls in Chat/index.js')
  for (const match of openCalls) {
    assert.match(match[1], /\{\s*focus:\s*false\s*\}/, 'every AI fileManager.open call must pass { focus: false }: ' + match[0])
  }
  const Host = loadOpenApprovedFile()
  const instance = new Host()
  instance._textAreaEl = () => chatInput()
  const boom = new Error('open failed')
  await assert.rejects(() => instance._openApprovedFile({ call: async () => { throw boom } }, 'missing.sol', { throwOnError: true }), boom)
})
