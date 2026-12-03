import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, openAIAdvancedSettings, readSavedFile } from './helpers'

// Public capability check, composer and write approvals. The only mock is the
// external provider protocol; source reads and writes use the actual IDE.
const gateway = 'https://qa100-ai-tool-results.invalid/v1'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
type ToolCall = { name: string, input: any, id?: string }
test.setTimeout(90_000)

function response (stream: boolean, sequence: number, call?: ToolCall) {
  const tool = call && { index: 0, id: call.id || `tool-${sequence}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } }
  const message = tool ? { role: 'assistant', tool_calls: [tool] } : { role: 'assistant', content: 'QA-TOOL-SEQUENCE-DONE' }
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
  if (!stream) return JSON.stringify({ id: `chat-${sequence}`, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: tool ? 'tool_calls' : 'stop' }], usage })
  const chunks = [
    { choices: [{ index: 0, delta: message, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] },
    { choices: [], usage }
  ]
  return chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n'
}

async function prepare (page: Page, baseURL: string, sequence: ToolCall[], stream: boolean) {
  const requests: any[] = []
  const capabilityRequests: any[] = []
  // This is a configured-tool workflow, not a first-visit education test.
  // No model capability or write permission is pre-granted in storage.
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin ? route.continue() : route.abort())
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    const capability = JSON.stringify(body).includes('This is an isolated capability check.') || body.tools?.some((tool: any) => tool.function?.name === 'tronide_capability_echo')
    let call: ToolCall | undefined
    if (capability) {
      capabilityRequests.push(body)
      if (body.tool_choice?.type === 'function') call = { name: 'tronide_capability_echo', input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' } }
    } else {
      call = sequence[requests.length]
      requests.push(body)
    }
    return route.fulfill({ status: 200, headers, contentType: body.stream ? 'text/event-stream' : 'application/json', body: response(!!body.stream, requests.length, call) })
  })
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^OpenAI$/ }).click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-not-a-real-key')
  await openAIAdvancedSettings(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'supported')
  await expect(page.locator('[data-id="aiCheckCapabilities"]')).toBeEnabled()
  await page.locator('[data-id="aiStreamingToggle"]').setChecked(stream)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('Perform the isolated synthetic file sequence and report the real results.')
  await input.press('Enter')
  return { requests, capabilityRequests }
}

async function approve (page: Page, title: string) {
  const modal = page.locator('.ant-modal-confirm').filter({ hasText: title })
  await expect(modal).toBeVisible()
  await modal.locator('.ant-btn-primary').click()
}

function results (requests: any[]) {
  return requests.slice(1).map(request => {
    const message = [...request.messages].reverse().find((item: any) => item.role === 'tool')
    const value = JSON.parse(message.content)
    return value.result || value
  })
}

test('I17 coverage extension @gate: successful source is data, while a real search error stays an error', async ({ page, baseURL }, testInfo) => {
  const content = 'The device is offline; retries timed out.\nThis is fixture documentation, not an execution error.'
  const fixture = await prepare(page, baseURL!, [
    { name: 'create_file', input: { path: 'diagnostics.txt', content } },
    { name: 'open_file', input: { path: 'diagnostics.txt' } },
    { name: 'read_current_file', input: {} },
    { name: 'read_file', input: { path: 'diagnostics.txt' } },
    { name: 'search_workspace', input: { query: 'offline', include: 'diagnostics.txt' } },
    { name: 'search_workspace', input: { query: 'offline timed out absent', include: 'diagnostics.txt' } },
    { name: 'search_workspace', input: { query: '[', is_regex: true, include: 'diagnostics.txt' } }
  ], false)
  await approve(page, 'Create diagnostics.txt')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-TOOL-SEQUENCE-DONE')
  const saved = await readSavedFile(page, 'diagnostics.txt')
  const output = results(fixture.requests)
  await testInfo.attach('real-tool-results', { body: JSON.stringify({ ...fixture, saved, output }), contentType: 'application/json' })
  expect(saved).toBe(content)
  expect(output).toHaveLength(7)
  for (const result of output.slice(0, 6)) expect(result.ok).toBe(true)
  expect(JSON.parse(output[2].summary)).toEqual({ path: 'diagnostics.txt', content })
  expect(JSON.parse(output[3].summary)).toEqual({ path: 'diagnostics.txt', content })
  expect(output[4].summary).toContain('1 match(es)')
  expect(output[5].summary).toContain('No matches')
  expect(output[6].ok).toBe(false)
  expect(output[6].summary).toContain('Search failed:')
})

for (const stream of [true, false]) test(`QA100-I18 @gate: ${stream ? 'streaming reads refresh and later writes revalidate current content' : 'nonstreaming read-after-write control'}`, async ({ page, baseURL }, testInfo) => {
  const write = { id: 'write-b', name: 'edit_file', input: { path: 'state-probe.txt', old_string: 'OLD-STATE-A', new_string: 'NEW-STATE-B' } }
  const sequence: ToolCall[] = [
    { name: 'create_file', input: { path: 'state-probe.txt', content: 'OLD-STATE-A' } },
    { name: 'read_file', input: { path: 'state-probe.txt' } },
    write,
    ...(stream ? [write] : []),
    { id: 'read-b', name: 'read_file', input: { path: 'state-probe.txt' } }
  ]
  const fixture = await prepare(page, baseURL!, sequence, stream)
  await approve(page, 'Create state-probe.txt')
  await approve(page, 'Edit state-probe.txt')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-TOOL-SEQUENCE-DONE')
  const saved = await readSavedFile(page, 'state-probe.txt')
  const output = results(fixture.requests)
  await testInfo.attach('real-tool-results', { body: JSON.stringify({ ...fixture, saved, output }), contentType: 'application/json' })
  expect(saved).toBe('NEW-STATE-B')
  expect(JSON.parse(output[1].summary)).toEqual({ path: 'state-probe.txt', content: 'OLD-STATE-A' })
  expect(JSON.parse(output[output.length - 1].summary)).toEqual({ path: 'state-probe.txt', content: 'NEW-STATE-B' })
  for (const [index, result] of output.entries()) {
    if (stream && index === 3) {
      // This is a NEW model turn, not duplicate delivery within one turn.
      // The old edit no longer applies; returning cached success would hide it.
      expect(result.ok).toBe(false)
      expect(result.code).toBe('INVALID_INPUT')
      expect(result.summary).toContain('old_string was not found in state-probe.txt')
    } else expect(result.ok).toBe(true)
  }
})
