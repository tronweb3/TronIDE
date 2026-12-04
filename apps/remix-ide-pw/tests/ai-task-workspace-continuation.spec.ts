import { test, expect, Page, TestInfo } from '@playwright/test'
import fs from 'node:fs/promises'
import { openAIAdvancedSettings, ensureFilePanel } from './helpers'
const captured = new Map<string, any>()
test.afterEach(async ({ page }, info) => {
  const state = captured.get(info.testId)
  if (state) {
    state.pageUrl = page.url()
    await writeEvidence(info, state)
    captured.delete(info.testId)
  }
})

// Public application UI with synthetic model HTTP only. No private Chat
// state, paid API, real credentials, wallet or remote writes are used.
test.beforeEach(async ({ page, baseURL }) => {
  test.setTimeout(120000)
  const origin = new URL(baseURL!).origin
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.routeWebSocket('**/*', (ws) => ws.close())
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  )
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io|\/assets\/js\/soljson\.js/, (route) =>
    route.abort()
  )
})
test.use({ video: 'off' })
const gateway = 'https://qa-continuation-ai.invalid'
const headers = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-expose-headers': 'mcp-session-id'
}
const answer = (content: any[], stop = 'end_turn') => ({
  id: 'qa-public',
  type: 'message',
  role: 'assistant',
  model: 'qa-model',
  content,
  stop_reason: stop,
  usage: { input_tokens: 1, output_tokens: 1 }
})
async function ready (page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30000 })
  const banner = page.locator('[data-id="usageAnalyticsConsent"]')
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'No thanks', exact: true }).click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-continuation-only')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
}
async function fixture (page: Page) {
  const state: any = {
    turn: 0,
    pending: null,
    results: [],
    modelRequests: [],
    mcp: [],
    holdHealth: false,
    healthStarted: false,
    strict: true,
    initialized: new Set(),
    holdInitialize: false,
    initializeStarted: false,
    releaseInitialize: () => {},
    releaseHealth: () => {}
  }
  let releaseReply = () => {}
  const heldReply = new Promise<void>((resolve) => { releaseReply = resolve })
  state.releaseReply = () => releaseReply()
  await page.route(gateway + '/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    state.modelRequests.push(body)
    let content: any[] = [{ type: 'text', text: 'FLOW-DONE-' + state.turn }]
    let stop = 'end_turn'
    if (state.pending) {
      content = [{ type: 'tool_use', id: 'tool-' + state.turn, name: state.pending.name, input: state.pending.input }]
      stop = 'tool_use'
      state.pending = null
      if (state.holdReply) { state.replyStarted = true; await heldReply }
    } else {
      const m = body.messages.at(-1)
      const r = Array.isArray(m.content) ? m.content.find((x: any) => x.type === 'tool_result') : null
      if (r) state.results.push({ turn: state.turn, content: r.content })
    }
    return route.fulfill({
      status: 200,
      headers,
      contentType: 'application/json',
      body: JSON.stringify(answer(content, stop))
    })
  })
  await ready(page)
  captured.set(test.info().testId, state)
  // Public capability probe: synthetic model completes the real echo protocol.
  // This is the documented R1 gate; do not seed private capability state.
  const probe = async (route: any) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    state.modelRequests.push({ capability: true, body })
    const echo =
      body.tools?.some((t: any) => t.name === 'tronide_capability_echo') &&
      !body.messages?.some((m: any) => m.content?.some?.((x: any) => x.type === 'tool_result'))
    const msg = answer(
      echo
        ? [
          {
            type: 'tool_use',
            id: 'echo',
            name: 'tronide_capability_echo',
            input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' }
          }
        ]
        : [{ type: 'text', text: 'QA-CAPABILITY-OK' }],
      echo ? 'tool_use' : 'end_turn'
    )
    const events = [
      { type: 'message_start', message: { ...msg, content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'QA-CAPABILITY-OK' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' }
    ]
    return route.fulfill({
      status: 200,
      headers,
      contentType: body.stream ? 'text/event-stream' : 'application/json',
      body: body.stream
        ? events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
        : JSON.stringify(msg)
    })
  }
  await page.route(gateway + '/**', probe)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await openAIAdvancedSettings(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'supported')
  await page.unroute(gateway + '/**', probe)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  const begin = async (name: string, input: any) => {
    state.turn++
    state.pending = { name, input }
    const box = page.locator('.textarea-wrapper textarea')
    await box.fill('Synthetic workspace task ' + name + ' step ' + state.turn)
    await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
    await box.press('Enter')
  }
  const finish = async () => {
    await expect(page.locator('.chat-content-wrapper')).toContainText('FLOW-DONE-' + state.turn)
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    return state.results.findLast((x: any) => x.turn === state.turn)?.content
  }
  const tool = async (name: string, input: any) => {
    await begin(name, input)
    return finish()
  }
  return { state, begin, finish, tool }
}
async function writeEvidence (info: TestInfo, state: any) {
  await fs.writeFile(
    info.outputPath('observations.json'),
    JSON.stringify({ mcp: state.mcp, results: state.results, modelRequests: state.modelRequests }, null, 2)
  )
}

async function taskExport (page:Page, info:TestInfo, name:string) {
  const timeline = page.locator('[data-id="aiTaskTimeline"]'); if (await timeline.getAttribute('open') === null) await timeline.locator('[data-id="aiTaskHistoryToggle"]').click()
  const latest = timeline.locator('[data-task-status]').first(); if (await latest.getAttribute('open') === null) await latest.locator(':scope > summary').click()
  const download = page.waitForEvent('download'); await latest.locator('[data-id="aiTaskExportJson"]').click(); await (await download).saveAs(info.outputPath(name + '.json'))
  return { data: JSON.parse(await fs.readFile(info.outputPath(name + '.json'), 'utf8')), text: await latest.innerText(), latest, timeline }
}
async function createB (page: Page) {
  const name = 'qa-task-workspace-b'
  await page.locator('.homeIcon[role="button"]').click()
  await page.getByRole('button', { name: 'New workspace', exact: true }).click()
  await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill(name)
  await page.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'marker.txt', mimeType: 'text/plain', buffer: Buffer.from('ONLY-WORKSPACE-B') })
  await expect(page.getByRole('treeitem', { name: 'marker.txt', exact: true })).toBeVisible()
  return name
}
const notice = 'Switch back to workspace "default_workspace" to continue this task, or choose New chat to start here. No action was performed.'
for (const stage of ['before Continue', 'before Send', 'before tool']) {
  test(`Continued task stays in A when workspace changes ${stage}`, { tag: '@gate' }, async ({ page }, info) => {
    const f = await fixture(page)
    // Same-workspace continuation is a real positive control in every case.
    await f.tool('read_file', { path: 'qa-missing.txt' })
    let card = await taskExport(page, info, 'before-normal')
    await card.latest.locator('[data-id="aiTaskContinue"]').click()
    await card.timeline.locator('[data-id="aiTaskHistoryToggle"]').click()
    expect(JSON.parse(await f.tool('list_files', {})).result.ok).toBe(true)
    card = await taskExport(page, info, 'normal-same-workspace')
    expect(card.data.environment.workspace).toBe('default_workspace')
    await card.timeline.locator('[data-id="aiTaskHistoryToggle"]').click()

    await f.tool('read_file', { path: 'qa-missing-again.txt' })
    card = await taskExport(page, info, 'original-task')
    const original = card.data
    if (stage !== 'before Continue') await card.latest.locator('[data-id="aiTaskContinue"]').click()
    await card.timeline.locator('[data-id="aiTaskHistoryToggle"]').click()
    const requestsBefore = f.state.modelRequests.length
    if (stage === 'before tool') {
      f.state.holdReply = true
      await f.begin('read_file', { path: 'marker.txt' })
      await expect.poll(() => f.state.replyStarted).toBe(true)
    }
    const bName = await createB(page)
    if (stage === 'before Continue') {
      card = await taskExport(page, info, 'before-rejected-continue')
      await card.latest.locator('[data-id="aiTaskContinue"]').click()
      await card.timeline.locator('[data-id="aiTaskHistoryToggle"]').click()
    } else if (stage === 'before Send') {
      await f.begin('read_file', { path: 'marker.txt' })
    } else {
      f.state.holdReply = false
      f.state.releaseReply()
    }
    // Workspace activation already emits a public review-context change and
    // cancels an in-flight model request before the late tool reply can run.
    // The two idle Continue/Send boundaries instead show the new scope notice.
    await expect(page.locator('#chat-wrapper-id')).toContainText(stage === 'before tool' ? 'Stopped.' : notice)
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    expect(f.state.modelRequests.length).toBe(requestsBefore + (stage === 'before tool' ? 1 : 0))
    expect(JSON.stringify(f.state.results)).not.toContain('ONLY-WORKSPACE-B')
    card = await taskExport(page, info, 'rejected-task')
    expect(card.data.task.taskId).toBe(original.task.taskId)
    expect(card.data.environment.workspace).toBe('default_workspace')
    expect(card.data.steps).toEqual(original.steps)
    if (stage === 'before tool') expect(card.data.task.status).toBe('cancelled')
    await card.timeline.locator('[data-id="aiTaskHistoryToggle"]').click()

    // A separate new chat request in B remains usable after the blocked Continue.
    // Pending continuation is deliberately retained until the user chooses it.
    await page.getByRole('button', { name: 'Chat history actions' }).click()
    await page.locator('[data-id="aiNewChat"]').click()
    const result = JSON.parse(await f.tool('read_file', { path: 'marker.txt' })).result
    expect(JSON.parse(result.summary)).toEqual({ path: 'marker.txt', content: 'ONLY-WORKSPACE-B' })
    card = await taskExport(page, info, 'new-task-in-B')
    expect(card.data.task.taskId).not.toBe(original.task.taskId)
    expect(card.data.environment.workspace).toBe(bName)
  })
}
