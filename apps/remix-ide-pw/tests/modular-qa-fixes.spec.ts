import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, blockCompilerSources, ensureSidePanel, expandRunModule } from './helpers'
import { AI_GOLDEN_WORKFLOWS, createGoldenWorkflowResult } from '../../../libs/remix-code-reader/src/services/aiGoldenWorkflows'
import { getAITaskEntry } from '../../../libs/remix-code-reader/src/services/aiTaskEntries'

test.use({ video: 'off' })
async function setHistory (page: Page, records: unknown[]) {
  await page.evaluate(async history => {
    const input = document.querySelector('.textarea-wrapper textarea') as any
    let fiber = input[Object.keys(input).find(key => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'))!]
    while (fiber) {
      if (typeof fiber.stateNode?.executeAiTool === 'function') {
        await new Promise<void>(resolve => fiber.stateNode.setState({ aiTaskHistory: history, activeKey: [] }, resolve)); return
      }
      fiber = fiber.return
    }
    throw new Error('Chat component not ready')
  }, records)
}
test.beforeEach(async ({ page }) => { await blockCompilerSources(page) })

test('MCP native browser fetch performs health, initialize and tools/list', { tag: '@gate' }, async ({ page }) => {
  const url = 'https://qa-mcp-fixture.invalid/mcp'
  await page.addInitScript(url => localStorage.setItem('tronide.ai.mcp.connections.v1', JSON.stringify([{ id: 'qa-docs', name: 'QA docs', serviceId: 'tron-docs', url, allowedTools: ['search_tron_docs'], enabled: true }])), url)
  const methods: string[] = []
  await page.route(url, route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } })
    const body = route.request().postDataJSON()
    methods.push(body?.method || 'GET')
    if (body?.method === 'notifications/initialized') {
      expect(body.id).toBeUndefined()
      return route.fulfill({ status: 202, headers: { 'access-control-allow-origin': '*' }, body: '' })
    }
    const result = body?.method === 'initialize' ? { protocolVersion: '2025-06-18' } : { tools: [{ name: 'search_tron_docs' }, { name: 'write_contract' }] }
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body ? { jsonrpc: '2.0', id: body.id, result } : result) })
  })
  await gotoHome(page)
  const result = await page.evaluate(async () => {
    const input = document.querySelector('.textarea-wrapper textarea') as any
    let fiber = input[Object.keys(input).find(key => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'))!]
    while (fiber) {
      const chat = fiber.stateNode
      if (typeof chat?.executeAiTool === 'function') {
        // Load MCP through the tool boundary before this component-level probe.
        await chat.executeAiTool('list_mcp_connections', {})
        const manager = chat._mcpConnectionManager
        return { health: await manager.probeConnection('qa-docs'), listed: await manager.listTools('qa-docs') }
      }
      fiber = fiber.return
    }
    throw new Error('Chat component not ready')
  })
  expect(result.health, JSON.stringify({ result, methods })).toMatchObject({ ok: true }); expect(result.listed).toMatchObject({ ok: true })
  expect(result.listed.tools.map((tool: any) => tool.name)).toEqual(['search_tron_docs'])
  expect(methods).toEqual(['GET', 'initialize', 'notifications/initialized', 'tools/list'])
})

for (const theme of ['Dark', 'Light']) test(`AI task states retain AA text contrast in ${theme}`, { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(theme => localStorage.setItem('config-v0.8:.remix.config', JSON.stringify({ 'settings/theme': theme })), theme)
  await gotoHome(page)
  await setHistory(page, ['succeeded', 'waiting_for_user', 'failed', 'running', 'cancelled'].map((status, i) => ({ task: { taskId: 'contrast-' + i, goal: 'Status contrast', status, workspace: 'default_workspace' }, steps: [] })))
  await page.locator('[data-id="aiTaskHistoryToggle"]').click()
  const ratios = await page.locator('[data-task-status] > summary').evaluateAll(nodes => nodes.map(node => {
    const el = node.querySelector('span')!
    const parse = (color: string) => color.match(/[\d.]+/g)!.map(Number)
    let ancestor: Element | null = el; const colors: number[][] = []
    while (ancestor) { colors.push(parse(getComputedStyle(ancestor).backgroundColor)); ancestor = ancestor.parentElement }
    let bg = [255, 255, 255]
    for (const c of colors.reverse()) bg = bg.map((v, i) => c[i] * (c[3] ?? 1) + v * (1 - (c[3] ?? 1)))
    const lum = (c: number[]) => c.slice(0, 3).map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
    const a = lum(parse(getComputedStyle(el).color)); const b = lum(bg)
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
  }))
  expect(ratios).toHaveLength(5); ratios.forEach(ratio => expect(ratio).toBeGreaterThanOrEqual(4.5))
})

test('AI history filters older tasks, distinguishes reply completion and translates fixed workflow output', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  const records: any[] = Array.from({ length: 12 }, (_, i) => ({ task: { taskId: `qa-${i}`, goal: `qa-filter-${i}`, status: 'succeeded', workspace: i % 2 ? 'other' : 'default_workspace' }, steps: [] }))
  await setHistory(page, records)
  const timeline = page.locator('[data-id="aiTaskTimeline"]')
  await timeline.locator('summary').first().click()
  await timeline.locator('[data-id="aiTaskSearch"]').fill('qa-filter-0')
  await expect(timeline.locator('details')).toHaveCount(1)
  await expect(timeline.locator('details > summary')).toContainText('Reply finished')
  await timeline.locator('[data-id="aiTaskSearch"]').fill('')
  await timeline.locator('[data-id="aiTaskWorkspaceOnly"]').check()
  await timeline.locator('[data-id="aiTaskShowOlder"]').click()
  await expect(timeline.locator('details')).toHaveCount(6)
  await expect(timeline).not.toContainText('other')
  await timeline.locator('[data-id="aiTaskSearch"]').fill('not-present')
  await expect(timeline).toContainText('No tasks match these filters.')
  await timeline.locator('[data-id="aiTaskSearch"]').fill('')
  await timeline.locator('[data-id="aiTaskWorkspaceOnly"]').uncheck()
  await setHistory(page, AI_GOLDEN_WORKFLOWS.map(workflow => ({ task: { taskId: workflow.id, goal: getAITaskEntry(workflow.entryId)!.goal, entry: { entryId: workflow.entryId }, status: 'incomplete', workspace: 'default_workspace' }, workflowResult: createGoldenWorkflowResult({ workflowId: workflow.id }) })))
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await expect(timeline.locator('[data-id="aiTaskResultCard"]')).toHaveCount(4)
  const output = await timeline.textContent()
  expect(output).not.toMatch(/No ordered runtime evidence|Continue with|Understand and inspect|Compile one deployable/)
  expect(output).toContain('下一步：')
})

test('history downloads every filtered row as parseable JSON', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tronide.tron.transaction-history.v1', JSON.stringify(Array.from({ length: 60 }, (_, i) => ({ id: 'qa-export-' + i, provider: 'vm', networkId: 'vm', workspace: i === 59 ? 'other' : 'default_workspace', contractName: i === 58 ? 'Other' : 'Storage', status: 'success', createdAt: Date.now() - i, events: [] })))))
  await gotoHome(page); await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'transactionHistoryCard')
  const card = page.locator('[data-id="transactionHistoryCard"]')
  await card.locator('[data-id="transactionHistorySearch"]').fill('Storage')
  await card.locator('[data-id="transactionHistoryWorkspaceOnly"]').check()
  const download = page.waitForEvent('download')
  await card.locator('[data-id="transactionHistoryExport"]').click()
  const payload = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
  expect(payload.entries).toHaveLength(58)
  expect(payload.entries.every((entry: any) => entry.workspace === 'default_workspace' && entry.contractName === 'Storage')).toBe(true)
  expect(payload.networkId).toBe('vm')
})

test('HTTPS plugin form rejects HTTP immediately and leaves the entered URL unchanged', { tag: '@gate' }, async ({ page, baseURL }) => {
  test.skip(new URL(baseURL!).protocol !== 'https:', 'HTTPS-page policy; local HTTP behavior is covered by unit controls')
  let requests = 0
  await page.route('**127.0.0.1:19135/**', route => { requests++; return route.abort() })
  await gotoHome(page)
  await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentPluginManager"]')
  await page.locator('[data-id="pluginManagerComponentPluginSearchButton"]').click()
  await page.locator('#plugin-name').fill('qaHttpsValidation')
  await page.locator('#plugin-url').fill('http://127.0.0.1:19135/plugin')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('#local-plugin-form [role="alert"]')).toContainText('HTTPS local plugin URL')
  await expect(page.locator('#plugin-url')).toHaveValue('http://127.0.0.1:19135/plugin')
  await expect(page.locator('#plugin-url')).toBeFocused()
  expect(requests).toBe(0)
  await page.locator('#modal-footer-cancel').click()
})
