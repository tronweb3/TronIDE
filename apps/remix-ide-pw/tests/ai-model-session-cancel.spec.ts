import { test, expect, Page, TestInfo } from '@playwright/test'
import fs from 'node:fs/promises'
const gateway = 'https://qa-model-transition.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
const response = (text:string) => ({ id: 'synthetic', type: 'message', role: 'assistant', model: 'qa-model', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
async function settings (page:Page, open:boolean) { const h = page.locator('.ai-topset-wrapper .ant-collapse-header'); if ((await h.getAttribute('aria-expanded') === 'true') !== open) await h.click() }
async function send (page:Page, prompt:string) { await settings(page, false); const box = page.locator('.textarea-wrapper textarea'); await box.fill(prompt); await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled(); await box.press('Enter') }
async function exportChat (page:Page, info:TestInfo, name:string) { await page.getByTestId('chat-history-oper-trigger').click(); const d = page.waitForEvent('download'); await page.getByRole('menuitem').filter({ hasText: 'Download chat history' }).click(); await (await d).saveAs(info.outputPath(name)); return fs.readFile(info.outputPath(name), 'utf8') }
for (const rep of [1, 2]) {
  test('Model switch preserves cancelled request outcome in its original conversation #' + rep, { tag: '@gate' }, async ({ page, baseURL }, info) => {
    test.setTimeout(90000)
    const state:any = { requests: [], errors: [] }; const releases:Array<()=>void> = []; const origin = new URL(baseURL!).origin
    page.on('console', m => { if (m.type() === 'error')state.errors.push(m.text()) })
    await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true')); await page.routeWebSocket('**/*', ws => ws.close()); await page.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort())
    await page.route(gateway + '/**', async r => { if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers }); const body = r.request().postDataJSON(); state.requests.push(body); const prompt = body.messages.at(-1).content; const held = String(prompt).includes('PENDING'); if (held) await new Promise<void>(resolve => releases.push(resolve)); return r.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(response(held ? 'LATE-SHOULD-NOT-APPEAR' : 'NORMAL-ANSWER')) }).catch(() => {}) })
    try {
      await page.goto('/', { waitUntil: 'domcontentloaded' }); await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30000 }); const consent = page.locator('[data-id="usageAnalyticsConsent"]'); if (await consent.isVisible()) await consent.getByRole('button', { name: 'No thanks', exact: true }).click()
      await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway); await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-only'); await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck(); await page.locator('[data-id="aiStreamingToggle"]').uncheck()
      await page.locator('[data-id="aiModelSelect"]').click(); await page.locator('[data-id="aiModelSelect"]').getByRole('combobox').fill('Custom Model ID'); await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').filter({ hasText: 'Custom Model ID' }).click(); await page.locator('#aiCustomModelInput').fill('qa-model-a')
      await send(page, 'NORMAL-CONTROL'); await expect(page.locator('.chat-content-wrapper')).toContainText('NORMAL-ANSWER'); await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
      await send(page, 'MANUAL-STOP-PENDING'); await expect.poll(() => releases.length).toBe(1); await page.locator('[data-id="aiStopButton"]').click(); await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0); releases[0](); state.manual = await exportChat(page, info, 'manual-stop-control.txt'); expect(state.manual.split('MANUAL-STOP-PENDING')[1]).toContain('Stopped.')
      await send(page, 'MODEL-SWITCH-PENDING'); await expect.poll(() => releases.length).toBe(2); await settings(page, true); await page.locator('#aiCustomModelInput').fill('qa-model-b'); await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0); releases[1](); await settings(page, false)
      state.after = await exportChat(page, info, 'model-switch-history.txt'); state.dom = await page.locator('.chat-content-wrapper').innerText(); state.segment = state.after.split('MODEL-SWITCH-PENDING')[1]?.split('New Chat')[0]; await page.screenshot({ path: info.outputPath('model-switch.png') }); expect(state.after).not.toContain('LATE-SHOULD-NOT-APPEAR'); expect(state.segment, 'Cancelled outcome must remain with the original question before the new-session separator').toContain('Stopped.')

      await page.locator('[data-id="aiToggleEarlierConversations"]').click()
      await expect(page.locator('.ai-response-notice').filter({ hasText: 'Stopped.' })).toHaveCount(2)
      await send(page, 'AFTER-MODEL-SWITCH-NORMAL')
      await expect.poll(() => state.requests.length).toBe(4)
      await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
      await expect(page.locator('.chat-content-wrapper')).toContainText('NORMAL-ANSWER')
      expect(state.requests.at(-1).model).toBe('qa-model-b')
      expect(state.requests.at(-1).messages).toEqual([{ role: 'user', content: 'AFTER-MODEL-SWITCH-NORMAL' }])
      await page.getByTestId('chat-history-oper-trigger').click()
      await page.getByRole('menuitem').filter({ hasText: 'New chat' }).click()
      await send(page, 'EXPLICIT-NEW-CHAT-NORMAL')
      await expect.poll(() => state.requests.length).toBe(5)
      await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
      expect(state.requests.at(-1).messages).toEqual([{ role: 'user', content: 'EXPLICIT-NEW-CHAT-NORMAL' }])
      state.recovered = await exportChat(page, info, 'recovered-history.txt')
      expect(state.recovered).toContain('MODEL-SWITCH-PENDING')
      expect(state.recovered).toContain('EXPLICIT-NEW-CHAT-NORMAL')
    } finally { for (const release of releases)release(); await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(state, null, 2)) }
  })
}
