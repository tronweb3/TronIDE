import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, setEditorText, getEditorText } from './helpers'

test('QA192 real keyless loopback Ollama serves chat, suggestions and inline completion', async ({ page }, info) => {
  const model = process.env.TRONIDE_PW_LOCAL_OLLAMA_MODEL
  test.skip(!model, 'Requires an explicitly selected already-installed local model; never downloads one.')
  test.setTimeout(180000)
  const calls: { path: string, status: number }[] = []
  const remoteInference: string[] = []
  await page.route(/\/(?:messages|chat\/completions|responses)(?:\?|$)/, route => {
    if (route.request().url().startsWith('http://127.0.0.1:11434/')) return route.continue()
    remoteInference.push(new URL(route.request().url()).origin)
    return route.abort()
  })
  page.on('response', response => {
    if (response.url().startsWith('http://127.0.0.1:11434/')) calls.push({ path: new URL(response.url()).pathname, status: response.status() })
    else if (/\/messages|\/chat\/completions|\/responses/.test(response.url())) remoteInference.push(new URL(response.url()).origin)
  })
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^Ollama/ }).click()
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('')
  await page.locator('[data-id="aiModelSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'Custom Model ID' }).click()
  await page.locator('[data-id="aiCustomModelInput"]').fill(model!)
  if (await page.locator('[data-id="aiWorkspaceActionsToggle"]').isChecked()) await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'true') await header.click()
  await page.locator('.textarea-wrapper textarea').fill('Reply with a short greeting. Do not use tools.')
  await page.locator('[data-id="aiSendButton"]').click()
  await expect.poll(() => calls.filter(call => call.path.endsWith('/chat/completions') && call.status === 200).length, { timeout: 60000 }).toBeGreaterThan(0)
  await expect(page.locator('[data-id="aiSendButton"]')).toBeVisible({ timeout: 60000 })
  const prefix = 'pragma solidity ^0.8.0;\ncontract LocalCompletion {\n  // Add a pure function returning true.'
  const content = prefix + '\n}'
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'LocalCompletion.sol', mimeType: 'text/plain', buffer: Buffer.from(content) })
  await page.locator('[data-id="treeViewLitreeViewItemLocalCompletion.sol"]').click()
  await setEditorText(page, content)
  await page.evaluate(index => {
    const editor = (document.getElementById('input') as any).editor
    const cursor = editor.session.doc.indexToPosition(index)
    editor.moveCursorToPosition(cursor)
  }, prefix.length)
  await page.locator('#input .ace_text-input').focus()
  await page.keyboard.press('Control+Space')
  // Ace's built-in keywords can appear before the asynchronous AI candidate.
  // Observe the actual loopback response before dismissing the suggestion.
  await expect.poll(() => calls.filter(call => call.path.endsWith('/chat/completions') && call.status === 200).length, { timeout: 60000 }).toBeGreaterThanOrEqual(2)
  await expect(page.locator('.ace_autocomplete')).toBeVisible({ timeout: 60000 })
  await expect(page.locator('.ace_autocomplete')).not.toHaveText('')
  await page.keyboard.press('Escape')
  const before = await getEditorText(page)
  await page.evaluate(index => {
    const editor = (document.getElementById('input') as any).editor
    editor.moveCursorToPosition(editor.session.doc.indexToPosition(index))
  }, prefix.length)
  await page.locator('#input .ace_text-input').focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+i' : 'Control+i')
  await expect.poll(() => getEditorText(page), { timeout: 60000 }).not.toBe(before)
  expect(calls.filter(call => call.path.endsWith('/chat/completions') && call.status === 200).length).toBeGreaterThanOrEqual(3)
  expect(remoteInference).toEqual([])
  await info.attach('real-loopback-provider-responses', { body: JSON.stringify({ model, keyProvided: false, calls, remoteInference }), contentType: 'application/json' })
})
