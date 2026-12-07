import { test, expect, Page } from '@playwright/test'
import { gotoHome, blockCompilerSources, dismissWelcomeModal, getEditorText } from './helpers'

const gateway = 'https://qa-ai-completion.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const source = 'pragma solidity ^0.8.6;\ncontract Ordinary {\n  // add a uint answer variable\n}'
const oldCode = 'uint256 previousModel = 41;'
const newCode = 'uint256 currentModel = 42;'

test.beforeEach(async ({ page }, info) => {
  const origin = new URL(String(info.project.use.baseURL)).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
  await gotoHome(page)
  // The lazy first-use dialog can arrive after the landing page is ready.
  // Dismiss it publicly before creating the pending request under test.
  await dismissWelcomeModal(page)
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^Anthropic$/ }).click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-only-not-paid')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
})

async function settings (page: Page, open: boolean) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if ((await header.getAttribute('aria-expanded') === 'true') !== open) await header.click()
}
async function changeModel (page: Page, label?: string) {
  await settings(page, true)
  const select = page.locator('[data-id="aiModelSelect"]')
  const previous = await select.locator('.ant-select-selection-item').innerText()
  await select.click()
  const options = page.locator('.ant-select-dropdown:visible .ant-select-item-option')
  if (label) await options.filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).click()
  else await page.locator('.ant-select-dropdown:visible .ant-select-item-option:not(.ant-select-item-option-selected)').filter({ hasNotText: 'Custom Model ID' }).first().click()
  await expect(select.locator('.ant-select-selection-item')).not.toHaveText(previous)
  return previous
}
async function inline (page: Page) {
  await settings(page, false)
  await page.locator('#input .ace_text-input').focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Home' : 'Control+Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+i' : 'Control+i')
}
async function openSource (page: Page) {
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await settings(page, false)
  await page.locator('#input .ace_text-input').focus()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.insertText(source)
}
async function responses (page: Page) {
  const bodies: any[] = []
  const cancelled: string[] = []
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  let delivered = 0
  page.on('requestfailed', request => { if (request.url().startsWith(gateway)) cancelled.push(request.url()) })
  await page.route(`${gateway}/**`, async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    bodies.push(route.request().postDataJSON())
    const n = bodies.length
    if (n === 1) await held
    try {
      await route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          id: `qa-completion-${n}`,
          type: 'message',
          role: 'assistant',
          model: bodies[n - 1].model,
          content: [{ type: 'text', text: n === 1 ? oldCode : newCode }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 20, output_tokens: 10 }
        })
      })
    } catch (_) { /* Expected when the application has already aborted fetch. */ } finally { delivered++ }
  })
  return { bodies, cancelled, release, delivered: () => delivered }
}

for (const mode of ['unchanged', 'switch', 'switch back'] as const) {
  test(`AI completion configuration lifecycle: ${mode}`, { tag: '@gate' }, async ({ page }) => {
    const r = await responses(page)
    try {
      await openSource(page)
      await inline(page)
      await expect.poll(() => r.bodies.length).toBe(1)
      if (mode !== 'unchanged') {
        const original = await changeModel(page)
        if (mode === 'switch back') await changeModel(page, original)
      }
      r.release()
      await expect.poll(() => r.delivered()).toBe(1)
      if (mode === 'unchanged') {
        await expect.poll(() => getEditorText(page)).toContain(oldCode)
        expect(r.cancelled).toHaveLength(0)
      } else {
        await expect.poll(() => r.cancelled.length).toBe(1)
        expect(await getEditorText(page)).toBe(source)
        // A fresh request remains usable after cancellation, using the selection
        // that is current now, not a permanently cancelled shared controller.
        await inline(page)
        await expect.poll(() => getEditorText(page)).toContain(newCode)
        expect(await getEditorText(page)).not.toContain(oldCode)
        expect(r.bodies).toHaveLength(2)
        if (mode === 'switch') expect(r.bodies[1].model).not.toBe(r.bodies[0].model)
        else expect(r.bodies[1].model).toBe(r.bodies[0].model)
      }
    } finally { r.release() }
  })
}

test('AI completion lifecycle control: plain chat still cancels a changed model', { tag: '@gate' }, async ({ page }) => {
  const r = await responses(page)
  const send = async (text: string) => {
    await settings(page, false)
    const input = page.locator('.textarea-wrapper textarea')
    await input.fill(text)
    await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
    await input.press('Enter')
  }
  try {
    await send('OLD_CHAT_REQUEST')
    await expect.poll(() => r.bodies.length).toBe(1)
    await changeModel(page)
    r.release()
    await send('NEW_CHAT_REQUEST')
    await expect(page.locator('.code-highlight-wrap').last()).toContainText(newCode)
    expect((await page.locator('.code-highlight-wrap').allTextContents()).join('')).not.toContain(oldCode)
    expect(r.bodies[1].model).not.toBe(r.bodies[0].model)
    expect(JSON.stringify(r.bodies[1].messages)).not.toContain('OLD_CHAT_REQUEST')
  } finally { r.release() }
})
