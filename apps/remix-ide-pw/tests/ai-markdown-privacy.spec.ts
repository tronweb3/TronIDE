import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'

const gateway = 'https://qa-markdown-model.invalid'
const imageHost = 'https://qa-markdown-image.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }

test('AI Markdown keeps images as explicit links while preserving safe rich text', { tag: '@gate' }, async ({ page, baseURL }, info) => {
  test.setTimeout(180000)
  const requests: Array<{ url: string, method: string, type: string }> = []
  const origin = new URL(baseURL!).origin
  let answer = ''
  let modelRequests = 0
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
  // The only image destination is synthetic and fulfilled in this isolated
  // browser. Capture actual automatic requests, never send private data.
  await page.route(imageHost + '/**', route => {
    requests.push({ url: route.request().url(), method: route.request().method(), type: route.request().resourceType() })
    return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' })
  })
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    modelRequests++
    return route.fulfill({
      status: 200,
      headers,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'qa-markdown', type: 'message', role: 'assistant', content: [{ type: 'text', text: answer }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
    })
  })
  await gotoHome(page)
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-only')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await settings.getAttribute('aria-expanded') === 'true') await settings.click()
  const send = async (text: string) => {
    answer = text
    const input = page.locator('.textarea-wrapper textarea')
    await input.fill('Return the synthetic response without contacting other services.')
    const before = modelRequests
    await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
    await page.locator('[data-id="aiSendButton"]').click()
    await expect.poll(() => modelRequests).toBe(before + 1)
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  }
  try {
    await send('NORMAL-CONTROL\n\n```solidity\nuint256 value = 42;\n```\n\n| Key | Value |\n| --- | --- |\n| A | B |\n\n[Docs](https://example.invalid/docs)')
    await expect(page.locator('.chat-content-wrapper')).toContainText('NORMAL-CONTROL')
    await expect(page.locator('.ai-code-block pre')).toHaveText('uint256 value = 42;\n')
    await expect(page.getByRole('region', { name: 'AI response table' }).getByRole('cell', { name: 'B', exact: true })).toBeVisible()
    const docs = page.getByRole('link', { name: 'Docs', exact: true })
    await expect(docs).toHaveAttribute('target', '_blank')
    await expect(docs).toHaveAttribute('rel', 'noopener noreferrer')
    expect(requests).toEqual([])

    // Repeat through two real public chat submissions, not a renderer helper.
    for (const repeat of [1, 2]) {
      const description = `Synthetic diagram ${repeat}`
      const url = `${imageHost}/collect?source=QA_SOURCE_SENTINEL_${repeat}`
      await send(`IMAGE-RESPONSE-${repeat}\n\n![${description}](${url})`)
      await expect(page.locator('.chat-content-wrapper')).toContainText(`IMAGE-RESPONSE-${repeat}`)
      await page.waitForTimeout(400)
      const reply = page.locator('.code-highlight-wrap').last()
      expect.soft(requests, 'Model images must not silently contact third-party hosts').toEqual([])
      await expect.soft(reply.locator('img')).toHaveCount(0)
      await expect.soft(reply.getByRole('link', { name: description, exact: true })).toHaveAttribute('href', url)
    }
    await send(`LINKED-IMAGE-CONTROL\n\n[![Linked docs](${imageHost}/badge.svg)](https://qa-docs.invalid/)`)
    await expect(page.locator('.chat-content-wrapper')).toContainText('LINKED-IMAGE-CONTROL')
    const linkedReply = page.locator('.code-highlight-wrap').last()
    await expect(linkedReply.locator('a')).toHaveCount(1)
    await expect(linkedReply.getByRole('link', { name: 'Linked docs', exact: true })).toHaveAttribute('href', 'https://qa-docs.invalid/')
    await expect(linkedReply.locator('img, a a')).toHaveCount(0)
    expect(requests).toEqual([])
    await send('UNSAFE-CONTROL\n\n![Script](javascript:alert%281%29)\n\n![Data](data:image/svg+xml;base64,PHN2Zy8+)\n\n![Mail](mailto:qa@example.invalid)')
    await expect(page.locator('.chat-content-wrapper')).toContainText('UNSAFE-CONTROL')
    const last = page.locator('.code-highlight-wrap').last()
    await expect.soft(last.locator('img, a[href]')).toHaveCount(0)
    await expect.soft(last).toContainText('Script')
    await expect.soft(last).toContainText('Data')
    await expect.soft(last).toContainText('Mail')
  } finally {
    await info.attach('synthetic-image-requests', { body: JSON.stringify(requests, null, 2), contentType: 'application/json' })
  }
})
