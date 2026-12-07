import { test, expect } from '@playwright/test'
import { gotoHome, dismissAnalyticsConsent } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'
import { MOCK_FULLNODE } from './fixtures/qa100-pending-wallet'
import { reduceAITaskRecord } from '../../../libs/remix-code-reader/src/services/aiTaskStorage'

const gateway = 'https://qa265-durable.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

test('QA265 persisted unknown write survives actual Continue, read tools and reload', async ({ page }, info) => {
  test.setTimeout(120000)
  await page.addInitScript({ content: MOCK_FULLNODE })
  await page.route(/https:\/\/[^/]*trongrid\.io\//, route => route.abort())
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  const workspace = await page.locator('[data-id="workspacesSelect"]').inputValue()
  const taskId = 'qa265-durable-task'
  let record: any = reduceAITaskRecord(null, { type: 'task.created', task: { taskId, goal: 'Continue the read-only inspection; do not duplicate the unresolved transaction.', workspace, status: 'uncertain' } }, 1)
  for (let i = 1; i <= 70; i++) {
    const write = i === 70
    const step = { taskId, stepId: `${taskId}-step-${i}`, toolName: write ? 'deploy_contract' : 'get_environment', riskLevel: write ? 'R3' : 'R0', sideEffect: write ? 'chain' : 'none' }
    for (const [offset, type] of ['step.planned', 'step.started', 'step.finished'].entries()) {
      record = reduceAITaskRecord(record, { ...step, type, status: offset < 2 ? offset ? 'running' : 'planned' : write ? 'uncertain' : 'succeeded', ...(offset === 2 ? { result: write ? { ok: false, code: 'TX_UNKNOWN', summary: 'Original unresolved synthetic transaction', uncertainty: 'No final receipt', artifacts: [{ type: 'transaction', ref: 'a'.repeat(64) }] } : { ok: true, summary: 'Historical read' } } : {}) }, i * 3 + offset)
    }
  }
  expect(record.events).toHaveLength(200)
  const original = structuredClone(record.steps)
  // Seed only durable history in this fresh origin context; Chat/Runtime are
  // never replaced. Then enter via the real Continue and Send buttons.
  await page.evaluate(async envelope => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('localforage'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
    try {
      await new Promise<void>((resolve, reject) => { const tx = db.transaction('keyvaluepairs', 'readwrite'); tx.objectStore('keyvaluepairs').put(envelope, 'tronide.ai.tasks'); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error) })
    } finally { db.close() }
  }, { schemaVersion: 1, tasks: [record] })
  await page.reload({ waitUntil: 'domcontentloaded' }); await dismissAnalyticsConsent(page)
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-no-paid-key')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await verifySyntheticToolCapabilities(page, gateway)
  let cycle = 0; let issued = false; const results: any[] = []
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    if (issued) {
      const message = body.messages.at(-1)
      for (const block of message.content || []) if (block.type === 'tool_result') results.push(JSON.parse(block.content).result)
    }
    const content = issued ? [{ type: 'text', text: `QA265-CYCLE-${cycle}` }] : Array.from({ length: cycle === 2 ? 1 : 4 }, (_, i) => ({ type: 'tool_use', id: `tool-${cycle}-${i}`, name: cycle === 2 ? 'deploy_contract' : 'get_environment', input: cycle === 2 ? { contract_name: 'Storage', args: [] } : {} }))
    issued = true
    return route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content, stop_reason: content[0].type === 'tool_use' ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  async function persisted () {
    return page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('localforage'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
      try { return await new Promise<any>((resolve, reject) => { const r = db.transaction('keyvaluepairs').objectStore('keyvaluepairs').get('tronide.ai.tasks'); r.onsuccess = () => resolve(r.result.tasks[0]); r.onerror = () => reject(r.error) }) } finally { db.close() }
    })
  }
  const snapshots: any[] = []
  for (cycle = 0; cycle < 3; cycle++) {
    issued = false
    if (cycle > 0) {
      // API keys intentionally clear on reload. Re-enter only this synthetic
      // fixture credential through Settings; do not weaken product privacy.
      if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
      await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-no-paid-key')
      await verifySyntheticToolCapabilities(page, gateway)
    }
    const timeline = page.locator('[data-id="aiTaskTimeline"]')
    if (await timeline.getAttribute('open') === null) await timeline.locator(':scope > summary').click()
    const card = timeline.locator('details[data-task-status]').first()
    if (await card.getAttribute('open') === null) await card.locator(':scope > summary').click()
    await card.locator('[data-id="aiTaskContinue"]').click()
    await page.locator('[data-id="aiSendButton"]').click()
    await expect(page.locator('.chat-content-wrapper')).toContainText(`QA265-CYCLE-${cycle}`, { timeout: 30000 })
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    await expect.poll(async () => (await persisted()).steps.length).toBe(70 + Math.min(cycle + 1, 2) * 4 + (cycle === 2 ? 1 : 0))
    const stored = await persisted(); snapshots.push(stored)
    expect(stored.steps.slice(0, 70)).toEqual(original)
    expect(stored.steps[69].result.code).toBe('TX_UNKNOWN')
    expect(stored.task.status).toBe('uncertain')
    await expect(page.locator('.ant-modal-confirm:visible')).toHaveCount(0)
    expect(await page.evaluate(() => ({ signs: (window as any).__fullNodeStatusFixture.signCalls, sends: (window as any).__fullNodeStatusFixture.broadcasts }))).toEqual({ signs: 0, sends: 0 })
    await page.reload({ waitUntil: 'domcontentloaded' }); await dismissAnalyticsConsent(page)
  }
  expect(results.slice(0, 8).every(result => result.ok)).toBe(true)
  expect(results[8].ok).toBe(false)
  await info.attach('durable-history-and-tool-results', { body: JSON.stringify({ snapshots, results }), contentType: 'application/json' })
})
