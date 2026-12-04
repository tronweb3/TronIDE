import { verifySyntheticToolCapabilities } from './ai-capability-helpers'
import { test, expect, Page, TestInfo } from '@playwright/test'
import fs from 'node:fs/promises'
import { blockCompilerSources, dismissAnalyticsConsent } from './helpers'

// Actual deployed/local application UI produces a real browser download. Only
// the provider is synthetic; no private Chat state or paid inference is used.
const gateway = 'https://qa-chat-export.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
const reply = (text: string, stopReason = 'end_turn') => ({
  id: 'qa-history', type: 'message', role: 'assistant', model: 'qa-model',
  content: [{ type: 'text', text }], stop_reason: stopReason,
  usage: { input_tokens: 1, output_tokens: 1 }
})

async function prepare (page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30_000 })
  await dismissAnalyticsConsent(page)
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-export-only')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
}
async function send (page: Page, text: string) {
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill(text)
  await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
  await input.press('Enter')
}
async function downloadHistory (page: Page, info: TestInfo, name: string) {
  await page.getByTestId('chat-history-oper-trigger').click()
  const downloading = page.waitForEvent('download')
  await page.getByRole('menuitem').filter({ hasText: /Download chat history|下载聊天历史|下載聊天歷史/ }).click()
  const download = await downloading
  expect(download.suggestedFilename()).toMatch(/^TRONIDEAI_Assistant_History_\d{8}\.txt$/)
  await download.saveAs(info.outputPath(name))
  return fs.readFile(info.outputPath(name), 'utf8')
}

test.beforeEach(async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  const origin = new URL(baseURL!).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
})

for (const locale of ['en', 'zh-CN']) test(`chat export retains plain text and output-limit status (${locale})`, { tag: '@gate' }, async ({ page }, info) => {
  let requests = 0
  const original = '  MODEL-RAW-中文\n```solidity\nstring constant value = "Stopped. New Chat";\n```\n'
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(reply(++requests === 1 ? original : 'PARTIAL-RAW\n', requests === 1 ? 'end_turn' : 'max_tokens')) })
  })
  await prepare(page)
  const prompt = '  Preserve this question and its spaces.  '
  await send(page, prompt)
  await expect(page.locator('.chat-content-wrapper')).toContainText('MODEL-RAW-中文')
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  const normal = await downloadHistory(page, info, 'normal-history.txt')
  expect(normal).toContain(`Me: \n${prompt}\n\n\n`)
  expect(normal).toContain(original)
  expect(normal).not.toContain('output limit')
  expect(normal).not.toContain('⏹ Stopped.')

  await send(page, 'Produce a bounded response')
  await expect(page.locator('.ai-response-notice')).toContainText('output limit')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
  const notice = await page.locator('.ai-response-notice').innerText()
  if (locale === 'zh-CN') expect(notice).toContain('输出上限')
  const limited = await downloadHistory(page, info, 'limited-history.txt')
  expect(limited).toContain(original)
  expect(limited).toContain('PARTIAL-RAW\n')
  expect(limited).toContain(notice)
  expect(requests).toBe(2)
})

test('chat export preserves Stop before the first response instead of an empty answer', { tag: '@gate' }, async ({ page }, info) => {
  let requests = 0
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests++
    await held
    await route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(reply('LATE-ANSWER-MUST-NOT-APPEAR')) }).catch(() => {})
  })
  try {
    await prepare(page)
    await send(page, 'Stop this synthetic request')
    await expect.poll(() => requests).toBe(1)
    await page.locator('[data-id="aiStopButton"]').click()
    await expect(page.locator('.ai-response-notice')).toHaveText('⏹ Stopped.')
    const content = await downloadHistory(page, info, 'stopped-history.txt')
    expect(content).toContain('Stop this synthetic request')
    expect(content).toContain('⏹ Stopped.')
    expect(content).not.toContain('LATE-ANSWER-MUST-NOT-APPEAR')
  } finally { release() }
})

test('chat export retains the not-executed outcome of a real guided task', { tag: '@gate' }, async ({ page }, info) => {
  await page.route(gateway + '/**', route => route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(reply('MODEL-TASK-ANSWER', 'max_tokens')) }))
  await prepare(page)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await verifySyntheticToolCapabilities(page, gateway)
  await page.locator('[data-id="landingAiTaskCodeTest"]').click()
  const outcome = page.locator('[data-id="aiTaskOutcome"]')
  await expect(outcome).toContainText('[MODEL_DID_NOT_CALL_TOOL]')
  const content = await downloadHistory(page, info, 'not-executed-history.txt')
  expect(content).toContain('MODEL-TASK-ANSWER')
  expect(content).toContain(await outcome.innerText())
  expect(content).toContain('output limit')
})
