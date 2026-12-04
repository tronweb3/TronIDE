import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, blockCompilerSources, readSavedFile, openAIAdvancedSettings, openAISettings } from './helpers'
import { publicExpressionFiles } from './fixtures/qa197220-boundaries'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

const source = 'secret = () => vault.get()\nsecret = {\n value: config.value\n}\nsecret = typeof x\nsecret = lambda: vault()\npassword = a if b else c\npassword = (char*)malloc(32);\npassword = *p;\npassword = new char[32];\npassword = process.env.PASSWORD!\nsecret = delete x\npassword = <string>x;\npassword = yield take()\npassword = None\nsecret = 0;\npassword = form?.password\nsecret = [a, b]\nsecret = keccak256(abi.encodePacked(v, salt));\npassword = getPassword();\npassword = _password\napiKey = process.env.API_KEY\nsecret = []\npassword = os.environ["PASSWORD"]\nsecret = salt+pepper;'
const safe = {
  'config.env.ts': 'apiKey: process.env.API_KEY,',
  'jest.env.js': 'process.env.API_KEY = process.env.CI_API_KEY || ""',
  'README.md': '```solidity\n' + source + '\n```',
  'notes.md': '`password = None`',
  'gen.js': 'const source = `\n' + source + '\n`;',
  'gen.py': 'source = """\n' + source + '\n"""',
  'historical.md': '```source\n' + Object.values(publicExpressionFiles).join('\n').replace('password = !enabled\n', '') + '\n```'
}
const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJxYS1zeW50aGV0aWMifQ.c3ludGhldGljLXNpZ25hdHVyZQ'
const privateFiles = {
  'arrow.js': 'const source = `secret = () => "qa-synthetic-return"`',
  'lambda.py': 'source = """secret = lambda: "qa-synthetic-return"\n"""',
  'object.js': 'const source = `secret = {\npassword: "qa-synthetic-object"\n}`',
  'numeric.md': 'PASSWORD=902610281',
  'numeric-template.js': 'const value = `API_KEY=0x' + 'ab'.repeat(16) + '`;',
  'unary.txt': 'PASSWORD=-QaMarkerSynthetic',
  'env-template.js': 'const environment = `\nACCESS_TOKEN=' + jwt + '\n`;',
  'env-template.py': 'environment = """\nAPI_KEY=' + jwt + '\n"""',
  'adjacent.js': safe['gen.js'] + '\nconst apiKey="qaReturnedAdjacent";',
  'fallback.md': '`password = form?.password || "qaReturnedFallback"`',
  'application.properties': 'password=qaReturnedProperties',
  Makefile: 'API_KEY = qaReturnedMakefile',
  'config.toml': 'password=qaReturnedToml',
  'notes.rst': 'password=qaReturnedRst',
  'notes.adoc': 'password=qaReturnedAdoc',
  'docker-compose.yml': 'services:\n  app:\n    environment:\n      - API_KEY=qaReturnedYaml',
  'settings.env.example': 'password=qaReturnedEnvExample'
}

async function setup (page: Page, name: string, includePrivate = true) {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  const files = includePrivate ? { ...safe, ...privateFiles } : safe
  // Prepare only an isolated test fixture through the real persisted filesystem.
  // Workspace-creation dialogs are not the privacy-consumer behavior under test.
  await page.evaluate(({ name, files }) => {
    const fs = (window as any).remixFileSystem
    const root = '/.workspaces/' + name
    if (fs.existsSync(root)) throw new Error('Isolated fixture workspace already exists')
    fs.mkdirSync(root)
    for (const [path, content] of Object.entries(files)) fs.writeFileSync(root + '/' + path, content, 'utf8')
  }, { name, files })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await expect(page.locator('#workspacesSelect option').filter({ hasText: new RegExp('^' + name + '$') })).toHaveCount(1)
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
async function ai (page: Page, tools: Tool[], streaming: boolean, writes = false, send = true) {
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

for (const group of ['source', 'credentials', 'formats'] as const) {
  test(`QA197 late return: actual AI reads preserve public source but not ${group} credentials`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(120000)
    await setup(page, 'qa197-wrapped')
    const publicPaths = group === 'source' ? Object.keys(safe) : ['README.md']
    const privatePaths = Object.keys(privateFiles).slice(group === 'source' ? 0 : group === 'credentials' ? 4 : 10, group === 'source' ? 4 : group === 'credentials' ? 10 : undefined)
    const requests = await ai(page, [...publicPaths, ...privatePaths].map(path => ({ name: 'read_file', input: { path } })), true)
    // Bare typeof/delete/dereference examples are ambiguous under the approved
    // file-review policy. Keep their exact bytes, but never silently send them.
    for (const path of publicPaths.filter(path => ['README.md', 'gen.js', 'gen.py'].includes(path))) {
      const approval = reviewModal(page).filter({ hasText: 'File: ' + path })
      await expect(approval.locator('[data-id="ai-tool-approval-body"]')).toContainText(path)
      const digest = await approval.locator('[data-id="ai-tool-approval-body"]').getAttribute('data-approval-sha256')
      const before = requests.flatMap(r => r.messages.filter((m: any) => m.role === 'tool').map((m: any) => {
        try { return JSON.parse((JSON.parse(m.content)?.boundary?.type === 'tronide_untrusted_tool_output' ? JSON.parse(m.content).result : JSON.parse(m.content)).summary) } catch { return null }
      }))
      expect(before).not.toContainEqual({ path, content: safe[path] })
      await approval.getByRole('button', { name: 'Send this file', exact: true }).click()
      await expect(page.locator('[data-approval-sha256="' + digest + '"]')).toHaveCount(0)
    }
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    const sent = JSON.stringify(requests)
    const results = requests.flatMap(request => request.messages.filter((m: any) => m.role === 'tool').map((m: any) => {
      const parsed = JSON.parse(m.content); const result = parsed?.boundary?.type === 'tronide_untrusted_tool_output' ? parsed.result : parsed
      try { return result.ok ? JSON.parse(result.summary) : null } catch { return null }
    })).filter(Boolean)
    for (const path of publicPaths) expect(results).toContainEqual({ path, content: safe[path] })
    for (const path of privatePaths) expect(results.find(result => result.path === path)).toBeUndefined()
    for (const sentinel of [jwt, '902610281', '0x' + 'ab'.repeat(16), 'QaMarkerSynthetic', 'qa-synthetic-return', 'qa-synthetic-object', 'qa.marker.literal', 'qaReturnedAdjacent', 'qaReturnedFallback', 'qaReturnedProperties', 'qaReturnedMakefile', 'qaReturnedToml', 'qaReturnedRst', 'qaReturnedAdoc', 'qaReturnedYaml', 'qaReturnedEnvExample']) expect(sent).not.toContain(sentinel)
    await originals(page)
    await info.attach('synthetic-model-requests', { body: sent, contentType: 'application/json' })
  })
}

test('QA220 late return: portable and project downloads preserve exact source and exclude credentials', { tag: '@gate' }, async ({ page }, info) => {
  test.setTimeout(90000)
  await setup(page, 'qa220-wrapped-export')
  const exported = { ...safe, 'review.js': 'const example = `API_KEY=config.token`' }
  await page.evaluate(() => (window as any).remixFileSystem.writeFileSync('/.workspaces/qa220-wrapped-export/review.js', 'const example = `API_KEY=config.token`', 'utf8'))
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const portable = await downloadJson(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  expect(portable.files).toEqual(exported)
  await expect(page.locator('[data-shared="tooltipPopup"]').last()).toContainText('review.js')
  await expect(page.locator('[data-shared="tooltipPopup"]').last()).toContainText('Included files to review')
  const artifact = JSON.stringify({ abi: [], note: '公开 artifact' })
  await page.evaluate(artifact => {
    const fs = (window as any).remixFileSystem
    fs.mkdirSync('/.workspaces/qa220-wrapped-export/artifacts')
    fs.writeFileSync('/.workspaces/qa220-wrapped-export/artifacts/Public.json', artifact, 'utf8')
    fs.writeFileSync('/.workspaces/qa220-wrapped-export/artifacts/Private.json', 'apiKey="qaArtifactCredential"', 'utf8')
  }, artifact)
  const project = await downloadJson(page, async () => {
    await page.locator('[data-id="landingProjectBundleExport"]').click()
    await page.locator('#modal-footer-ok').click()
  })
  expect(project.source.files).toEqual(exported)
  await expect(page.locator('[data-shared="tooltipPopup"]').last()).toContainText('review.js')
  expect(Object.keys(project.artifacts)).toEqual(['artifacts/Public.json'])
  expect(Buffer.from(project.artifacts['artifacts/Public.json'], 'base64').toString('utf8')).toBe(artifact)
  expect(JSON.stringify(project)).not.toContain('qaArtifactCredential')
  await originals(page)
  await info.attach('downloaded-project', { body: JSON.stringify(project), contentType: 'application/json' })
})

test('QA220 late return: decrypted backup preserves exact source and excludes credentials', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  await setup(page, 'qa220-wrapped-backup')
  await page.evaluate(() => (window as any).remixFileSystem.writeFileSync('/.workspaces/qa220-wrapped-backup/review.js', 'const example = `API_KEY=config.token`', 'utf8'))
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  const card = page.locator('[data-id="encryptedSyncCard"]'); const passphrase = 'synthetic-wrapped-backup-phrase'
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill(passphrase)
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled()
  await card.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Excluded ' + Object.keys(privateFiles).length + ' item(s)')
  const queue = await downloadJson(page, () => card.locator('[data-id="encryptedSyncDownload"]').click())
  const payload = await decryptSyncPayload(queue[0].envelope, { passphrase })
  expect(payload.files).toEqual({ ...safe, 'review.js': 'const example = `API_KEY=config.token`' })
  await expect(card.locator('[data-id="encryptedSyncOmissions"]')).toContainText('review.js')
  await expect(card.locator('[data-id="encryptedSyncOmissions"]')).toContainText('Included files to review')
  await originals(page)
})

test('QA220 late return: Review editable copy keeps exact bytes and the original workspace', { tag: '@gate' }, async ({ page }) => {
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

test('QA220 late return: DApp check accepts a source template and rejects an adjacent credential with recovery', { tag: '@gate' }, async ({ page }) => {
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
  for (const [extra, valid] of [[safe['gen.js'], true], ['const example = `API_KEY=config.token`', true], [privateFiles['env-template.js'], false], [privateFiles['env-template.py'], false], [privateFiles['adjacent.js'], false], [safe['gen.js'], true]] as const) {
    await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/app.js', content, 'utf8'), original + '\n' + extra)
    await card.locator('[data-id="dappInspect"]').click()
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText(valid ? 'Project files checked: 6 files' : 'Invalid DApp project')
    if (extra === 'const example = `API_KEY=config.token`') await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Ambiguous credential-like expression')
    if (valid) await expect(card.locator('[data-id="dappOpenPreview"]')).toBeEnabled()
    else await expect(card.locator('[data-id="dappOpenPreview"]')).toBeDisabled()
  }
})

test('QA220 late return: artifact collector chunk failure aborts download and explicit retry recovers', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(60000)
  await setup(page, 'qa220-artifact-load', false)
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  let loads = 0; let downloads = 0
  page.on('download', () => { downloads++ })
  const pattern = /project-artifacts\.[a-f0-9]+\.js/
  await page.route(pattern, route => { loads++; return route.abort('failed') })
  await page.locator('[data-id="landingProjectBundleExport"]').click()
  await page.locator('#modal-footer-ok').click()
  await expect.poll(() => loads).toBe(1)
  await expect(page.locator('[data-shared="tooltipPopup"]').last()).toContainText(/Loading chunk|Failed to fetch|load/i)
  expect(downloads).toBe(0)
  for (const [path, content] of Object.entries(safe)) expect(await readSavedFile(page, path)).toBe(content)
  await page.unroute(pattern)
  const project = await downloadJson(page, async () => {
    await page.locator('[data-id="landingProjectBundleExport"]').click()
    await page.locator('#modal-footer-ok').click()
  })
  expect(project.source.files).toEqual(safe)
  expect(project.artifacts).toEqual({})
  expect(downloads).toBe(1)
})

const reviewSource = 'const example = `API_KEY=qa.marker.literal  # prod\nPASSWORD=qamarkerHunter2;\nPASSWORD=!QaMarkerSynthetic\npassword=x!`\n// QA_FILE_REVIEW_SENTINEL'
async function putReviewFile (page: Page, workspace: string, path = 'review.js', content = reviewSource) {
  await page.evaluate(({ workspace, path, content }) => (window as any).remixFileSystem.writeFileSync('/.workspaces/' + workspace + '/' + path, content, 'utf8'), { workspace, path, content })
  await expect.poll(() => readSavedFile(page, path)).toBe(content)
}
const reviewModal = (page: Page) => page.locator('.ant-modal-confirm:visible').filter({ has: page.locator('[data-id="ai-tool-approval-body"]') })
for (const decision of ['approve', 'reject', 'changed', 'enter', 'escape'] as const) {
  test(`QA197 file review: read_file ${decision} controls actual outbound bytes`, { tag: '@gate' }, async ({ page }) => {
    await setup(page, 'qa197-file-review', false); await putReviewFile(page, 'qa197-file-review')
    const requests = await ai(page, [{ name: 'read_file', input: { path: 'review.js' } }], true)
    const modal = reviewModal(page)
    await expect(modal).toContainText('Review file before sending to AI')
    await expect(modal.locator('[data-id="ai-tool-approval-body"]')).toContainText('review.js')
    expect(JSON.stringify(requests)).not.toContain('QA_FILE_REVIEW_SENTINEL')
    if (decision === 'changed') await putReviewFile(page, 'qa197-file-review', 'review.js', reviewSource + '\n// changed after review')
    if (decision === 'enter') {
      await expect(modal.getByRole('button', { name: 'Reject', exact: true })).toBeFocused()
      await page.keyboard.press('Enter')
    } else if (decision === 'escape') await page.keyboard.press('Escape')
    else await modal.getByRole('button', { name: decision === 'reject' ? 'Reject' : 'Send this file', exact: true }).click()
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    if (decision === 'approve') {
      await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
      expect(JSON.stringify(requests)).toContain('QA_FILE_REVIEW_SENTINEL')
    } else expect(JSON.stringify(requests)).not.toContain('QA_FILE_REVIEW_SENTINEL')
  })
}

test('QA197 file review: approval names each file and is not remembered for a repeated read', { tag: '@gate' }, async ({ page }) => {
  await setup(page, 'qa197-review-scope', false)
  for (const path of ['first.js', 'second.js']) await putReviewFile(page, 'qa197-review-scope', path)
  const paths = ['first.js', 'second.js', 'first.js']
  const requests = await ai(page, paths.map(path => ({ name: 'read_file', input: { path } })), true)
  for (let index = 0; index < paths.length; index++) {
    const modal = reviewModal(page)
    await expect(modal.locator('[data-id="ai-tool-approval-body"]')).toContainText(paths[index])
    const digest = await modal.locator('[data-id="ai-tool-approval-body"]').getAttribute('data-approval-sha256')
    await modal.getByRole('button', { name: 'Send this file', exact: true }).click()
    await expect(page.locator('[data-approval-sha256="' + digest + '"]')).toHaveCount(0)
    await expect.poll(() => requests.length).toBeGreaterThanOrEqual(index + 2)
  }
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
})

test('QA197 file review: current-file reject precedes first provider request and a fresh approval recovers', { tag: '@gate' }, async ({ page }) => {
  await setup(page, 'qa197-review-current', false)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'review.js', mimeType: 'text/plain', buffer: Buffer.from(reviewSource) })
  await page.locator('[data-id="treeViewLitreeViewItemreview.js"]').click()
  const requests = await ai(page, [], true, false, false)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await page.locator('[data-id="aiContextSelect"] .ant-select').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^Current file/ }).click()
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  for (const approved of [false, true]) {
    await page.locator('.textarea-wrapper textarea').fill('Review the selected source file.')
    await page.locator('[data-id="aiSendButton"]').click()
    const modal = reviewModal(page)
    await expect(modal).toContainText('review.js')
    if (!approved) expect(requests).toHaveLength(0)
    await modal.getByRole('button', { name: approved ? 'Send this file' : 'Reject', exact: true }).click()
    if (!approved) { await expect(page.locator('[data-id="aiRequestNotice"]')).toContainText('File review was declined'); expect(requests).toHaveLength(0) } else { await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE'); expect(JSON.stringify(requests)).toContain('QA_FILE_REVIEW_SENTINEL') }
  }
})

test('QA197 file review: search preview requires named file approval before any preview reaches the model', { tag: '@gate' }, async ({ page }) => {
  await setup(page, 'qa197-review-search', false); await putReviewFile(page, 'qa197-review-search')
  // Match the reviewed file, not unrelated examples that now also require
  // named approval. The returned preview still contains its ambiguous value.
  const requests = await ai(page, [{ name: 'search_workspace', input: { query: 'example' } }], true)
  const modal = reviewModal(page); await expect(modal).toContainText('review.js')
  expect(JSON.stringify(requests)).not.toContain('qa.marker.literal')
  await modal.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  expect(JSON.stringify(requests)).not.toContain('qa.marker.literal')
})

test('QA197 file review: actual local Git diff needs approval for its old and new file bytes', { tag: '@gate' }, async ({ page }) => {
  await setup(page, 'qa197-review-diff', false); await putReviewFile(page, 'qa197-review-diff', 'review.js', '// initial')
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await page.locator('[data-id="gitInit"]').click()
  await expect(page.locator('[data-id="gitBranchSelect"]')).toBeVisible()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitCommit"]')).toBeEnabled()
  await page.locator('[data-id="gitCommitMessage"]').fill('test: establish isolated file review baseline')
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]').filter({ hasText: 'isolated file review baseline' })).toBeVisible()
  await putReviewFile(page, 'qa197-review-diff')
  const requests = await ai(page, [{ name: 'git_diff', input: { path: 'review.js' } }], true)
  const modal = reviewModal(page); await expect(modal).toContainText('review.js')
  await modal.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  expect(JSON.stringify(requests)).not.toContain('QA_FILE_REVIEW_SENTINEL')
})

test('QA197 file review: safety copy translates from simplified to traditional without granting consent', { tag: '@gate' }, async ({ page }) => {
  await setup(page, 'qa197-review-language', false); await putReviewFile(page, 'qa197-review-language')
  const requests = await ai(page, [{ name: 'read_file', input: { path: 'review.js' } }], true, false, false)
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await page.locator('.textarea-wrapper textarea').fill('Review this source.')
  await page.locator('[data-id="aiSendButton"]').click()
  const modal = reviewModal(page); await expect(modal).toContainText('发送给 AI 前复核文件')
  expect(JSON.stringify(requests)).not.toContain('QA_FILE_REVIEW_SENTINEL')
  await page.evaluate(() => {
    localStorage.setItem('tronide.locale', 'zh-TW')
    window.dispatchEvent(new StorageEvent('storage', { key: 'tronide.locale', newValue: 'zh-TW', storageArea: localStorage }))
  })
  await expect(modal).toContainText('傳送給 AI 前複核檔案')
  await modal.getByRole('button', { name: '傳送此檔案', exact: true }).click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  expect(JSON.stringify(requests)).toContain('QA_FILE_REVIEW_SENTINEL')
})

test('QA197 file review: cold review-module failure shares no file and a fresh request can retry', { tag: '@gate' }, async ({ page }) => {
  await setup(page, 'qa197-review-load', false); await putReviewFile(page, 'qa197-review-load')
  let failedLoads = 0
  const pattern = /ai-file-review\.[a-f0-9]+\.js/
  await page.route(pattern, route => { failedLoads++; return route.abort('failed') })
  const first = await ai(page, [{ name: 'read_file', input: { path: 'review.js' } }], true)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  expect(failedLoads).toBe(1)
  expect(JSON.stringify(first)).not.toContain('QA_FILE_REVIEW_SENTINEL')
  await expect(reviewModal(page)).toHaveCount(0)
  await page.unroute(pattern)
  const second = await ai(page, [{ name: 'read_file', input: { path: 'review.js' } }], true)
  const modal = reviewModal(page)
  await expect(modal).toContainText('review.js')
  await modal.getByRole('button', { name: 'Send this file', exact: true }).click()
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  expect(JSON.stringify(second)).toContain('QA_FILE_REVIEW_SENTINEL')
})

test('QA197 file review: earlier search file changed during a later approval cannot leave in the aggregate', { tag: '@gate' }, async ({ page }, info) => {
  await setup(page, 'qa197-review-aggregate', false)
  const firstSource = 'const example = `API_KEY=qa.first.literal`\n// QA_FIRST_REVIEW_FILE'
  const secondSource = 'const example = `API_KEY=qa.second.literal`\n// QA_SECOND_REVIEW_FILE'
  await putReviewFile(page, 'qa197-review-aggregate', 'first.js', firstSource)
  await putReviewFile(page, 'qa197-review-aggregate', 'second.js', secondSource)
  // Both intended files match; unrelated generated source must not interpose
  // another consent dialog between the first and second approval.
  const requests = await ai(page, [{ name: 'search_workspace', input: { query: 'qa.' } }], true)
  const first = reviewModal(page).filter({ hasText: 'File: first.js' })
  await expect(first).toBeVisible()
  const digest = await first.locator('[data-id="ai-tool-approval-body"]').getAttribute('data-approval-sha256')
  await first.getByRole('button', { name: 'Send this file', exact: true }).click()
  await expect(page.locator('[data-approval-sha256="' + digest + '"]')).toHaveCount(0)
  const second = reviewModal(page).filter({ hasText: 'File: second.js' })
  await expect(second).toBeVisible()
  await putReviewFile(page, 'qa197-review-aggregate', 'first.js', firstSource + '\n// changed during second approval')
  await second.getByRole('button', { name: 'Send this file', exact: true }).click()
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  const sent = JSON.stringify(requests)
  await info.attach('synthetic-aggregate-requests', { body: sent, contentType: 'application/json' })
  expect(sent).not.toContain('qa.first.literal')
  expect(sent).not.toContain('qa.second.literal')
})

test('QA197 file review: ordinary search line still requires approval for its ambiguous file', { tag: '@gate' }, async ({ page }) => {
  await setup(page, 'qa197-review-search-whole', false)
  await putReviewFile(page, 'qa197-review-search-whole')
  const requests = await ai(page, [{ name: 'search_workspace', input: { query: 'QA_FILE_REVIEW_SENTINEL' } }], true)
  const modal = reviewModal(page)
  await expect(modal).toContainText('review.js')
  expect(JSON.stringify(requests)).not.toContain('// QA_FILE_REVIEW_SENTINEL')
  await modal.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  expect(JSON.stringify(requests)).not.toContain('// QA_FILE_REVIEW_SENTINEL')
})

for (const ambiguous of [false, true]) {
  test(`QA197 file review: clipped long search preview preserves ${ambiguous ? 'ambiguous file review' : 'ordinary source output'}`, { tag: '@gate' }, async ({ page }) => {
    await setup(page, 'qa197-review-search-clipped', false)
    const line = 'a'.repeat(80) + 'QA_CLIPPED_SENTINEL' + 'z'.repeat(80)
    await putReviewFile(page, 'qa197-review-search-clipped', 'review.js', (ambiguous ? reviewSource + '\n' : '') + line)
    const requests = await ai(page, [{ name: 'search_workspace', input: { query: 'QA_CLIPPED_SENTINEL' } }], true)
    if (ambiguous) {
      const modal = reviewModal(page)
      await expect(modal).toContainText('review.js')
      expect(JSON.stringify(requests)).not.toContain('QA_CLIPPED_SENTINEL')
      await modal.getByRole('button', { name: 'Reject', exact: true }).click()
    }
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    if (ambiguous) expect(JSON.stringify(requests)).not.toContain('…' + 'a'.repeat(40) + 'QA_CLIPPED_SENTINEL' + 'z'.repeat(40) + '…')
    else {
      expect(JSON.stringify(requests)).toContain('QA_CLIPPED_SENTINEL')
      expect(JSON.stringify(requests)).toContain('…' + 'a'.repeat(40) + 'QA_CLIPPED_SENTINEL' + 'z'.repeat(40) + '…')
    }
  })
}

test('QA197 file review: Git diff never invents a credential across old and new public versions', { tag: '@gate' }, async ({ page }) => {
  await setup(page, 'qa197-diff-versions', false)
  await putReviewFile(page, 'qa197-diff-versions', 'notes.md', 'API_KEY=')
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await page.locator('[data-id="gitInit"]').click()
  await expect(page.locator('[data-id="gitBranchSelect"]')).toBeVisible()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitCommit"]')).toBeEnabled()
  await page.locator('[data-id="gitCommitMessage"]').fill('test: isolate public diff versions')
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]').filter({ hasText: 'isolate public diff versions' })).toBeVisible()
  await putReviewFile(page, 'qa197-diff-versions', 'notes.md', '"Ordinary public documentation."')
  const requests = await ai(page, [{ name: 'git_diff', input: { path: 'notes.md' } }], true)
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  await expect(reviewModal(page)).toHaveCount(0)
  expect(JSON.stringify(requests)).toContain('Ordinary public documentation.')
  expect(JSON.stringify(requests)).toContain('API_KEY=')
})

test('QA220 returned: source export is cold and a failed handler sends no download before explicit retry', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  let loads = 0; let downloads = 0
  const pattern = /workspace-source-export\.[a-f0-9]+\.js/
  await page.route(pattern, route => { loads++; return route.abort('failed') })
  await setup(page, 'qa220-source-load', false)
  expect(loads).toBe(0)
  page.on('download', () => { downloads++ })
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  await page.locator('[data-id="landingWorkspaceBundleExport"]').click()
  await expect.poll(() => loads).toBe(1)
  await expect(page.locator('[data-shared="tooltipPopup"]').last()).toContainText('Could not load the backup handler. Retry the backup.')
  expect(downloads).toBe(0)
  for (const [path, content] of Object.entries(safe)) expect(await readSavedFile(page, path)).toBe(content)
  await page.unroute(pattern)
  const exported = await downloadJson(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  expect(exported.files).toEqual(safe)
  expect(downloads).toBe(1)
})
