import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'

test.use({ video: 'off' })
const endpoint = 'http://127.0.0.1:19138/mcp'
test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.evaluate(() => {
    const input = document.querySelector('.textarea-wrapper textarea') as any
    const key = Object.keys(input).find(key => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'))!
    for (let fiber = input[key]; fiber; fiber = fiber.return) {
      if (typeof fiber.stateNode?.executeAiTool === 'function') {
        ;(window as any).__documentedToolChat = fiber.stateNode
        return
      }
    }
    throw new Error('Chat component not found')
  })
})

test('MCP browser transport reaches read-only tools and rejects writes before a request', async ({ page }) => {
  const methods: string[] = []
  await page.route(endpoint, route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    methods.push(body.method)
    if (body.method === 'notifications/initialized') {
      expect(body.id).toBeUndefined()
      return route.fulfill({ status: 202, headers, body: '' })
    }
    const result = body.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
      : body.method === 'tools/list' ? { tools: [{ name: 'search_tron_docs' }, { name: 'write_file' }] }
        : { content: [{ type: 'text', text: 'Synthetic documentation only' }] }
    return route.fulfill({ status: 200, headers, json: { jsonrpc: '2.0', id: body.id, result } })
  })
  const result = await page.evaluate(async url => {
    const chat = (window as any).__documentedToolChat
    // MCP loads on its first tool invocation, not when Chat mounts. This
    // component-boundary test must use that entry before inspecting the manager.
    await chat.executeAiTool('list_mcp_connections', {})
    const manager = chat._mcpConnectionManager
    manager.saveConnection({ id: 'qa-docs', name: 'Synthetic docs', serviceId: 'tron-docs', url })
    const read = await manager.callReadonlyTool('qa-docs', 'search_tron_docs', { query: 'synthetic' })
    const write = await manager.callReadonlyTool('qa-docs', 'write_file', {})
    return { read, write }
  }, endpoint)
  expect(result.read, JSON.stringify(result)).toMatchObject({ ok: true, dataSource: 'remote-untrusted' })
  expect(result.read.result.content[0].text).toBe('Synthetic documentation only')
  expect(result.write).toMatchObject({ ok: false, code: 'MCP_TOOL_BLOCKED' })
  expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call'])
})

test('Review returns a structured refusal without an approval or file write', async ({ page }) => {
  await page.locator('[data-id="aiReviewModeToggle"]').check()
  await expect(page.locator('[data-id="aiReviewModeStatus"]')).toContainText('Enabled:')
  const result = await page.evaluate(async () => {
    const chat = (window as any).__documentedToolChat
    const blocked = await chat.executeAiTool('create_file', { path: 'review-blocked.txt', content: 'must not exist' })
    const status = await chat.executeAiTool('get_review_mode', {})
    return { blocked, status, exists: await chat.props.plugin.call('fileManager', 'exists', 'review-blocked.txt') }
  })
  expect(result.blocked).toMatchObject({ ok: false, code: 'REVIEW_MODE', retryable: false })
  expect(result.blocked.summary).toContain('blocked before approval')
  expect(result.exists).toBe(false)
  expect(result.status.ok).not.toBe(false)
  await expect(page.locator('[data-id="ai-tool-approval-body"]')).toHaveCount(0)
  // Leaving Review waits for a durable acknowledgement; click exactly once.
  await page.locator('[data-id="aiReviewModeToggle"]').click()
  await expect(page.locator('[data-id="aiReviewModeToggle"]')).not.toBeChecked()
  await expect(page.locator('[data-id="aiReviewModeStatus"]')).toContainText('Disabled:')
})

test('MCP native fetch reports a network failure and recovers on a fresh probe', async ({ page }) => {
  let fail = true
  await page.route(endpoint, route => fail ? route.abort('failed') : route.fulfill({
    status: 200, headers: { 'access-control-allow-origin': '*' }, json: { tools: [{ name: 'search_tron_docs' }, { name: 'write_file' }] }
  }))
  await page.evaluate(async url => {
    const chat = (window as any).__documentedToolChat
    await chat.executeAiTool('list_mcp_connections', {})
    chat._mcpConnectionManager.saveConnection({ id: 'qa-docs', name: 'Synthetic docs', serviceId: 'tron-docs', url })
  }, endpoint)
  const probe = () => page.evaluate(() => (window as any).__documentedToolChat._mcpConnectionManager.probeConnection('qa-docs'))
  expect(await probe()).toMatchObject({ ok: false, code: 'MCP_NETWORK_ERROR' })
  fail = false
  expect(await probe()).toMatchObject({ ok: true, code: 'MCP_REACHABLE', health: { safeTools: ['search_tron_docs'], blockedTools: ['write_file'] } })
})
