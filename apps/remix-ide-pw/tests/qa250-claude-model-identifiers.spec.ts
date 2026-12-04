import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import { gotoHome, blockCompilerSources, openAIAdvancedSettings, ensureFilePanel, setEditorText, getEditorText } from './helpers'

const gateway = 'https://qa-claude-model-ids.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
const source = 'pragma solidity ^0.8.0;\ncontract Models {\n  // add an answer variable\n}'
const answer = 'uint256 qaModelAnswer = 42;'

for (const model of ['us.anthropic.claude-opus-5-v1:0', 'claude-opus-5@20260101']) {
  test('QA250 #60 custom model probe and editor requests: ' + model, async ({ page, baseURL }, info) => {
    const origin = new URL(baseURL!).origin
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await blockCompilerSources(page)
    const requests: any[] = []
    await page.route(gateway + '/**', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      const body = route.request().postDataJSON()
      requests.push(body)
      const completion = body.messages[0]?.content.startsWith?.('Synthetic Solidity completion:') || JSON.stringify(body.messages).includes('<prefix>')
      const validSampling = body.model === 'anthropic.claude-sonnet-4-6'
        ? !completion || body.temperature === 0
        : !Object.hasOwn(body, 'temperature')
      if (!validSampling) return route.fulfill({ status: 400, headers, contentType: 'application/json', body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'temperature not supported for this model' } }) })
      const echo = body.tools?.some((tool: any) => tool.name === 'tronide_capability_echo') && body.messages.length === 1
      const message = { id: 'qa-model-id', type: 'message', role: 'assistant', model: body.model, content: echo ? [{ type: 'tool_use', id: 'echo', name: 'tronide_capability_echo', input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' } }] : [{ type: 'text', text: answer }], stop_reason: echo ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
      const events = [
        { type: 'message_start', message: { ...message, content: [] } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
        { type: 'message_stop' }
      ]
      return route.fulfill({ status: 200, headers, contentType: body.stream ? 'text/event-stream' : 'application/json', body: body.stream ? events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') : JSON.stringify(message) })
    })
    await gotoHome(page)
    await page.locator('[data-id="aiModelVendorSelect"]').click()
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^Anthropic$/ }).click()
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-only')
    await page.locator('[data-id="aiModelSelect"]').click()
    await page.locator('[data-id="aiModelSelect"]').getByRole('combobox').fill('Custom Model ID')
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'Custom Model ID' }).click()
    await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Models.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await page.locator('[data-id="treeViewLitreeViewItemModels.sol"]').click()
    for (const current of [model, 'anthropic.claude-sonnet-4-6']) {
      const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
      if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
      await page.locator('#aiCustomModelInput').fill(current)
      await openAIAdvancedSettings(page)
      const before = requests.length
      await page.locator('[data-id="aiCheckCapabilities"]').click()
      for (const capability of ['chat', 'streaming', 'tools', 'completion']) await expect(page.locator(`[data-id="aiCapability-${capability}"]`)).toHaveAttribute('data-status', 'supported')
      expect(requests.length - before).toBe(5)
      if (await header.getAttribute('aria-expanded') === 'true') await header.click()
      await setEditorText(page, source)
      await page.locator('#input .ace_text-input').focus()
      await page.keyboard.press('Control+Space')
      await expect(page.locator('.ace_autocomplete')).toContainText('qaModelAnswer')
      await page.keyboard.press('Escape')
      await page.locator('#input .ace_text-input').focus()
      await page.keyboard.press('ControlOrMeta+Home')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('End')
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+i' : 'Control+i')
      await expect.poll(() => getEditorText(page)).toContain(answer)
      const group = requests.slice(before)
      expect(group).toHaveLength(7)
      expect(group.every(body => body.model === current)).toBe(true)
      const completions = group.filter(body => JSON.stringify(body.messages).includes('<prefix>'))
      expect(completions).toHaveLength(2)
      for (const body of completions) {
        if (current === model) expect(Object.hasOwn(body, 'temperature')).toBe(false)
        else expect(body.temperature).toBe(0)
      }
    }
    await fs.writeFile(info.outputPath('requests.json'), JSON.stringify(requests, null, 2))
    await page.screenshot({ path: info.outputPath('model-completion.png'), fullPage: true })
  })
}
