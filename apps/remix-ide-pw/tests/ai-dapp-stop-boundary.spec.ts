import { test, expect, Page, TestInfo } from '@playwright/test'
import fs from 'node:fs/promises'
import { blockCompilerSources, dismissAnalyticsConsent, ensureFilePanel, openAIAdvancedSettings, getEditorText, createFile } from './helpers'

// Public UI creates every workspace and edit. Only provider responses are
// synthetic. Read-only filesystem observation is independent of the AI result.
test.setTimeout(120_000)
const gateway = 'https://qa-stop-boundary.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
type Tool = { name: string, input: Record<string, unknown> }
type State = { pending: Tool | null, turn: number, activeId: string, calls: any[], results: Record<string, any>, requested: Record<string, string>, files: any[] }
const states = new Map<string, State>()
test.afterEach(async ({ page }, info) => {
  const state = states.get(info.testId)
  if (state) {
    await fs.writeFile(info.outputPath('observations.json'), JSON.stringify({ ...state, pageUrl: page.url() }, null, 2))
    states.delete(info.testId)
  }
})
async function prepare (page: Page, baseURL: string, info: TestInfo) {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  const origin = new URL(baseURL).origin
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    const staticIcons = route.request().method() === 'GET' && url.origin === 'https://use.fontawesome.com' && url.pathname.startsWith('/releases/v5.8.1/') && ['stylesheet', 'font'].includes(route.request().resourceType())
    return url.origin === origin || staticIcons ? route.continue() : route.abort()
  })
  await blockCompilerSources(page)
  const state: State = { pending: null, turn: 0, activeId: '', calls: [], results: {}, requested: {}, files: [] }
  states.set(info.testId, state)
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    const probe = String(body.system || '').startsWith('This is an isolated capability check.')
    const echo = probe && body.tools?.some((tool: any) => tool.name === 'tronide_capability_echo') && !body.messages?.some((message: any) => message.content?.some?.((block: any) => block.type === 'tool_result'))
    let tool = null
    if (!probe) {
      state.calls.push({ turn: state.turn, advertisedTools: body.tools?.map((tool: any) => tool.name) || [] })
      const latest = body.messages?.at(-1)
      if (Array.isArray(latest?.content)) {
        for (const block of latest.content.filter((block: any) => block.type === 'tool_result')) state.results[block.tool_use_id] = JSON.parse(block.content).result
      }
      tool = state.pending
      state.pending = null
    }
    const content = probe
      ? echo ? [{ type: 'tool_use', id: 'echo', name: 'tronide_capability_echo', input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' } }] : [{ type: 'text', text: 'QA-CAPABILITY-OK' }]
      : tool ? [{ type: 'tool_use', id: state.activeId, name: tool.name, input: tool.input }] : [{ type: 'text', text: `QA-P1-DONE-${state.turn}` }]
    const message = { id: `qa-${state.turn}`, type: 'message', role: 'assistant', model: body.model, content, stop_reason: echo || tool ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
    const events = [
      { type: 'message_start', message: { ...message, content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'QA-CAPABILITY-OK' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' }
    ]
    return route.fulfill({ status: 200, headers, contentType: body.stream ? 'text/event-stream' : 'application/json', body: body.stream ? events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') : JSON.stringify(message) })
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30_000 })
  await dismissAnalyticsConsent(page)
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-only')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await openAIAdvancedSettings(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'supported')
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue('default_workspace')
  return state
}
async function readSaved (page: Page, workspace: string, name: string) {
  return page.evaluate(({ workspace, name }) => {
    try { return (window as any).remixFileSystem.readFileSync(`.workspaces/${workspace}/${name}`, 'utf8') } catch { return null }
  }, { workspace, name })
}
async function sendTool (page: Page, state: State, tool: Tool) {
  state.turn++
  state.activeId = `qa-tool-${state.turn}`
  state.pending = tool
  state.requested[state.activeId] = tool.name
  await page.locator('.textarea-wrapper textarea').fill(`Perform the requested ${tool.name} on the isolated QA fixture. Ask approval for any write.`)
  await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
  await page.locator('[data-id="aiSendButton"]').click()
  return state.activeId
}
async function done (page: Page, state: State, id: string) {
  await expect(page.locator('.chat-content-wrapper')).toContainText(`QA-P1-DONE-${state.turn}`, { timeout: 30_000 })
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  expect(state.calls.find(call => call.turn === state.turn)?.advertisedTools).toContain(state.requested[id])
  expect(state.results[id]).toBeDefined()
  return state.results[id]
}
async function approve (page: Page, text: string) {
  const modal = page.locator('.ant-modal-confirm').filter({ hasText: text })
  await expect(modal).toBeVisible({ timeout: 20_000 })
  if (text === 'AI wants to generate a TRON DApp project') await expect(modal).toContainText('This preview expires after 2 minutes.')
  await modal.locator('.ant-btn-primary').click()
}
// Delay the acknowledgment of an actual IndexedDB backend file write. The
// underlying bytes are really persisted; no product tool or permission API is
// replaced. Every path and byte in this fixture is synthetic and isolated.
async function delayNativeAck (page: Page, pathSuffix: string) {
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.evaluate(pathSuffix => {
    const w = window as any
    const backend = w.remixFileSystem.getRootFS()._async
    const native = backend.writeFile
    w.qaDelay = { entered: false, acknowledged: false, released: false, path: null }
    backend.writeFile = function (...args) {
      if (!String(args[0]).endsWith('/' + pathSuffix)) return native.apply(this, args)
      backend.writeFile = native
      w.qaDelay.entered = true
      w.qaDelay.path = String(args[0])
      const callback = args.at(-1)
      args[args.length - 1] = (...result) => {
        w.qaDelay.acknowledged = true
        w.qaRelease = () => {
          if (w.qaDelay.released) return
          w.qaDelay.released = true
          callback(...result)
        }
      }
      return native.apply(this, args)
    }
    w.qaRestoreDelay = () => { backend.writeFile = native; w.qaRelease?.() }
  }, pathSuffix)
}
async function keyboardReplace (page: Page, content: string) {
  await page.locator('#input .ace_scroller').click({ position: { x: 100, y: 12 } })
  await page.locator('#input textarea').press('ControlOrMeta+A')
  await page.locator('#input textarea').pressSequentially(content, { delay: 1 })
  expect(await getEditorText(page)).toBe(content)
}
const dappInput = (contractName: string) => ({ dir: 'p1-dapp', address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', contract_name: contractName, abi: [{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint256' }] }] })
async function generate (page: Page, state: State, name: string) {
  const id = await sendTool(page, state, { name: 'generate_dapp_project', input: dappInput(name) })
  await approve(page, 'AI wants to generate a TRON DApp project')
  const result = await done(page, state, id)
  expect(result.ok).toBe(true)
  expect(result.data.files).toHaveLength(6)
  return result
}
async function undo (page: Page, state: State) {
  const id = await sendTool(page, state, { name: 'undo_last_change', input: {} })
  const modal = page.locator('.ant-modal-confirm').filter({ hasText: 'AI wants to UNDO its last change' })
  // An exhausted/blocked Undo returns without a modal. Observe that result rather
  // than converting a real business failure into a missing-modal harness timeout.
  await expect.poll(async () => await modal.isVisible() || Boolean(state.results[id]), { timeout: 20000 }).toBe(true)
  if (await modal.isVisible()) await modal.locator('.ant-btn-primary').click()
  return done(page, state, id)
}
async function createOriginal (page: Page, workspace: string, text: string) {
  await ensureFilePanel(page)
  const root = page.locator('[data-id="treeViewDivtreeViewItem"] > span > div')
  await root.click()
  // Selecting the workspace root also toggles its expansion. Keep the public
  // root selected, then reopen it if the Create action was collapsed.
  if (!await page.locator('[data-id="fileExplorerNewFilecreateNewFile"]').isVisible()) await root.click()
  await expect(page.locator('[data-id="fileExplorerNewFilecreateNewFile"]')).toBeVisible()
  await createFile(page, 'p1-dapp/README.md')
  await keyboardReplace(page, text)
  await page.locator('#input textarea').press('ControlOrMeta+S')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  expect(await readSaved(page, workspace, 'p1-dapp/README.md')).toBe(text)
}
async function normalControl (page: Page, state: State, workspace: string) {
  const created = await generate(page, state, 'NormalControl')
  for (const path of created.data.files) expect(typeof await readSaved(page, workspace, path)).toBe('string')
  const undone = await undo(page, state)
  expect(undone.ok).toBe(true)
  for (const path of created.data.files) expect(await readSaved(page, workspace, path)).toBe(null)
  state.files.push({ phase: 'normal-generate-undo', result: undone, files: created.data.files })
}

for (const repetition of [1, 2]) {
  test(`@gate Stop prevents later files in an approved DApp batch ${repetition}`, async ({ page, baseURL }, info) => {
    const state = await prepare(page, baseURL!, info)
    const workspace = await page.locator('[data-id="workspacesSelect"]').inputValue()
    await normalControl(page, state, workspace)
    const original = `USER_ORIGINAL_AT_STOP_${repetition}`
    await createOriginal(page, workspace, original)
    await delayNativeAck(page, 'p1-dapp/dapp-manifest.json')
    await page.evaluate(() => {
      const w = window as any
      const native = w.remixFileSystem.writeFileSync
      w.qaPostStop = false
      w.qaStopWrites = []
      w.remixFileSystem.writeFileSync = function (path, ...args) {
        if (String(path).includes('/p1-dapp/')) w.qaStopWrites.push({ path: String(path), content: String(args[0]), afterStop: w.qaPostStop })
        return native.call(this, path, ...args)
      }
      w.qaRestoreStopJournal = () => { w.remixFileSystem.writeFileSync = native }
    })
    try {
      const id = await sendTool(page, state, { name: 'generate_dapp_project', input: dappInput('StoppedReplacement') })
      await approve(page, 'AI wants to generate a TRON DApp project')
      await expect.poll(() => page.evaluate(() => (window as any).qaDelay.acknowledged)).toBe(true)
      expect(await readSaved(page, workspace, 'p1-dapp/README.md')).toBe(original)
      await page.locator('[data-id="aiStopButton"]').press('Enter')
      await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
      await page.evaluate(() => { (window as any).qaPostStop = true })
      state.files.push({ phase: 'stopped-while-first-ack-held', toolId: id, saved: await readSaved(page, workspace, 'p1-dapp/README.md'), writes: await page.evaluate(() => (window as any).qaStopWrites) })
      await page.screenshot({ path: info.outputPath('stop-before-late-ack.png') })
      await page.evaluate(() => (window as any).qaRelease())
      // Stop returns before the already-started native callback. Observe at most
      // three seconds for forbidden later writes; no provider load/stress loop.
      let observedLaterWrite = false
      try {
        await expect.poll(async () => (await readSaved(page, workspace, 'p1-dapp/README.md')) !== original, { timeout: 3000, intervals: [50, 100, 200, 500] }).toBe(true)
        observedLaterWrite = true
      } catch { /* no forbidden README write during the bounded observation */ }
      await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
      if (await page.locator('[data-id="aiTaskHistoryToggle"]').getAttribute('aria-expanded') !== 'true') await page.locator('[data-id="aiTaskHistoryToggle"]').click()
      const after = { observedLaterWrite, saved: await readSaved(page, workspace, 'p1-dapp/README.md'), writes: await page.evaluate(() => (window as any).qaStopWrites), historyText: await page.locator('[data-id="aiTaskTimeline"]').innerText(), providerResult: state.results[id] || null }
      state.files.push({ phase: 'late-ack-after-stop', ...after })
      await page.screenshot({ path: info.outputPath('after-stop-late-ack.png') })
      expect(after.saved, 'Stop may leave the first already-accepted write uncertain, but must not begin later file overwrites').toBe(original)
      expect(after.writes.filter(write => write.afterStop)).toEqual([])
      expect(after.writes).toHaveLength(1)
      expect(after.writes[0].path).toContain('/p1-dapp/dapp-manifest.json')
      expect(await readSaved(page, workspace, 'p1-dapp/dapp-manifest.json')).toContain('StoppedReplacement')
      expect(after.providerResult).toBe(null)
    } finally { await page.evaluate(() => { (window as any).qaRestoreDelay?.(); (window as any).qaRestoreStopJournal?.() }) }
  })
}
