import { test, expect, Page } from '@playwright/test'
import { aiModelVendor } from '../../../libs/remix-code-reader/src/services/aiModelCatalog.js'
import { gotoHome, ensureFilePanel, blockCompilerSources, setEditorText, getEditorText } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

const gateway = 'https://qa192-completion.invalid'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
async function openSource (page: Page) {
  await ensureFilePanel(page)
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await setEditorText(page, 'pragma solidity ^0.8.0;\ncontract Completion {\n  // add an answer variable\n}')
}
async function suggest (page: Page) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'true') await header.click()
  await page.locator('#input .ace_text-input').focus()
  await page.keyboard.press('Control+Space')
  await expect(page.locator('.ace_autocomplete')).toContainText('qa192Answer')
  await page.keyboard.press('Escape')
}

for (const model of aiModelVendor.Anthropic.models) test(`QA192 preset completion and probe: ${model.value}`, { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  const requests: any[] = []
  page.on('request', request => { if (request.url().startsWith(gateway) && request.method() === 'POST') requests.push(request.postDataJSON()) })
  await page.route(gateway + '/**', route => route.request().method() === 'OPTIONS' ? route.fulfill({ status: 204, headers: cors }) : route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text: 'uint256 qa192Answer = 42;' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) }))
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^Anthropic$/ }).click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-not-a-paid-key')
  await page.locator('[data-id="aiModelSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: model.label }).getByText(model.label, { exact: true }).click()
  await verifySyntheticToolCapabilities(page, gateway)
  await openSource(page); await suggest(page)
  expect(requests.some(body => JSON.stringify(body).includes('<prefix>'))).toBe(true)
  for (const body of requests) {
    expect(body.model).toBe(model.value)
    if (!['claude-sonnet-4-6', 'claude-haiku-4-5-20251001'].includes(model.value)) expect(body.temperature).toBeUndefined()
  }
})

test('QA192 keyless Ollama editor suggestion and inline request reach only loopback', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  const requests: any[] = []
  await page.route('http://127.0.0.1:11434/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    requests.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'uint256 qa192Answer = 42;' }, finish_reason: 'stop' }] }) })
  })
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^Ollama/ }).click()
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('')
  await openSource(page); await suggest(page)
  await page.locator('#input .ace_text-input').focus()
  await page.keyboard.press('ControlOrMeta+Home'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('End')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+i' : 'Control+i')
  await expect.poll(() => getEditorText(page)).toContain('uint256 qa192Answer = 42;')
  expect(requests.length).toBeGreaterThanOrEqual(2)
})
