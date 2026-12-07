import { test, expect, Page, TestInfo } from '@playwright/test'
import fs from 'node:fs/promises'
import { blockCompilerSources, dismissAnalyticsConsent, ensureFilePanel, openAIAdvancedSettings, getEditorText, treeItem } from './helpers'

// Public UI creates every workspace and edit. Only provider responses are
// synthetic. Read-only filesystem observation is independent of the AI result.
test.setTimeout(120_000)
const gateway = 'https://qa-p1-file-durability.invalid'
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
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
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
async function upload (page: Page, name: string, content: string) {
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })
  await expect(page.locator(`[data-id="treeViewLitreeViewItem${name}"]`)).toBeVisible()
  const workspace = await page.locator('[data-id="workspacesSelect"]').inputValue()
  await expect.poll(() => readSaved(page, workspace, name)).toBe(content)
  await page.locator(`[data-id="treeViewLitreeViewItem${name}"]`).click()
  return workspace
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
async function openFile (page: Page, path: string) {
  await ensureFilePanel(page)
  const entry = page.locator(treeItem(path))
  if (!await entry.isVisible() && path.includes('/')) await page.locator(treeItem(path.split('/')[0])).click()
  await entry.click()
  await expect(page.locator('#input textarea')).toHaveAttribute('aria-label', `Code editor: ${path}`)
}
async function writeWithAI (page: Page, state: State, path: string, before: string, after: string) {
  const id = await sendTool(page, state, { name: 'edit_file', input: { path, old_string: before, new_string: after } })
  await approve(page, path)
  return { id, result: await done(page, state, id) }
}

for (const repetition of [1]) {
  test(`@gate P1-I01 approved AI write preserves real typing during native durability ACK ${repetition}`, async ({ page, baseURL }, info) => {
    const state = await prepare(page, baseURL!, info)
    const file = 'p1-ack.txt'
    const workspace = await upload(page, file, 'BASELINE')
    const control = await writeWithAI(page, state, file, 'BASELINE', 'NORMAL_CONTROL')
    expect(control.result.ok).toBe(true)
    await expect.poll(() => readSaved(page, workspace, file)).toBe('NORMAL_CONTROL')
    await expect.poll(() => getEditorText(page)).toBe('NORMAL_CONTROL')
    await delayNativeAck(page, file)
    try {
      const id = await sendTool(page, state, { name: 'edit_file', input: { path: file, old_string: 'NORMAL_CONTROL', new_string: 'AI_APPROVED_WRITE' } })
      await approve(page, file)
      await expect.poll(() => page.evaluate(() => (window as any).qaDelay.acknowledged)).toBe(true)
      const beforeTyping = { buffer: await getEditorText(page), saved: await readSaved(page, workspace, file) }
      const typed = `USER_TYPED_DURING_ACK_${repetition}`
      await keyboardReplace(page, typed)
      state.files.push({ phase: 'typed-before-ack', typed, beforeTyping, buffer: await getEditorText(page), saved: await readSaved(page, workspace, file), fault: await page.evaluate(() => (window as any).qaDelay) })
      await page.screenshot({ path: info.outputPath('typed-before-ack.png') })
      await page.evaluate(() => (window as any).qaRelease())
      const result = await done(page, state, id)
      const after = { result, buffer: await getEditorText(page), saved: await readSaved(page, workspace, file), fault: await page.evaluate(() => (window as any).qaDelay) }
      state.files.push({ phase: 'after-ack', ...after })
      await page.screenshot({ path: info.outputPath('after-ack.png') })
      expect(result.ok).toBe(true)
      expect(after.buffer, 'later real keyboard input must not be replaced by a late AI file save callback').toBe(typed)
      await page.locator('#input textarea').press('ControlOrMeta+S')
      await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
      expect(await readSaved(page, workspace, file)).toBe(typed)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(workspace)
      await openFile(page, file)
      expect(await getEditorText(page)).toBe(typed)
    } finally { await page.evaluate(() => (window as any).qaRestoreDelay?.()) }
  })
}

const dappInput = (contractName: string) => ({ dir: 'p1-dapp', address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', contract_name: contractName, abi: [{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint256' }] }] })
for (const mode of ['untouched', 'accepted']) {
  test(`@gate P1-I02 DApp rollback preserves later saved edits in ${mode} files`, async ({ page, baseURL }, info) => {
    const state = await prepare(page, baseURL!, info)
    const workspace = await page.locator('[data-id="workspacesSelect"]').inputValue()
    const first = await sendTool(page, state, { name: 'generate_dapp_project', input: dappInput('NormalControl') })
    await approve(page, 'AI wants to generate a TRON DApp project')
    const control = await done(page, state, first)
    expect(control.ok).toBe(true)
    expect(control.data.files).toHaveLength(6)
    for (const path of control.data.files) expect(typeof await readSaved(page, workspace, path)).toBe('string')
    if (mode === 'untouched') {
      const undo = await sendTool(page, state, { name: 'undo_last_change', input: {} })
      await approve(page, 'AI wants to UNDO its last change')
      expect((await done(page, state, undo)).ok).toBe(true)
      for (const path of control.data.files) expect(await readSaved(page, workspace, path)).toBe(null)
      const regenerated = await sendTool(page, state, { name: 'generate_dapp_project', input: dappInput('NormalControl') })
      await approve(page, 'AI wants to generate a TRON DApp project')
      expect((await done(page, state, regenerated)).ok).toBe(true)
    }
    const file = mode === 'untouched' ? 'p1-dapp/README.md' : 'p1-dapp/dapp-manifest.json'
    await openFile(page, file)
    await keyboardReplace(page, 'PREVIEW_BASELINE')
    await page.locator('#input textarea').press('ControlOrMeta+S')
    await expect.poll(() => readSaved(page, workspace, file)).toBe('PREVIEW_BASELINE')
    await delayNativeAck(page, mode === 'untouched' ? 'p1-dapp/dapp-manifest.json' : 'p1-dapp/index.html')
    await page.evaluate(failedFile => {
      const w = window as any
      const native = w.remixFileSystem.writeFileSync
      w.qaDappWrites = []
      w.qaDappFaults = 0
      w.remixFileSystem.writeFileSync = function (path, ...args) {
        if (String(path).includes('/p1-dapp/')) w.qaDappWrites.push({ path: String(path), chars: String(args[0]).length })
        if (!w.qaDappFaults && String(path).endsWith('/p1-dapp/' + failedFile)) {
          w.qaDappFaults++
          throw new Error('QA synthetic one-file write failure after held native ACK')
        }
        return native.call(this, path, ...args)
      }
      w.qaRestoreDappFault = () => { w.remixFileSystem.writeFileSync = native }
    }, mode === 'untouched' ? 'index.html' : 'app.js')
    try {
      const id = await sendTool(page, state, { name: 'generate_dapp_project', input: dappInput('SecondGeneration') })
      await approve(page, 'AI wants to generate a TRON DApp project')
      await expect.poll(() => page.evaluate(() => (window as any).qaDelay.acknowledged)).toBe(true)
      const typed = `USER_SAVED_AFTER_BATCH_PRECHECK_${mode}`
      // The native writer retains producer order. README is untouched; in the
      // other case manifest is accepted before the held index acknowledgement.
      await keyboardReplace(page, typed)
      await page.locator('#input textarea').press('ControlOrMeta+S')
      await expect.poll(() => readSaved(page, workspace, file)).toBe(typed)
      state.files.push({ phase: 'before-release', typed, buffer: await getEditorText(page), saved: await readSaved(page, workspace, file), writes: await page.evaluate(() => (window as any).qaDappWrites) })
      await page.screenshot({ path: info.outputPath('dapp-later-edit.png') })
      await page.evaluate(() => (window as any).qaRelease())
      const result = await done(page, state, id)
      await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
      const after = { result, buffer: await getEditorText(page), saved: await readSaved(page, workspace, file), writes: await page.evaluate(() => (window as any).qaDappWrites), faultCount: await page.evaluate(() => (window as any).qaDappFaults) }
      state.files.push({ phase: 'after-rollback', ...after })
      await page.screenshot({ path: info.outputPath('dapp-after-rollback.png') })
      expect(after.faultCount).toBe(1)
      expect(result.ok).toBe(false)
      expect(after.saved, 'rollback must not restore pre-preview bytes over a later saved edit').toBe(typed)
      expect(after.buffer).toBe(typed)
      expect(result.data.affected.includes(file)).toBe(mode === 'accepted')
      expect(result.data.remaining.includes(file)).toBe(mode === 'accepted')
      expect(result.data.rollbackErrors.includes(file)).toBe(mode === 'accepted')
      if (mode === 'accepted') expect(result.code).toBe('STATE_CHANGED')
    } finally { await page.evaluate(() => { (window as any).qaRestoreDelay?.(); (window as any).qaRestoreDappFault?.() }) }
  })
}

test('@gate P1-I02 local DApp output keeps artifact and colon directories with a legal maximum-entry ABI', async ({ page, baseURL }, info) => {
  const state = await prepare(page, baseURL!, info)
  const workspace = await page.locator('[data-id="workspacesSelect"]').inputValue()
  const abi = Array.from({ length: 256 }, (_, index) => ({ type: 'function', name: 'value' + index, stateMutability: 'view', inputs: [{ name: 'entry', type: 'uint256' }, { name: 'other', type: 'address' }], outputs: [{ name: 'result', type: 'uint256' }] }))
  for (const dir of ['artifacts/demo', 'dapp:preview']) {
    const id = await sendTool(page, state, { name: 'generate_dapp_project', input: { ...dappInput('LargeLegal'), dir, abi } })
    await approve(page, 'AI wants to generate a TRON DApp project')
    const result = await done(page, state, id)
    expect(result.ok).toBe(true)
    expect(result.data.files).toHaveLength(6)
    const bytes = Object.fromEntries(await Promise.all(result.data.files.map(async (path: string) => [path, await readSaved(page, workspace, path)])))
    expect(Object.values(bytes).every(value => typeof value === 'string')).toBe(true)
    expect(JSON.parse(bytes[dir + '/dapp-manifest.json']).contract.abi).toHaveLength(256)
    expect(bytes[dir + '/app.js'].length).toBeGreaterThan(100000)
    state.files.push({ phase: 'compatibility', dir, lengths: Object.fromEntries(Object.entries(bytes).map(([path, value]) => [path, (value as string).length])) })
  }
})
