import { verifySyntheticToolCapabilities } from './ai-capability-helpers'
import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, dismissAnalyticsConsent } from './helpers'

// Fresh browser storage and public controls only. The external model is a
// synthetic protocol fixture; no capability pre-grant, private Chat manager,
// paid call, wallet signature or remote write is used by these regressions.
test.use({ video: 'off' })
const gateway = 'https://qa100-lifecycle.invalid'
const endpoint = `${gateway}/v1/messages`
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const message = (content: unknown[], stop = 'end_turn') => ({ id: 'qa-lifecycle', type: 'message', role: 'assistant', model: 'qa-model', content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } })

async function ready (page: Page, actions = true) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-not-a-real-key')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').setChecked(actions)
  if (!actions) await page.locator('[data-id="aiStreamingToggle"]').uncheck()
}
async function closeSettings (page: Page) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'true') await header.click()
}
async function send (page: Page, text: string) {
  await closeSettings(page)
  await page.locator('.textarea-wrapper textarea').fill(text)
  // A fresh/reloaded Chat may still be hydrating durable history. Respect the
  // same visible readiness gate as the Send button before testing its lifecycle.
  await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
  await page.locator('.textarea-wrapper textarea').press('Enter')
}
async function historyMenu (page: Page) {
  await page.getByRole('button', { name: 'Chat history actions', exact: true }).click()
}
async function deleteDialog (page: Page) {
  await historyMenu(page)
  await page.getByRole('menuitem', { name: 'Delete chat history', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete chat history', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

test('QA100-I01 @gate: guided continuation sends the latest reply without losing task constraints', async ({ page }) => {
  const bodies: any[] = []
  await page.route(endpoint, route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    bodies.push(route.request().postDataJSON())
    const content = bodies.length === 1
      ? [{ type: 'tool_use', id: 'qa-list', name: 'list_files', input: {} }]
      : [{ type: 'text', text: `QA100-REPLY-${bodies.length}` }]
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(message(content, bodies.length === 1 ? 'tool_use' : bodies.length === 2 ? 'max_tokens' : 'end_turn')) })
  })
  await ready(page)
  await verifySyntheticToolCapabilities(page, gateway)
  await page.locator('[data-id="landingAiTaskCodeTest"]').click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA100-REPLY-2')
  await expect(page.locator('[data-id="aiTaskTimeline"]')).toContainText('Waiting for input')
  for (const [index, reply] of ['QA100-Only inspect files; do not edit any contract.', 'QA100-Use contracts/1_Storage.sol, not another file.'].entries()) {
    await send(page, reply)
    await expect(page.locator('.chat-content-wrapper')).toContainText(`QA100-REPLY-${index + 3}`)
    const body = JSON.stringify(bodies[index + 2])
    expect(body).toContain(reply)
    expect(body).toContain('Expected side effects: Local file writes only after approval')
    expect(body).toContain('Expected network: Workspace / JavaScript VM (Tron)')
  }
  // Normal control: a deliberate new chat must not continue the guided task.
  await historyMenu(page)
  await page.getByRole('menuitem', { name: 'New chat', exact: true }).click()
  await send(page, 'QA100-new-conversation-control')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA100-REPLY-5')
  expect(JSON.stringify(bodies[4])).toContain('QA100-new-conversation-control')
  expect(JSON.stringify(bodies[4].messages)).not.toContain('Start this TronIDE task:')
})

test('QA100-I02 @gate: active responses cannot be deleted and completed history still clears', async ({ page }) => {
  let requested = false
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(endpoint, async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    requested = true
    await held
    await route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(message([{ type: 'text', text: 'QA100-late-answer' }])) }).catch(() => {})
  })
  try {
    await ready(page, false)
    await send(page, 'QA100-pending-request')
    await expect.poll(() => requested).toBe(true)
    await historyMenu(page)
    await expect(page.getByRole('menuitem', { name: 'Delete chat history', exact: true })).toHaveAttribute('aria-disabled', 'true')
    // Close only the menu; Escape is also the running-chat Stop shortcut.
    await page.getByRole('button', { name: 'Chat history actions', exact: true }).click()
    release()
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA100-late-answer')
    const dialog = await deleteDialog(page)
    await dialog.locator('.confirm-btn').click()
    await expect(dialog).toBeHidden()
    await expect(page.locator('.chat-content-wrapper')).not.toContainText('QA100-late-answer')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await dismissAnalyticsConsent(page)
    await closeSettings(page)
    await expect(page.locator('.chat-content-wrapper')).not.toContainText('QA100-late-answer')
  } finally { release() }
})

test('QA250 @gate: a workspace mismatch preserves the unsent reply and the original resumable task', async ({ page }) => {
  const bodies: any[] = []
  await page.route(endpoint, route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    bodies.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(message([{ type: 'text', text: `QA250-CONTINUATION-${bodies.length}` }], bodies.length === 1 ? 'max_tokens' : 'end_turn')) })
  })
  await ready(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill('qa250-other-workspace')
  await page.locator('[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  const workspaces = page.locator('#workspacesSelect')
  await expect(workspaces).toHaveValue('qa250-other-workspace')
  await workspaces.selectOption('default_workspace')
  await send(page, 'QA250-inspect-this-workspace')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA250-CONTINUATION-1')
  await workspaces.selectOption('qa250-other-workspace')
  const reply = 'QA250-keep-this-unsent-reply'
  await send(page, reply)
  await expect(page.locator('[data-id="aiRequestNotice"]')).toContainText('Switch back to workspace')
  await expect(page.locator('.textarea-wrapper textarea')).toHaveValue(reply)
  await expect(page.locator('.chat-content-wrapper')).not.toContainText(reply)
  expect(bodies).toHaveLength(1)
  await workspaces.selectOption('default_workspace')
  await send(page, reply)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA250-CONTINUATION-2')
  expect(JSON.stringify(bodies[1])).toContain(reply)
  await expect(page.locator('[data-id="aiTaskTimeline"]').last()).toContainText('QA250-inspect-this-workspace')
  await workspaces.selectOption('qa250-other-workspace')
  await historyMenu(page)
  await page.getByRole('menuitem', { name: 'New chat', exact: true }).click()
  await send(page, 'QA250-new-task-in-other-workspace')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA250-CONTINUATION-3')
  expect(JSON.stringify(bodies[2].messages)).not.toContain('QA250-inspect-this-workspace')
})

test('QA100-I03 @gate: no-tool outcome is localized separately from model text and survives reload', async ({ page }) => {
  const providerText = 'QA100 provider text stays unchanged: 未调用 Workspace Action'
  await page.route(endpoint, route => route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(message([{ type: 'text', text: providerText }], 'max_tokens')) }))
  await ready(page)
  await verifySyntheticToolCapabilities(page, gateway)
  await page.locator('[data-id="landingAiTaskCodeTest"]').click()
  const outcome = page.locator('[data-id="aiTaskOutcome"]')
  await expect(outcome).toHaveText('No workspace action was called; the task was not executed. [MODEL_DID_NOT_CALL_TOOL]')
  await expect(page.locator('.code-highlight-wrap').last()).toHaveText(providerText)
  await expect(page.locator('.ai-response-notice').filter({ hasText: 'output limit' })).toBeVisible()
  for (const [locale, expected] of [['zh-CN', '未调用工作区操作，任务未执行。'], ['zh-TW', '未呼叫工作區操作，任務未執行。']]) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(outcome).toContainText(expected)
    await expect(page.locator('.code-highlight-wrap').last()).toHaveText(providerText)
  }
  await page.reload({ waitUntil: 'domcontentloaded' })
  await dismissAnalyticsConsent(page)
  await closeSettings(page)
  const earlier = page.locator('[data-id="aiToggleEarlierConversations"]')
  // History loads asynchronously after reload. An immediate isVisible() can
  // skip the required expansion before the persisted conversation arrives.
  await expect(earlier).toBeVisible()
  await earlier.click()
  await expect(outcome).toContainText('未呼叫工作區操作，任務未執行。')
  await expect(page.locator('.code-highlight-wrap').last()).toHaveText(providerText)
})

test('QA100-I05 @gate: history confirmation can cancel and confirm by keyboard', async ({ page }) => {
  await page.route(endpoint, route => route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(message([{ type: 'text', text: 'QA100-keep-on-cancel' }])) }))
  await ready(page, false)
  await send(page, 'QA100-keyboard-history')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA100-keep-on-cancel')
  for (const action of ['cancel', 'confirm']) {
    const dialog = await deleteDialog(page)
    const control = dialog.locator(`.${action}-btn`)
    await expect(control).toHaveJSProperty('tagName', 'BUTTON')
    let reached = false
    for (let n = 0; n < 8; n++) {
      await page.keyboard.press('Tab')
      if (await control.evaluate(el => el === document.activeElement)) { reached = true; break }
    }
    expect(reached).toBe(true)
    await page.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    if (action === 'cancel') await expect(page.locator('.chat-content-wrapper')).toContainText('QA100-keep-on-cancel')
    else await expect(page.locator('.chat-content-wrapper')).not.toContainText('QA100-keep-on-cancel')
  }
})

async function agentWorkspaceValues (page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tronide-agent-workspace')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise<any[]>((resolve, reject) => {
        const request = db.transaction('entities', 'readonly').objectStore('entities').getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    } finally { db.close() }
  })
}

for (const storageFailure of [false, true]) {
  test(`QA100-I06 @gate: deleted tasks stay erased from durable history (${storageFailure ? 'storage failure and retry' : 'normal'})`, async ({ page }) => {
    const sentinel = 'QA100-DELETE-ARCHIVE-SENTINEL'
    await page.route(endpoint, route => route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(message([{ type: 'text', text: 'QA100-ARCHIVE-DONE' }])) }))
    await ready(page)
    await send(page, sentinel)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA100-ARCHIVE-DONE')
    await expect.poll(async () => JSON.stringify(await agentWorkspaceValues(page))).toContain(sentinel)
    if (storageFailure) {
      // Fail the actual durable erase, not initial history read or model I/O.
      await page.evaluate(() => {
        const original = IDBObjectStore.prototype.delete
        ;(window as any).__qaRestoreAgentDelete = () => { IDBObjectStore.prototype.delete = original }
        IDBObjectStore.prototype.delete = function (key) {
          if (this.name === 'entities') throw new DOMException('Synthetic erase failure', 'UnknownError')
          return original.call(this, key)
        }
      })
      const failedDialog = await deleteDialog(page)
      await failedDialog.locator('.confirm-btn').click()
      await expect(page.locator('[data-id="aiRequestNotice"]')).toHaveText('Chat history could not be fully deleted. Try again.')
      await expect(page.locator('.chat-content-wrapper')).toContainText(sentinel)
      expect(JSON.stringify(await agentWorkspaceValues(page))).toContain(sentinel)
      await page.evaluate(() => (window as any).__qaRestoreAgentDelete())
    }
    const dialog = await deleteDialog(page)
    await dialog.locator('.confirm-btn').click()
    await expect(page.locator('.chat-content-wrapper')).not.toContainText(sentinel)
    await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
    expect(JSON.stringify(await agentWorkspaceValues(page))).not.toContain(sentinel)
    // Deleted prompt history cannot be recalled with ArrowUp in this tab.
    const input = page.locator('.textarea-wrapper textarea')
    await input.fill('')
    await input.press('ArrowUp')
    await expect(input).toHaveValue('')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await dismissAnalyticsConsent(page)
    await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
    expect(JSON.stringify(await agentWorkspaceValues(page))).not.toContain(sentinel)
    await expect(page.locator('[data-id="aiTaskTimeline"]')).toHaveCount(0)
    // New work remains functional after deleting the old Agent Workspace session.
    // Keys intentionally do not survive reload; re-enter the synthetic key.
    await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-not-a-real-key')
    await send(page, 'QA100-AFTER-DELETE-CONTROL')
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA100-ARCHIVE-DONE')
    await expect.poll(async () => JSON.stringify(await agentWorkspaceValues(page))).toContain('QA100-AFTER-DELETE-CONTROL')
    expect(JSON.stringify(await agentWorkspaceValues(page))).not.toContain(sentinel)
  })
}
