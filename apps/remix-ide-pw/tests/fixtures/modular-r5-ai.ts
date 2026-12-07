import { expect, Page, Route } from '@playwright/test'
import { openAIAdvancedSettings } from '../helpers'
export const GW = 'https://tron-pw-gateway.mock'
export const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*'
}

export async function setKeyAndGateway(page: Page) {
  await page.locator('[data-id="aiBaseUrlInput"]').fill(GW)
  await page.locator('[data-id="aiApiKeyInput"]').fill('sk-gw-shortkey-123')
}

// Write tools are deliberately hidden until a model passes the capability
// probe. Exercise that UI gate without consuming the business mock's turns.
export async function verifyMockToolCapability(page: Page) {
  const probe = async (route: Route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const body = route.request().postDataJSON()
    const echo =
      body.tools?.some((tool: any) => tool.name === 'tronide_capability_echo') &&
      !body.messages?.some((message: any) => message.content?.some?.((item: any) => item.type === 'tool_result'))
    const message = {
      id: 'qa-capability',
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: echo
        ? [
            {
              type: 'tool_use',
              id: 'echo',
              name: 'tronide_capability_echo',
              input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' }
            }
          ]
        : [{ type: 'text', text: 'QA-CAPABILITY-OK' }],
      stop_reason: echo ? 'tool_use' : 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 }
    }
    const events = [
      { type: 'message_start', message: { ...message, content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'QA-CAPABILITY-OK' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' }
    ]
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: body.stream ? 'text/event-stream' : 'application/json',
      body: body.stream
        ? events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
        : JSON.stringify(message)
    })
  }
  await page.route(GW + '/**', probe)
  await openAIAdvancedSettings(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'supported')
  await page.unroute(GW + '/**', probe)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
}
export async function ask(page: Page, q: string) {
  await page.locator('.textarea-wrapper textarea').fill(q)
  await page.locator('.textarea-wrapper textarea').press('Enter')
}
