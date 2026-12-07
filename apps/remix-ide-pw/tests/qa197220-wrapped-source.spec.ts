import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, blockCompilerSources, readSavedFile, openAIAdvancedSettings, openAISettings } from './helpers'
import { publicExpressionFiles } from './fixtures/qa197220-boundaries'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

const source = 'secret = keccak256(abi.encodePacked(v, salt));\npassword = getPassword();\npassword = _password\napiKey = process.env.API_KEY\nsecret = []\npassword = os.environ["PASSWORD"]\nsecret = salt+pepper;'
const safe = {
  'README.md': '```solidity\n' + source + '\n```',
  'notes.md': '`password = _password`',
  'gen.js': 'const source = `\n' + source + '\n`;',
  'gen.py': 'source = """\n' + source + '\n"""',
  'historical.md': '```source\n' + Object.values(publicExpressionFiles).join('\n').replace('password = !enabled\n', '') + '\n```'
}
const privateFiles = {
  'env-template.js': 'const environment = `\nETHERSCAN_API_KEY=' + 'Q'.repeat(34) + '\n`;',
  'env-template.py': 'environment = """\nPASSWORD=qaWrappedCredential\n"""',
  'adjacent.js': safe['gen.js'] + '\nconst apiKey="qaWrappedAdjacent";',
  'fallback.md': '`password = getPassword() || "qaWrappedFallback"`'
}
async function setup (page: Page, name: string, includePrivate = true) {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  const files = includePrivate ? { ...safe, ...privateFiles } : safe
  // Prepare the same isolated persisted fixture as the neighboring privacy
  // suites. Workspace-create icons/CDN loading are not the behavior under test.
  await page.evaluate(({ name, files }) => {
    const fs = (window as any).remixFileSystem; const root = '/.workspaces/' + name
    if (fs.existsSync(root)) throw new Error('Isolated fixture workspace already exists')
    fs.mkdirSync(root)
    for (const [path, content] of Object.entries(files)) fs.writeFileSync(root + '/' + path, content, 'utf8')
  }, { name, files })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await page.locator('#workspacesSelect').selectOption(name)
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
  for (const [path, content] of Object.entries(files)) await expect.poll(() => readSavedFile(page, path)).toBe(content)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
}
async function downloadJson (page: Page, action: () => Promise<unknown>) {
  const downloaded = page.waitForEvent('download', { timeout: 15000 })
  await action()
  return JSON.parse(await readFile((await (await downloaded).path())!, 'utf8'))
}
async function originals (page: Page) {
  for (const [path, content] of Object.entries({ ...safe, ...privateFiles })) expect(await readSavedFile(page, path)).toBe(content)
}
const gateway = 'https://qa-wrapped.invalid/v1'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
type Tool = { name: string, input: any }
async function ai (page: Page, tools: Tool[], streaming: boolean, writes = false) {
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
  await page.locator('.textarea-wrapper textarea').fill('Run the synthetic QA steps and report completion.')
  await page.locator('[data-id="aiSendButton"]').click()
  return requests
}

test('QA197 wrapped source: actual AI reads preserve public source but not embedded credentials', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(120000)
  await setup(page, 'qa197-wrapped')
  const requests = await ai(page, Object.keys({ ...safe, ...privateFiles }).map(path => ({ name: 'read_file', input: { path } })), true)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  const sent = JSON.stringify(requests)
  const results = requests.flatMap(request => request.messages.filter((m: any) => m.role === 'tool').map((m: any) => {
    const parsed = JSON.parse(m.content); const result = parsed?.boundary?.type === 'tronide_untrusted_tool_output' ? parsed.result : parsed
    try { return result.ok ? JSON.parse(result.summary) : null } catch { return null }
  })).filter(Boolean)
  for (const [path, content] of Object.entries(safe)) expect(results).toContainEqual({ path, content })
  for (const sentinel of ['Q'.repeat(34), 'qaWrappedCredential', 'qaWrappedAdjacent', 'qaWrappedFallback']) expect(sent).not.toContain(sentinel)
  await originals(page)
  await info.attach('synthetic-model-requests', { body: sent, contentType: 'application/json' })
})

test('QA220 wrapped source: portable and project downloads preserve exact source and exclude credentials', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(90000)
  await setup(page, 'qa220-wrapped-export')
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const portable = await downloadJson(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  expect(portable.files).toEqual(safe)
  const project = await downloadJson(page, async () => {
    await page.locator('[data-id="landingProjectBundleExport"]').click()
    await page.locator('#modal-footer-ok').click()
  })
  expect(project.source.files).toEqual(safe)
  await originals(page)
  await info.attach('downloaded-project', { body: JSON.stringify(project), contentType: 'application/json' })
})

test('QA220 wrapped source: decrypted backup preserves exact source and excludes credentials', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  await setup(page, 'qa220-wrapped-backup')
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  const card = page.locator('[data-id="encryptedSyncCard"]'); const passphrase = 'synthetic-wrapped-backup-phrase'
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill(passphrase)
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled()
  await card.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Excluded 4 item(s)')
  const queue = await downloadJson(page, () => card.locator('[data-id="encryptedSyncDownload"]').click())
  const payload = await decryptSyncPayload(queue[0].envelope, { passphrase })
  expect(payload.files).toEqual(safe)
  await originals(page)
})

test('QA220 wrapped source: Review editable copy keeps exact bytes and the original workspace', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  await setup(page, 'qa220-wrapped-review', false)
  await openAISettings(page)
  await page.locator('[data-id="aiReviewModeToggle"]').check()
  page.on('dialog', dialog => dialog.type() === 'prompt' ? dialog.accept('qa220wrapped') : dialog.accept())
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(/^qa220wrapped-copy-/)
  for (const [path, content] of Object.entries(safe)) expect(await readSavedFile(page, path)).toBe(content)
  await page.reload()
  await expect.poll(() => readSavedFile(page, 'README.md')).toBe(safe['README.md'])
  await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await page.locator('#workspacesSelect').selectOption('qa220-wrapped-review')
  for (const [path, content] of Object.entries(safe)) expect(await readSavedFile(page, path)).toBe(content)
})

test('QA220 wrapped source: DApp check accepts a source template and rejects an adjacent credential with recovery', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await card.locator('[data-id="dappContractName"]').fill('Counter')
  await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }]))
  page.on('dialog', dialog => dialog.accept())
  await card.locator('[data-id="dappGenerate"]').click()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const original = await readSavedFile(page, 'tronide-dapp/app.js')
  for (const [extra, valid] of [[safe['gen.js'], true], [privateFiles['adjacent.js'], false], [safe['gen.js'], true]] as const) {
    await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/app.js', content, 'utf8'), original + '\n' + extra)
    await card.locator('[data-id="dappInspect"]').click()
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText(valid ? 'Project files checked: 6 files' : 'Invalid DApp project')
    if (valid) await expect(card.locator('[data-id="dappOpenPreview"]')).toBeEnabled()
    else await expect(card.locator('[data-id="dappOpenPreview"]')).toBeDisabled()
  }
})
