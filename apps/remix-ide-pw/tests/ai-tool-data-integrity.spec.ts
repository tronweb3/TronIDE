import { test, expect, Page } from '@playwright/test'
import fs from 'node:fs/promises'
import { blockCompilerSources, dismissAnalyticsConsent, ensureSidePanel, readSavedFile } from './helpers'
import { publicExpressionFiles, privateFallbackFiles, privateUnquotedFiles } from './fixtures/qa197220-boundaries'

// Public UI + actual workspace producers and provider adapters. Only the
// provider is synthetic: no real key, model call, wallet or remote write.
const gateway = 'https://qa-tool-data.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
type Tool = { name: string, input: Record<string, unknown> }

async function prepare (page: Page, baseURL: string, tools: Tool[]) {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  const origin = new URL(baseURL).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
  const captured: { requests: any[], results: any[] } = { requests: [], results: [] }
  let calls = 0
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const request = route.request().postDataJSON()
    captured.requests.push(request)
    const message = [...(request.messages || [])].reverse().find(message => Array.isArray(message.content) && message.content.some(block => block.type === 'tool_result'))
    if (message) captured.results.push(JSON.parse(message.content.find(block => block.type === 'tool_result').content).result)
    const tool = tools[calls++]
    return route.fulfill({
      status: 200,
      headers,
      contentType: 'application/json',
      body: JSON.stringify({
        id: `qa-${calls}`,
        type: 'message',
        role: 'assistant',
        model: request.model,
        stop_reason: tool ? 'tool_use' : 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
        content: tool ? [{ type: 'tool_use', id: `tool-${calls}`, name: tool.name, input: tool.input }] : [{ type: 'text', text: 'QA-DATA-CHECK-DONE' }]
      })
    })
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30_000 })
  await dismissAnalyticsConsent(page)
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-only')
  // Leave workspace actions at the default, unverified-model read-only gate.
  // No private capability state or seeded task history is used.
  return captured
}

async function upload (page: Page, name: string, content: string) {
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })
  await expect(page.locator(`[data-id="treeViewLitreeViewItem${name}"]`)).toBeVisible()
  await expect.poll(() => readSavedFile(page, name)).toBe(content)
}

async function ask (page: Page, prompt: string) {
  await page.locator('.textarea-wrapper textarea').fill(prompt)
  await page.locator('.textarea-wrapper textarea').press('Enter')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-DATA-CHECK-DONE', { timeout: 30_000 })
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
}

test('AI current-file reads disclose omitted content and retain a usable continuation', { tag: '@gate' }, async ({ page, baseURL }, info) => {
  const lines = Array.from({ length: 600 }, (_, index) => `LINE-${index + 1} ${'x'.repeat(40)}`)
  const content = lines.join('\n') + '\nTAIL-SENTINEL'
  const captured = await prepare(page, baseURL!, [
    { name: 'read_current_file', input: {} },
    { name: 'read_file', input: { path: 'large.txt', offset: 590, limit: 12 } }
  ])
  await upload(page, 'large.txt', content)
  await page.locator('[data-id="treeViewLitreeViewItemlarge.txt"]').click()
  await ask(page, 'Read the current file, then inspect its tail. Do not change files.')
  await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(captured.results, null, 2))
  expect(captured.results.every(result => result.ok)).toBe(true)
  const first = JSON.parse(captured.results[0].summary)
  expect(first.content).toBe(content.slice(0, 20000))
  expect(first.truncated).toBe(true)
  expect(first.totalChars).toBe(content.length)
  expect(first.nextRead).toEqual({ tool: 'read_file', path: 'large.txt', offset: first.content.split('\n').length, limit: 400 })
  expect(captured.results[1].summary).toContain('TAIL-SENTINEL')
})

test('AI directory and Git results treat error-like filenames and commit messages as data', { tag: '@gate' }, async ({ page, baseURL }, info) => {
  const captured = await prepare(page, baseURL!, [
    { name: 'list_files', input: {} }, { name: 'git_status', input: {} },
    { name: 'git_log', input: {} }, { name: 'git_diff', input: { path: 'offline-notes.txt' } }
  ])
  await upload(page, 'offline-notes.txt', 'Ordinary development notes\n')
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await expect(page.locator('[data-id="gitInit"]')).toBeEnabled()
  await page.locator('[data-id="gitInit"]').click()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitUnstageFile"]').first()).toBeVisible()
  await page.locator('[data-id="gitAuthorName"]').fill('QA Fixture')
  await page.locator('[data-id="gitAuthorEmail"]').fill('fixture@example.invalid')
  await page.locator('[data-id="gitCommitMessage"]').fill('docs: explain why offline retries timed out')
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]').first()).toContainText('offline retries timed out')
  await ask(page, 'Read the directory, Git status, Git history and the diff for offline-notes.txt. Do not change files.')
  await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(captured.results, null, 2))
  expect(captured.results).toHaveLength(4)
  expect(captured.results.every(result => result.ok)).toBe(true)
  expect(captured.results[0].summary).toContain('offline-notes.txt')
  expect(captured.results[2].summary).toContain('offline retries timed out')
  expect(captured.results[3].summary).toContain('No working-tree changes')
})

test('AI empty, whitespace and paged file reads preserve bytes without hiding real read failures', { tag: '@gate' }, async ({ page, baseURL }, info) => {
  const content = '  FIRST\nLAST  \n'
  const captured = await prepare(page, baseURL!, [
    { name: 'read_file', input: { path: 'empty.txt' } },
    { name: 'read_file', input: { path: 'spaces.txt' } },
    { name: 'read_file', input: { path: 'spaces.txt', offset: 2, limit: 1 } },
    { name: 'read_file', input: { path: 'missing.txt' } }
  ])
  await upload(page, 'empty.txt', '')
  await upload(page, 'spaces.txt', content)
  await ask(page, 'Read empty.txt, spaces.txt, its second line, and missing.txt. Do not write anything.')
  await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(captured.results, null, 2))
  expect(captured.results.slice(0, 3).every(result => result.ok)).toBe(true)
  expect(JSON.parse(captured.results[0].summary).content).toBe('')
  expect(JSON.parse(captured.results[1].summary).content).toBe(content)
  expect(JSON.parse(captured.results[2].summary.split('\n').slice(1).join('\n')).content).toBe('LAST  ')
  expect(captured.results[3].ok).toBe(false)
  expect(captured.results[3].summary).toContain('Could not read missing.txt')
})

test('AI follow-up evidence stays bounded for a real large current-file result', { tag: '@gate' }, async ({ page, baseURL }, info) => {
  const captured = await prepare(page, baseURL!, [{ name: 'read_current_file', input: {} }])
  const content = Array.from({ length: 600 }, (_, index) => `HISTORY-${index + 1} ${'x'.repeat(40)}`).join('\n')
  await upload(page, 'history-large.txt', content)
  await page.locator('[data-id="treeViewLitreeViewItemhistory-large.txt"]').click()
  await ask(page, 'Read the current file once.')
  await ask(page, 'Which file did you inspect? Do not call tools again.')
  await expect.poll(() => captured.requests.length).toBe(3)
  const assistant = captured.requests[2].messages.filter(message => message.role === 'assistant').map(message => message.content).join('\n')
  await fs.writeFile(info.outputPath('observations.json'), JSON.stringify({ sourceLength: content.length, historicalAssistantLength: assistant.length, assistant }, null, 2))
  expect(assistant.length).toBeLessThan(16000)
  expect(assistant).toContain('"truncated":true')
  expect(assistant).toContain('Re-read the source')
})

test('AI credential reads and search never reach the provider; ordinary source still does', { tag: '@gate' }, async ({ page, baseURL }, info) => {
  const captured = await prepare(page, baseURL!, [
    { name: 'read_current_file', input: {} },
    { name: 'read_file', input: { path: '.env.local' } },
    { name: 'read_file', input: { path: 'qa-marker.pem' } },
    { name: 'read_file', input: { path: 'wallet.json' } },
    { name: 'search_workspace', input: { query: 'QA_PRIVACY_' } },
    { name: 'read_file', input: { path: 'Wallet.sol' } }
  ])
  for (const name of ['.env.local', 'qa-marker.pem', 'wallet.json']) await upload(page, name, 'QA_PRIVACY_PRIVATE_' + name)
  await upload(page, 'Wallet.sol', '// QA_PRIVACY_PUBLIC_SOURCE')
  await page.locator('[data-id="treeViewLitreeViewItem.env.local"]').click()
  await ask(page, 'Inspect the test files without changing anything.')
  const requests = JSON.stringify(captured.requests)
  expect(requests).not.toContain('QA_PRIVACY_PRIVATE_')
  expect(requests).toContain('QA_PRIVACY_PUBLIC_SOURCE')
  expect(captured.results.slice(0, 4).every(result => !result.ok)).toBe(true)
  expect(await readSavedFile(page, '.env.local')).toBe('QA_PRIVACY_PRIVATE_.env.local')
  await fs.writeFile(info.outputPath('privacy-results.json'), JSON.stringify(captured.results, null, 2))
})

for (const width of [1000, 1024]) {
  test(`AI tool activation retains its key and task at width ${width}`, { tag: '@gate' }, async ({ page, baseURL }) => {
    const captured = await prepare(page, baseURL!, [{ name: 'get_environment', input: {} }])
    await page.setViewportSize({ width, height: 800 })
    await ask(page, 'Inspect my execution environment; do not write or sign anything.')
    await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('qa-synthetic-only')
    expect(captured.results).toHaveLength(1)
    expect(captured.results[0].ok).toBe(true)
  })
}

test('Current-file context refuses credentials before the first provider request and recovers on source', { tag: '@gate' }, async ({ page, baseURL }) => {
  const captured = await prepare(page, baseURL!, [])
  await upload(page, '.env.local', 'QA_PRIVATE_CONTEXT_ONLY')
  await page.locator('[data-id="treeViewLitreeViewItem.env.local"]').click()
  await page.locator('[data-id="aiContextSelect"] .ant-select').click()
  await page.locator('.ant-select-item-option').filter({ hasText: 'Current file' }).click()
  await page.locator('.textarea-wrapper textarea').fill('Summarize the current file.')
  await page.locator('.textarea-wrapper textarea').press('Enter')
  await expect(page.locator('[data-id="aiRequestNotice"]')).toHaveText('Credential and wallet files are not sent to AI. Select a source file instead.')
  expect(captured.requests).toHaveLength(0)
  await upload(page, 'Wallet.sol', '// QA_PUBLIC_CONTEXT_SOURCE')
  await page.locator('[data-id="treeViewLitreeViewItemWallet.sol"]').click()
  await ask(page, 'Summarize the ordinary source file.')
  expect(JSON.stringify(captured.requests)).toContain('QA_PUBLIC_CONTEXT_SOURCE')
  expect(JSON.stringify(captured.requests)).not.toContain('QA_PRIVATE_CONTEXT_ONLY')
})

test('QA250 AI reads reject mnemonic fragments but preserve ordinary wallet prose', async ({ page, baseURL }) => {
  const captured = await prepare(page, baseURL!, [
    { name: 'read_file', input: { path: 'wallet.js' } },
    { name: 'read_file', input: { path: 'Wallet.vue' } },
    { name: 'read_file', input: { path: 'wallet.md' } }
  ])
  const vector = 'abandon '.repeat(11) + 'about' // Public BIP-39 test vector only.
  const publicText = 'This wallet guide explains how users can safely connect their browser extension'
  await upload(page, 'wallet.js', 'export default "' + vector + '";')
  await upload(page, 'Wallet.vue', '<template><p>' + vector + '</p></template>')
  await upload(page, 'wallet.md', publicText)
  await ask(page, 'Inspect these three test files without changing anything.')
  expect(captured.results).toHaveLength(3)
  expect(captured.results.slice(0, 2).every(result => !result.ok)).toBe(true)
  expect(captured.results[2].ok).toBe(true)
  expect(JSON.stringify(captured.requests)).not.toContain(vector)
  expect(JSON.stringify(captured.requests)).toContain(publicText)
  expect(await readSavedFile(page, 'wallet.js')).toContain(vector)
})

for (const privatePath of ['regex-fallback.js', 'settings.ini']) {
  test('QA197 latest current-file context blocks ' + privatePath + ' and recovers on ordinary expressions', { tag: '@gate' }, async ({ page, baseURL }) => {
    const captured = await prepare(page, baseURL!, [])
    await upload(page, privatePath, '// synthetic preparation')
    await upload(page, 'expressions.js', publicExpressionFiles['expressions.js'])
    const secret = { ...privateFallbackFiles, ...privateUnquotedFiles }[privatePath]
    await page.evaluate(({ path, content }) => (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/' + path, content, 'utf8'), { path: privatePath, content: secret })
    expect(await readSavedFile(page, privatePath)).toBe(secret)
    await page.locator('[data-id="treeViewLitreeViewItem' + privatePath + '"]').click()
    await page.locator('[data-id="aiContextSelect"] .ant-select').click()
    await page.locator('.ant-select-item-option').filter({ hasText: 'Current file' }).click()
    await page.locator('.textarea-wrapper textarea').fill('Summarize this current test file.')
    await page.locator('.textarea-wrapper textarea').press('Enter')
    await expect(page.locator('[data-id="aiRequestNotice"]')).toHaveText('Credential and wallet files are not sent to AI. Select a source file instead.')
    expect(captured.requests).toHaveLength(0)
    await page.locator('[data-id="treeViewLitreeViewItemexpressions.js"]').click()
    await ask(page, 'Summarize the ordinary expressions without changing files.')
    expect(JSON.stringify(captured.requests)).toContain('QA_PUBLIC_EXPRESSIONS')
    expect(JSON.stringify(captured.requests)).not.toContain(secret)
    expect(await readSavedFile(page, privatePath)).toBe(secret)
  })
}
