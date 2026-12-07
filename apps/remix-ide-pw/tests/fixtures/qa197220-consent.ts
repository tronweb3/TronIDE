import { expect, Page } from '@playwright/test'
import { openAIAdvancedSettings, openAISettings } from '../helpers'

const gateway = 'https://qa-consent.invalid/v1'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
type Tool = { name: string, input: any }
export async function configureConsentAI (page: Page, tools: Tool[], streaming: boolean, writes = false, send = true) {
  let probing = true; let turns = 0
  const requests: any[] = []
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    let tool: Tool | undefined
    if (probing) {
      if (body.tool_choice?.type === 'function') tool = { name: 'tronide_capability_echo', input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' } }
    } else { requests.push(body); tool = tools[turns++] }
    const message: any = tool ? { role: 'assistant', tool_calls: [{ id: 'turn-' + turns, index: 0, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.input) } }] } : { role: 'assistant', content: probing ? 'QA-CAPABILITY-OK' : 'QA-RETURNED-DONE' }
    const finishReason = tool ? 'tool_calls' : 'stop'
    const chunks = [{ choices: [{ index: 0, delta: message, finish_reason: finishReason }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }]
    return route.fulfill({ status: 200, headers, contentType: body.stream ? 'text/event-stream' : 'application/json', body: body.stream ? chunks.map(x => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n' : JSON.stringify({ choices: [{ index: 0, message, finish_reason: finishReason }] }) })
  })
  await openAISettings(page)
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^OpenAI$/ }).click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-not-a-key')
  await openAIAdvancedSettings(page)
  if (writes) {
    await page.locator('[data-id="aiCheckCapabilities"]').click()
    await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'supported')
    await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  }
  probing = false
  await page.locator('[data-id="aiContextSelect"] .ant-select').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^None/ }).click()
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await page.locator('[data-id="aiStreamingToggle"]').setChecked(streaming)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  if (!send) return requests
  await page.locator('.textarea-wrapper textarea').fill('Run the synthetic QA steps and report completion.')
  await page.locator('[data-id="aiSendButton"]').click()
  return requests
}
