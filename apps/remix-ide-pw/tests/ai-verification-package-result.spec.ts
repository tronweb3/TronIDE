import { test, expect, Page, Route } from '@playwright/test'
import fs from 'node:fs/promises'
import { dismissAnalyticsConsent, ensureSidePanel, openAIAdvancedSettings } from './helpers'

const gateway = 'https://qa-verification-package.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
const address = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const target = `.verification/Storage-${address}.json`

async function readPackage (page: Page) {
  return page.evaluate(path => {
    try {
      const workspace = (document.querySelector('[data-id="workspacesSelect"]') as HTMLSelectElement)?.value || 'default_workspace'
      return (window as any).remixFileSystem.readFileSync(`.workspaces/${workspace}/${path}`, 'utf8')
    } catch { return null }
  }, target)
}

// Pass the real public capability probe. This only mocks the model response,
// never private capability state or the actual verification/file producers.
async function verifyCapabilities (page: Page) {
  const probe = async (route: Route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    const echo = body.tools?.some((tool: any) => tool.name === 'tronide_capability_echo') && !body.messages?.some((message: any) => message.content?.some?.((item: any) => item.type === 'tool_result'))
    const message = {
      id: 'qa-capability',
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: echo ? [{ type: 'tool_use', id: 'echo', name: 'tronide_capability_echo', input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' } }] : [{ type: 'text', text: 'QA-CAPABILITY-OK' }],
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
    return route.fulfill({ status: 200, headers, contentType: body.stream ? 'text/event-stream' : 'application/json', body: body.stream ? events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') : JSON.stringify(message) })
  }
  await page.route(gateway + '/**', probe)
  await openAIAdvancedSettings(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'supported')
  await page.unroute(gateway + '/**', probe)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
}

test('AI verification package reports canonical success only after the approved file is saved', { tag: '@gate' }, async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  const origin = new URL(baseURL!).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30_000 })
  await dismissAnalyticsConsent(page)
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  const compiler = page.locator('#versionSelector')
  await expect(compiler).toBeEnabled()
  if (await compiler.inputValue() !== 'builtin') await compiler.selectOption('builtin')
  const compile = page.locator('[data-id="compilerContainerCompileBtn"]')
  await expect(compile).toBeEnabled({ timeout: 60_000 })
  await compile.click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Storage', { timeout: 60_000 })
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-only')
  await verifyCapabilities(page)

  const results: any[] = []
  let calls = 0
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    const result = body.messages?.flatMap((message: any) => Array.isArray(message.content) ? message.content : []).findLast((block: any) => block.type === 'tool_result')
    if (result) results.push(JSON.parse(result.content).result)
    const content = calls++ ? [{ type: 'text', text: 'QA-VERIFICATION-PACKAGE-DONE' }] : [{ type: 'tool_use', id: 'prepare', name: 'prepare_verification', input: { address, network: 'nile' } }]
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ id: `qa-${calls}`, type: 'message', role: 'assistant', model: body.model, content, stop_reason: calls === 1 ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  await page.locator('.textarea-wrapper textarea').fill('Prepare the local verification package for the compiled Storage contract. Save only after I approve.')
  await page.locator('.textarea-wrapper textarea').press('Enter')
  const modal = page.locator('.ant-modal-confirm').filter({ hasText: target })
  await expect(modal).toBeVisible({ timeout: 25_000 })
  expect(await readPackage(page)).toBeNull()
  await modal.locator('.ant-btn-primary').click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-VERIFICATION-PACKAGE-DONE', { timeout: 30_000 })
  const saved = await readPackage(page)
  await fs.writeFile(info.outputPath('observations.json'), JSON.stringify({ target, saved, result: results[0] }, null, 2))
  expect(saved).toContain('standardJsonInput')
  expect(saved).toContain(address)
  expect(saved).toContain('"network": "Nile"')
  const parsed = JSON.parse(saved!)
  expect(parsed.contractAddress).toBe(address)
  expect(parsed.standardJsonInput.language).toBe('Solidity')
  expect(parsed.standardJsonInput.sources['contracts/1_Storage.sol'].content).toContain('contract Storage')
  expect(results).toHaveLength(1)
  expect(results[0].summary).toContain('Verification package ready for Storage')
  expect(results[0].ok).toBe(true)
  expect(results[0].code).toBe('OK')
})
