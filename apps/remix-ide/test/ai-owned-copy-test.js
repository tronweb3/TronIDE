/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js'); const source = fs.readFileSync(native, 'utf8')
const harness = new Module(native, module); harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')).replace('jsx: ts.JsxEmit.React }', 'jsx: ts.JsxEmit.React, esModuleInterop: true }') + '\nmodule.exports = {loadSource};', native)
const { loadSource } = harness.exports
const rootPath = path.resolve(__dirname, '../../..')
const load = (relative, stubs) => loadSource(path.join(rootPath, relative), stubs)
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils')
const i18n = require('../../../libs/remix-ui/i18n')
const i18nReact = load('libs/remix-ui/i18n/react.tsx')
const CodeHighlight = load('libs/remix-code-reader/src/components/common/CodeHighlight/index.js', {
  '../../Chat/MemoizedReactMarkdown': load('libs/remix-code-reader/src/components/Chat/MemoizedReactMarkdown/index.js'),
  '../../../../../remix-ui/i18n/react': i18nReact, 'highlight.js/styles/paraiso-light.css': {}, './index.scss': {}
}).default
const Other = load('libs/remix-code-reader/src/components/Chat/ChatItemsRender/OtherDialogueItemRender.js', {
  '../../../../../remix-ui/i18n/react': i18nReact, '../../common/CodeHighlight': CodeHighlight, '../../Chat/ChatSet': { aiModelName: {} },
  '../../../services/aiResponseErrors': load('libs/remix-code-reader/src/services/aiResponseErrors.js'),
  '../../../services/aiResponseNotices': load('libs/remix-code-reader/src/services/aiResponseNotices.js')
}).default
const Timeline = load('libs/remix-code-reader/src/components/Chat/AITaskTimeline/index.js', { '../../../../../remix-ui/i18n/react': i18nReact }).default
const Reminder = load('libs/remix-code-reader/src/components/Chat/ChatSetReminderItemRender/index.js', {
  '../../../../../remix-ui/i18n/react': i18nReact, './index.css': {},
  '../../common/IconComponent': load('libs/remix-code-reader/src/components/common/IconComponent/index.js')
}).default
const Me = load('libs/remix-code-reader/src/components/Chat/ChatItemsRender/MeDialogueItemRender.js', { '../../../../../remix-ui/i18n/react': i18nReact }).default
const missingKeyReminder = 'Open TRON IDE AI Assistant settings and add an API key (not required for local Ollama).'
require('../../../libs/remix-code-reader/src/locales/register.cjs')
const { formatChatHistory } = load('libs/remix-code-reader/src/components/Chat/ChatHistoryRecord/index.js', {
  '../../../../../remix-ui/i18n/react': i18nReact, './index.css': {},
  '../../common/IconComponent': load('libs/remix-code-reader/src/components/common/IconComponent/index.js'),
  '../../../services/aiResponseErrors': load('libs/remix-code-reader/src/services/aiResponseErrors.js'),
  '../../../services/aiResponseNotices': load('libs/remix-code-reader/src/services/aiResponseNotices.js')
})

test('chat export keeps plain prompt/model bytes and conversation boundaries unchanged', () => {
  const prompt = '  Explain this: \n\tcontract 中文 {}\n'
  const answer = '  New Chat / Stopped.\n```solidity\nstring constant value = "Copied";\n```\n'
  const content = formatChatHistory([
    { type: '0', text: prompt },
    { type: '1', text: answer, gptv: 'qa-model' },
    { type: '-1', newSession: '1', text: 'New Chat' }
  ])
  assert.equal(content, `Me: \n${prompt}\n\n\nqa-model: \n${answer}\n\n\n------------------------New Chat------------------------\n\n`)
})

test('chat export retains translated stopped, truncated and task outcomes without rewriting model text', () => {
  const { aiResponseNoticeMessage } = load('libs/remix-code-reader/src/services/aiResponseNotices.js')
  const original = 'partial code: string constant message = "Stopped.";\n'
  try {
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      i18n.setLocale(locale)
      for (const responseNoticeId of ['tokenLimit', 'toolTurnLimit', 'stopped']) {
        const exported = formatChatHistory([{ type: '1', gptv: 'qa-model', text: original, responseNoticeId }])
        assert.ok(exported.includes(original))
        assert.ok(exported.includes(i18n.t(aiResponseNoticeMessage(responseNoticeId))))
      }
      const outcome = 'Approved changes are complete. No further approval is needed.'
      const exported = formatChatHistory([{ type: '1', text: original, taskNoticeId: 'taskNotExecuted', toolOutcomeNotice: outcome }])
      assert.ok(exported.includes(i18n.t(aiResponseNoticeMessage('taskNotExecuted'))))
      assert.ok(exported.includes(i18n.t(outcome)))
      assert.ok(exported.includes(original))
    }
  } finally { i18n.setLocale('en') }
})

test('chat export translates only trusted error/reminder fields and ignores unknown notice IDs', () => {
  const { aiResponseErrorMessage } = load('libs/remix-code-reader/src/services/aiResponseErrors.js')
  const providerText = 'The provider returned no valid assistant message.'
  try {
    i18n.setLocale('zh-CN')
    const records = [
      { type: '1', gptv: 'qa-model', text: providerText, error: '1' },
      { type: '1', gptv: 'qa-model', text: 'technical fallback', error: '1', errorMessageId: 'invalidAssistantMessage' },
      { type: '1', gptv: 'qa-model', text: 'Kept', responseNoticeId: 'unrecognized-provider-marker' },
      { reminder: missingKeyReminder },
      { reminder: providerText },
      { loading: true },
      null
    ]
    const exported = formatChatHistory(records)
    assert.ok(exported.includes(`qa-model: \n${providerText}\n`))
    assert.ok(exported.includes(i18n.t(aiResponseErrorMessage('invalidAssistantMessage'))))
    assert.ok(exported.includes(i18n.t(missingKeyReminder)))
    assert.ok(exported.includes(`${providerText}\n\n\n`))
    assert.ok(!exported.includes('unrecognized-provider-marker'))
    assert.ok(!exported.includes('undefined'))
  } finally { i18n.setLocale('en') }
})

test('persisted missing-key system reminder follows locale changes without altering raw chat text', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  const persisted = JSON.parse(JSON.stringify({ reminder: missingKeyReminder }))
  let retries = 0
  try {
    await act(async () => ReactDOM.render(React.createElement(React.Fragment, null,
      React.createElement(Reminder, { ...persisted, toReAnswer: () => retries++ }),
      React.createElement(Me, { text: missingKeyReminder }),
      React.createElement(Other, { text: missingKeyReminder, loadingCompleted: true })
    ), root))
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      await act(async () => i18n.setLocale(locale))
      assert.equal(root.querySelector('.need-set-input-item').textContent, i18n.t(missingKeyReminder))
      assert.equal(root.querySelector('.me-dialogue-item .dialogue').textContent, missingKeyReminder)
      assert.equal(root.querySelector('.other-dialogue-item:not(.chat-set-reminder-item) .dialogue').textContent, missingKeyReminder)
    }
    assert.equal(root.querySelector('.re-submit').tagName, 'BUTTON')
    assert.equal(root.querySelector('.re-submit').type, 'button')
    assert.equal(root.querySelector('.re-submit').tabIndex, 0)
    await act(async () => root.querySelector('.re-submit').click())
    assert.equal(retries, 1)
    // A provider-owned reminder must stay raw even if it matches another UI key.
    await act(async () => ReactDOM.render(React.createElement(Reminder, { reminder: 'Copied' }), root))
    assert.equal(root.querySelector('.need-set-input-item').textContent, 'Copied')
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove(); i18n.setLocale('en') }
})

test('task history starts collapsed without removing older tasks, continuation or exports', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  const history = Array.from({ length: 12 }, (_, index) => ({ task: { taskId: 'task-' + index, goal: 'Task ' + index, status: 'failed' } }))
  const continued = []; const exported = []
  try {
    await act(async () => ReactDOM.render(React.createElement(Timeline, { history, onContinue: record => continued.push(record), onExport: (...args) => exported.push(args) }), root))
    const timeline = root.querySelector('[data-id="aiTaskTimeline"]')
    assert.equal(timeline.tagName, 'DETAILS')
    assert.equal(timeline.open, false)
    await act(async () => root.querySelector('[data-id="aiTaskHistoryToggle"]').click())
    assert.equal(timeline.open, true)
    for (const count of [10, 12]) {
      await act(async () => root.querySelector('[data-id="aiTaskShowOlder"]').click())
      assert.equal(timeline.querySelectorAll('details').length, count)
    }
    assert.equal(root.querySelector('[data-id="aiTaskShowOlder"]'), null)
    const oldest = timeline.querySelector('details:last-of-type')
    await act(async () => oldest.querySelector('summary').click())
    await act(async () => oldest.querySelector('[data-id="aiTaskContinue"]').click())
    await act(async () => oldest.querySelector('[data-id="aiTaskExportJson"]').click())
    assert.equal(continued[0].task.taskId, 'task-0')
    assert.equal(exported[0][0].task.taskId, 'task-0')
    assert.equal(exported[0][1], 'json')
    await act(async () => root.querySelector('[data-id="aiTaskHistoryToggle"]').click())
    assert.equal(timeline.open, false)
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
})

test('R3-05: persisted status and owned Markdown controls track locale, without translating model code', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  let deny = false; const copiedBytes = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { if (deny) throw new Error('QA denial'); copiedBytes.push(text) } } })
  const code = 'string constant value = "Stopped. Copy code";\n'
  const text = '```solidity\n' + code + '```\n\n| Key | Value |\n| --- | --- |\n| A | B |\n\n[Docs](https://example.com/)'
  const persisted = JSON.parse(JSON.stringify({ text, responseNoticeId: 'stopped', chatKey: 1 }))
  try {
    await act(async () => ReactDOM.render(React.createElement(Other, persisted), root))
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      await act(async () => i18n.setLocale(locale))
      const button = root.querySelector('button'); const status = root.querySelector('.ai-code-actions [role=status]')
      assert.equal(button.textContent, i18n.t('Copy code'))
      assert.equal(button.getAttribute('aria-label'), i18n.t('Copy code'))
      assert.equal(root.querySelector('.ai-markdown-table').getAttribute('aria-label'), i18n.t('AI response table'))
      assert.equal(root.querySelector('a').title, i18n.t('Open in a new tab'))
      assert.equal(root.querySelector('.ai-response-notice').textContent, i18n.t('⏹ Stopped.'))
      deny = false; await act(async () => button.click()); assert.equal(status.textContent, i18n.t('Copied'))
      deny = true; await act(async () => button.click()); assert.equal(status.textContent, i18n.t('Copy failed — select the code to copy it.'))
      assert.equal(root.querySelector('pre').textContent, code)
    }
    assert.deepEqual(copiedBytes, [code, code, code])
    await act(async () => ReactDOM.render(React.createElement(Other, { ...persisted, responseNoticeId: 'tokenLimit' }), root))
    assert.match(root.querySelector('.ai-response-notice').textContent, /輸出上限/)
    await act(async () => ReactDOM.render(React.createElement(Other, { ...persisted, responseNoticeId: 'untrusted-provider-string' }), root))
    assert.equal(root.querySelector('.ai-response-notice'), null)
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove(); i18n.setLocale('en') }
})

test('R3-05: stopping before a response emits only a structured marker, not model text', async () => {
  const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
  const controller = new AbortController(); controller.abort()
  const text = []; const notices = []
  const result = await useStream({ setStreamData: value => text.push(value), setResponseNotice: value => notices.push(value) }).fetchStreamData({ signal: controller.signal })
  assert.equal(result.status, 'cancelled'); assert.deepEqual(text, []); assert.deepEqual(notices, ['stopped'])
})

test('built-in workflow history translates owned steps and next actions but preserves tool output', async () => {
  require('../../../libs/remix-code-reader/src/locales/register.cjs')
  const { AI_GOLDEN_WORKFLOWS, createGoldenWorkflowResult } = require('../../../libs/remix-code-reader/src/services/aiGoldenWorkflows.js')
  const { getAITaskEntry } = require('../../../libs/remix-code-reader/src/services/aiTaskEntries.js')
  const history = AI_GOLDEN_WORKFLOWS.map(workflow => {
    const entry = getAITaskEntry(workflow.entryId)
    return { task: { taskId: workflow.id, goal: entry.goal, entry: { entryId: entry.id }, status: 'succeeded' }, workflowResult: createGoldenWorkflowResult({ workflowId: workflow.id }) }
  })
  const root = document.createElement('div'); document.body.appendChild(root)
  try {
    await act(async () => ReactDOM.render(React.createElement(Timeline, { history: JSON.parse(JSON.stringify(history)) }), root))
    for (const locale of ['zh-CN', 'zh-TW']) {
      await act(async () => i18n.setLocale(locale))
      for (const workflow of AI_GOLDEN_WORKFLOWS) {
        const card = root.querySelector(`[data-workflow-id="${workflow.id}"]`)
        assert.match(card.textContent, /0\/\d/)
        assert.doesNotMatch(card.textContent, /No ordered runtime evidence|Continue with|missing|Understand and inspect|Compile one deployable/)
        for (const phase of workflow.phases) assert.notEqual(i18n.t(phase.title), phase.title)
      }
    }
    const external = 'Run focused tests <user supplied output>'
    const record = JSON.parse(JSON.stringify(history[0])); record.task.goal = 'Run focused tests'
    record.workflowResult.evidence[0].summary = external; record.workflowResult.evidence[0].toolName = 'read_file'
    await act(async () => ReactDOM.render(React.createElement(Timeline, { history: [record] }), root))
    assert.ok(root.textContent.includes(external))
    assert.ok(root.querySelector('details details summary').textContent.includes('Run focused tests'))
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove(); i18n.setLocale('en') }
})

test('a finished model reply is not labelled a completed user task', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  const record = { task: { taskId: 'reply', status: 'succeeded', goal: 'Create a file' }, steps: [{ stepId: 'blocked', toolName: 'create_file', status: 'failed', result: { summary: 'INVALID_INPUT' } }] }
  try {
    await act(async () => ReactDOM.render(React.createElement(Timeline, { history: [record] }), root))
    assert.match(root.querySelector('details details summary').textContent, /Reply finished/)
    assert.doesNotMatch(root.querySelector('details details summary').textContent, /Succeeded/)
    assert.match(root.querySelector('li').textContent, /Failed.*INVALID_INPUT/)
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
})

test('history search and workspace filter include older tasks without changing persisted records', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  const history = Array.from({ length: 12 }, (_, i) => ({ task: { taskId: `find-${i}`, goal: `Goal ${i}`, workspace: i % 2 ? 'other' : 'current', status: 'succeeded' }, steps: [{ stepId: 'read', toolName: i === 0 ? 'read_file' : 'compile_contract', status: 'succeeded' }] }))
  const before = JSON.stringify(history)
  const { Simulate } = require('react-dom/test-utils')
  try {
    await act(async () => ReactDOM.render(React.createElement(Timeline, { history, currentWorkspace: 'current' }), root))
    const search = root.querySelector('[data-id="aiTaskSearch"]')
    await act(async () => Simulate.change(search, { target: { value: 'read_file' } }))
    assert.equal(root.querySelectorAll('details details').length, 1)
    assert.match(root.querySelector('details details summary').textContent, /Goal 0/)
    await act(async () => Simulate.change(search, { target: { value: '' } }))
    const checkbox = root.querySelector('[data-id="aiTaskWorkspaceOnly"]')
    await act(async () => Simulate.change(checkbox, { target: { checked: true } }))
    await act(async () => root.querySelector('[data-id="aiTaskShowOlder"]').click())
    assert.equal(root.querySelectorAll('details details').length, 6)
    assert.doesNotMatch(root.textContent, /other/)
    await act(async () => ReactDOM.render(React.createElement(Timeline, { history, currentWorkspace: 'empty' }), root))
    assert.equal(root.querySelectorAll('details details').length, 0)
    assert.match(root.textContent, /No tasks match/)
    assert.equal(JSON.stringify(history), before)
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
})

test('AI Markdown images retain descriptions as explicit links without automatic image loads', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  try {
    const text = '![Diagram](https://qa-image.invalid/diagram?source=synthetic)\n\n![Local diagram](/assets/img/aiAssistant.png)\n\n![No link]()'
    await act(async () => ReactDOM.render(React.createElement(CodeHighlight, { text, index: 'images', isLastChat: true }), root))
    assert.equal(root.querySelectorAll('img').length, 0)
    assert.ok(root.textContent.includes('Diagram'))
    const remote = root.querySelector('a[href="https://qa-image.invalid/diagram?source=synthetic"]')
    assert.equal(remote.textContent, 'Diagram')
    assert.equal(remote.target, '_blank')
    assert.equal(remote.rel, 'noopener noreferrer')
    assert.equal(root.querySelector('a[href="/assets/img/aiAssistant.png"]').textContent, 'Local diagram')
    assert.ok(root.textContent.includes('No link'))
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
})

test('AI image descriptions never turn unsafe image protocols into navigable links', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  try {
    const text = [
      '![Script](javascript:alert%281%29)',
      '![Data](data:image/svg+xml;base64,PHN2Zy8+)',
      '![File](file:///tmp/qa.txt)',
      '![Mail](mailto:qa@example.invalid)',
      '![Blob](blob:https://qa.example.invalid/123)',
      '![Empty]()'
    ].join('\n\n')
    await act(async () => ReactDOM.render(React.createElement(CodeHighlight, { text, index: 'unsafe-images' }), root))
    assert.equal(root.querySelectorAll('img, a[href]').length, 0)
    for (const description of ['Script', 'Data', 'File', 'Mail', 'Blob', 'Empty']) assert.ok(root.textContent.includes(description))
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
})

test('linked AI image descriptions retain the outer link destination without nested anchors', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  try {
    const text = '[![Docs](https://qa-image.invalid/badge.svg)](https://qa-docs.invalid/)'
    await act(async () => ReactDOM.render(React.createElement(CodeHighlight, { text, index: 'linked-images' }), root))
    const description = Array.from(root.querySelectorAll('a')).find(link => link.textContent === 'Docs' && !link.querySelector('a'))
    assert.equal(description.getAttribute('href'), 'https://qa-docs.invalid/')
    assert.equal(root.querySelectorAll('a').length, 1)
    assert.equal(root.querySelectorAll('img, a a').length, 0)
    assert.equal(description.target, '_blank')
    assert.equal(description.rel, 'noopener noreferrer')
    for (const destination of ['javascript:alert%281%29', '']) {
      await act(async () => ReactDOM.render(React.createElement(CodeHighlight, { text: `[![Blocked docs](https://qa-image.invalid/badge.svg)](${destination})`, index: 'blocked-linked-images' }), root))
      assert.equal(root.querySelectorAll('img, a[href]').length, 0)
      assert.equal(root.textContent, 'Blocked docs')
    }
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
})
