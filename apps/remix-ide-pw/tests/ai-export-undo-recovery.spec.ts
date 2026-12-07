import { test, expect, Page, TestInfo } from '@playwright/test'
import fs from 'node:fs/promises'
import { blockCompilerSources, dismissAnalyticsConsent, ensureFilePanel, openAIAdvancedSettings, getEditorText, createFile } from './helpers'

// Public UI creates every workspace and edit. Only provider responses are
// synthetic. Read-only filesystem observation is independent of the AI result.
test.setTimeout(120_000)
const gateway = 'https://qa-export-undo.invalid'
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
  await modal.locator('.ant-btn-primary').click()
}
async function keyboardReplace (page: Page, content: string) {
  await page.locator('#input .ace_scroller').click({ position: { x: 100, y: 12 } })
  await page.locator('#input textarea').press('ControlOrMeta+A')
  await page.keyboard.insertText(content)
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

for (const mode of ['retry', 'later-edit']) {
  test(`@gate P1-I03 exported Undo retains failed original recovery (${mode})`, async ({ page, baseURL }, info) => {
    const state = await prepare(page, baseURL!, info)
    const workspace = await page.locator('[data-id="workspacesSelect"]').inputValue()
    await normalControl(page, state, workspace)
    const original = `USER_ORIGINAL_BEFORE_GENERATION_${mode}`
    await createOriginal(page, workspace, original)
    const generated = await generate(page, state, 'Replacement')
    const generatedReadme = await readSaved(page, workspace, 'p1-dapp/README.md')
    expect(generatedReadme).not.toBe(original)
    await page.evaluate(() => {
      const w = window as any
      const nativeWrite = w.remixFileSystem.writeFileSync
      const nativeRemove = w.remixFileSystem.unlinkSync
      w.qaUndoFaults = 0
      w.qaUndoFailEnabled = true
      w.qaUndoMutations = []
      w.remixFileSystem.writeFileSync = function (path, ...args) {
        if (String(path).includes('/p1-dapp/')) w.qaUndoMutations.push({ operation: 'write', path: String(path), content: String(args[0]) })
        if (w.qaUndoFailEnabled && !w.qaUndoFaults && String(path).endsWith('/p1-dapp/README.md')) {
          w.qaUndoFaults++
          throw new Error('QA one-time native restore failure')
        }
        return nativeWrite.call(this, path, ...args)
      }
      w.remixFileSystem.unlinkSync = function (path, ...args) {
        if (String(path).includes('/p1-dapp/')) w.qaUndoMutations.push({ operation: 'remove', path: String(path) })
        return nativeRemove.call(this, path, ...args)
      }
      w.qaRestoreUndoFault = () => { w.remixFileSystem.writeFileSync = nativeWrite; w.remixFileSystem.unlinkSync = nativeRemove }
    })
    try {
      const first = await undo(page, state)
      await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
      state.files.push({ phase: 'failed-original-restore', original, generatedReadme, result: first, saved: await readSaved(page, workspace, 'p1-dapp/README.md'), faults: await page.evaluate(() => (window as any).qaUndoFaults), mutations: await page.evaluate(() => (window as any).qaUndoMutations) })
      expect(first.ok).toBe(false)
      expect(await page.evaluate(() => (window as any).qaUndoFaults)).toBe(1)
      expect(await readSaved(page, workspace, 'p1-dapp/README.md')).toBe(generatedReadme)
      await page.evaluate(() => { (window as any).qaUndoFailEnabled = false })
      if (mode === 'later-edit') {
        await keyboardReplace(page, 'LATER_HUMAN_EDIT_AFTER_PARTIAL_UNDO')
        await page.locator('#input textarea').press('ControlOrMeta+S')
        await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
        const guard = await undo(page, state)
        expect(guard.ok).toBe(false)
        expect(await readSaved(page, workspace, 'p1-dapp/README.md')).toBe('LATER_HUMAN_EDIT_AFTER_PARTIAL_UNDO')
        expect(await getEditorText(page)).toBe('LATER_HUMAN_EDIT_AFTER_PARTIAL_UNDO')
        state.files.push({ phase: 'later-user-edit-preserved', result: guard })
        // The user explicitly puts back the exact generated bytes before retry;
        // the retained Undo must not bypass CAS to overwrite that later edit.
        await keyboardReplace(page, generatedReadme!)
        await page.locator('#input textarea').press('ControlOrMeta+S')
        await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
      }
      const beforeRetry = await page.evaluate(() => (window as any).qaUndoMutations.length)
      const second = await undo(page, state)
      await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
      const afterRetry = { result: second, saved: await readSaved(page, workspace, 'p1-dapp/README.md'), buffer: await getEditorText(page), mutations: await page.evaluate(index => (window as any).qaUndoMutations.slice(index), beforeRetry), otherFiles: Object.fromEntries(await Promise.all(generated.data.files.filter((path: string) => !path.endsWith('README.md')).map(async (path: string) => [path, await readSaved(page, workspace, path)]))) }
      state.files.push({ phase: 'fault-cleared-public-undo-retry', ...afterRetry })
      await page.screenshot({ path: info.outputPath('after-undo-retry.png') })
      expect(second.ok).toBe(true)
      expect(afterRetry.saved).toBe(original)
      expect(afterRetry.buffer).toBe(original)
      expect(Object.values(afterRetry.otherFiles).every(value => value === null)).toBe(true)
      expect(afterRetry.mutations.map((mutation: any) => mutation.path)).toEqual([`.workspaces/${workspace}/p1-dapp/README.md`])
    } finally { if (!page.isClosed()) await page.evaluate(() => (window as any).qaRestoreUndoFault?.()) }
  })
}
