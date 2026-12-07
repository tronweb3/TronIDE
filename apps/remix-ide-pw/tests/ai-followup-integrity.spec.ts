import { test, expect, Page } from '@playwright/test'
import { gotoHome, createFile, setEditorText, getEditorText, blockCompilerSources, dismissAnalyticsConsent } from './helpers'

const gateway = 'https://qa-ai.example'
const messagesEndpoint = `${gateway}/v1/messages`
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
const partial = 'contract Audit { uint256'
const notices = {
  en: 'The response reached the output limit',
  'zh-CN': '回复已达到输出上限',
  'zh-TW': '回覆已達輸出上限'
}
const message = (content: unknown, stop = 'end_turn') => ({ id: 'qa-message', type: 'message', role: 'assistant', model: 'qa-model', content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 2 } })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await blockCompilerSources(page)
})
async function configure (page: Page, stream = false, actions = false, vendor = 'Bank of AI') {
  await gotoHome(page)
  if (vendor !== 'Bank of AI') {
    await page.locator('[data-id="aiModelVendorSelect"]').click()
    await page.locator('.ant-select-item-option').filter({ hasText: new RegExp(`^${vendor}$`) }).click()
  }
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').setChecked(actions, { force: true })
  await page.locator('[data-id="aiStreamingToggle"]').setChecked(stream, { force: true })
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-not-a-credential')
}
async function send (page: Page) {
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('Synthetic QA: produce a short answer')
  await input.press('Enter')
}
async function inline (page: Page) {
  await page.evaluate(() => {
    const editor = (document.getElementById('input') as any).editor
    editor.moveCursorTo(2, 6)
    editor.commands.exec('aiInlineRequest', editor)
  })
}

test('R3-01: actual editor drops OpenAI refusals and still inserts ordinary completions', { tag: '@gate' }, async ({ page }) => {
  let refused = true; let requests = 0
  await page.route(`${gateway}/chat/completions`, route => {
    requests++
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: refused ? { role: 'assistant', content: null, refusal: 'I cannot assist with that request.' } : { role: 'assistant', content: 'uint256 answer = 42;' } }] }) })
  })
  await configure(page, false, false, 'OpenAI-compatible')
  await createFile(page, 'qa-inline-refusal.sol')
  const source = 'pragma solidity ^0.8.6;\ncontract Audit {\n  // add an answer variable\n}'
  await setEditorText(page, source)
  await inline(page)
  await expect.poll(() => requests).toBe(1)
  await expect(page.locator('[data-shared="tooltipPopup"]')).toContainText('AI returned no code')
  expect(await getEditorText(page)).toBe(source)
  refused = false; await inline(page)
  await expect.poll(() => getEditorText(page)).toContain('uint256 answer = 42;')
  expect(await getEditorText(page)).not.toContain('I cannot assist')
})

test('R3-02: typing while an actual inline response is pending keeps the newer source', { tag: '@gate' }, async ({ page }) => {
  let release = () => {}; let requested = false
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(messagesEndpoint, async route => {
    requested = true; await held
    await route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(message([{ type: 'text', text: 'uint256 stale = 42;' }])) })
  })
  await configure(page)
  await createFile(page, 'qa-inline-race.sol')
  const source = 'pragma solidity ^0.8.6;\ncontract Audit {\n  // add an answer variable\n}'
  await setEditorText(page, source)
  await inline(page)
  try {
    await expect.poll(() => requested).toBe(true)
    // This is an asynchronous buffer-integrity test, not a platform keyboard
    // shortcut test. Insert through the actual Ace session on every platform.
    await page.evaluate(() => (document.getElementById('input') as any).editor.session.insert({ row: 0, column: 0 }, '// QA newer edit\n'))
    const newer = await getEditorText(page)
    expect(newer).toContain('QA newer edit')
    release()
    await expect(page.locator('[data-shared="tooltipPopup"]')).toContainText('Your edits were kept')
    expect(await getEditorText(page)).toBe(newer)
  } finally { release() }
})

for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) for (const stream of [false, true]) test(`R3-03/05: localized token-limit notice remains separate and persists (${locale}, stream=${stream})`, { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(value => localStorage.setItem('tronide.locale', value), locale)
  let requests = 0
  await page.route(messagesEndpoint, route => {
    requests++
    const chunks = [
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: partial } },
      { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'max_tokens' } }, { type: 'message_stop' }
    ]
    return route.fulfill({ status: 200, headers: cors, contentType: stream ? 'text/event-stream' : 'application/json', body: stream ? chunks.map(value => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`).join('') : JSON.stringify(message([{ type: 'text', text: partial }], 'max_tokens')) })
  })
  await configure(page, stream)
  await send(page)
  await expect(page.locator('.ai-response-notice')).toContainText(notices[locale])
  await expect(page.locator('.code-highlight-wrap').last()).toHaveText(partial)
  await expect(page.locator('.other-dialogue-item.error-item')).toHaveCount(0)
  expect(requests).toBe(1)
  await page.reload({ waitUntil: 'domcontentloaded' }); await dismissAnalyticsConsent(page)
  const settingsHeader = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await settingsHeader.getAttribute('aria-expanded') === 'true') await settingsHeader.click()
  await page.locator('[data-id="aiToggleEarlierConversations"]').click()
  await expect(page.locator('.ai-response-notice')).toContainText(notices[locale])
  await expect(page.locator('.code-highlight-wrap').last()).toHaveText(partial)
  expect(requests).toBe(1)
})

test('R3-03: a truncated tool response is not a succeeded task and does not execute the partial tool call', { tag: '@gate' }, async ({ page }) => {
  let requests = 0
  await page.route(messagesEndpoint, route => {
    requests++
    const blocks = requests === 1 ? [{ type: 'tool_use', id: 'qa-list', name: 'list_files', input: {} }] : [
      { type: 'text', text: partial }, { type: 'tool_use', id: 'qa-partial', name: 'create_file', input: { path: 'MUST-NOT-EXIST.sol', content: 'contract Bad {}' } }
    ]
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(message(blocks, requests === 1 ? 'tool_use' : 'max_tokens')) })
  })
  await configure(page, false, true); await send(page)
  await expect(page.locator('.ai-response-notice')).toContainText(notices.en)
  await expect(page.locator('[data-id="aiTaskTimeline"]')).toContainText('Waiting for input')
  expect(requests).toBe(2)
  await expect(page.locator('[data-id="aiTaskTimeline"]')).not.toContainText('create_file')
})

test('R3-05: response copy/table/link labels and stopped status use the interface language', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tronide.locale', 'zh-CN'))
  const text = '```solidity\nstring constant text = "Stopped. Copy code";\n```\n\n| Key | Value |\n| --- | --- |\n| A | B |\n\n[Docs](https://example.com/)'
  await page.route(messagesEndpoint, route => route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(message([{ type: 'text', text }])) }))
  await configure(page); await send(page)
  const copy = page.getByRole('button', { name: '复制代码', exact: true })
  await expect(copy).toBeVisible()
  await expect(page.getByRole('region', { name: 'AI 回复表格' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Docs', exact: true })).toHaveAttribute('title', '在新标签页中打开')
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('QA clipboard denied') } } }))
  await copy.click()
  await expect(page.locator('.ai-code-actions [role="status"]')).toHaveText('复制失败，请选中代码后复制。')
  await expect(page.locator('.ai-code-block pre')).toContainText('Stopped. Copy code')
  await page.route(messagesEndpoint, route => route.abort('aborted'))
  // Exercise a real cancel through the Chat component's Stop button before
  // provider response; no English sentinel is appended to provider content.
  let release = () => {}; let requested = false
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(messagesEndpoint, async route => { requested = true; await held; await route.abort().catch(() => {}) })
  try {
    await send(page); await expect.poll(() => requested).toBe(true)
    await page.locator('.textarea-wrapper textarea').press('Escape')
    await expect(page.locator('.ai-response-notice')).toHaveText('⏹ 已停止。')
  } finally { release() }
})
