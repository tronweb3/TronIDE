import { test, expect, Page } from '@playwright/test'
import { dismissWelcomeModal, ensureFilePanel, getEditorText, readSavedFile } from './helpers'
import { publicExpressionFiles, privateFallbackFiles, privateUnquotedFiles } from './fixtures/qa197220-boundaries'

// git_diff: line-level working-tree-vs-HEAD diff through dGitProvider
// (statusMatrix + readBlob) rendered by the assistant's self-contained LCS
// unified-diff. Deterministic: a local repo is init'd + committed in the
// browser, a tracked file is edited but NOT committed, and the mocked gateway
// asks git_diff — the tool_result must carry the added line as a `+` hunk.

const GW = 'https://tron-pw-gateway.mock'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

async function openHome (page: Page) {
  await page.goto('/')
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
}
async function openGitPanel (page: Page) {
  await page.locator('#icon-panel div[plugin="gitPanel"]').click()
  await page.locator('[data-id="gitPanel"]').waitFor({ state: 'visible', timeout: 15_000 })
}
async function editDiffFixture (page: Page, marker: string) {
  await ensureFilePanel(page)
  await page.locator('[data-id="treeViewLitreeViewItemdiff-fixture.txt"]').click()
  await expect.poll(() => getEditorText(page)).toContain('fixture baseline')
  await page.evaluate((m) => {
    const el = document.getElementById('input') as any
    el.editor.session.setValue(el.editor.session.getValue() + `\n// ${m}\n`)
  }, marker)
  await page.keyboard.press('Control+S')
  await expect.poll(() => readSavedFile(page, 'diff-fixture.txt')).toContain(marker)
}
async function setKeyAndGateway (page: Page) {
  await page.locator('[data-id="aiBaseUrlInput"]').fill(GW)
  await page.locator('[data-id="aiApiKeyInput"]').fill('sk-gw-shortkey-123')
}
async function ask (page: Page, q: string) {
  await page.locator('.textarea-wrapper textarea').fill(q)
  await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
  await page.locator('.textarea-wrapper textarea').press('Enter')
}
function mockToolSequence (page: Page, tools: Array<{ name: string, input: any }>, finalText: string) {
  const cap: { results: string[], toolNames: string[] } = { results: [], toolNames: [] }
  let calls = 0
  return page.route(GW + '/**', async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    try {
      const sent = JSON.parse(req.postData() || '{}')
      if (Array.isArray(sent.tools)) cap.toolNames = sent.tools.map((t: any) => t.name)
      const msg = [...(sent.messages || [])].reverse().find((m: any) => Array.isArray(m.content) && m.content.some((c: any) => c.type === 'tool_result'))
      const block = msg && msg.content.find((c: any) => c.type === 'tool_result')
      if (block) cap.results.push(String(block.content))
    } catch (e) { /* first turn */ }
    const common = { id: 'm' + calls, type: 'message', role: 'assistant', model: 'claude-opus-4-8', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
    const tool = tools[calls]
    calls++
    if (tool) {
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/json',
        body: JSON.stringify({ ...common, content: [{ type: 'tool_use', id: 'tu' + calls, name: tool.name, input: tool.input }], stop_reason: 'tool_use' }) })
    }
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json',
      body: JSON.stringify({ ...common, content: [{ type: 'text', text: finalText }], stop_reason: 'end_turn' }) })
  }).then(() => cap)
}

test.describe('AI git_diff tool', () => {
  // TC-AI-TOOL-032: init a repo, commit a baseline, edit a tracked file without
  // committing, then git_diff — the result shows the added line as a `+` hunk
  // for that file; a second git_diff scoped to a non-changed path reports clean.
  test('TC-AI-TOOL-032: git_diff shows the working-tree change as a unified diff', { tag: '@gate' }, async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (e) => pageErrors.push(String(e)))

    const cap = await mockToolSequence(page, [
      { name: 'git_diff', input: {} },
      { name: 'git_diff', input: { path: 'unchanged.txt' } }
    ], 'DIFF-DONE')

    await openHome(page)
    // Plain text keeps unrelated Solidity build artifacts out of the all-files diff.
    await ensureFilePanel(page)
    for (const name of ['diff-fixture.txt', 'unchanged.txt']) {
      await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('fixture baseline\n') })
      await expect.poll(() => readSavedFile(page, name)).toBe('fixture baseline\n')
    }
    await openGitPanel(page)
    // fresh workspace: init the repo if the affordance is shown
    const initBtn = page.locator('[data-id="gitInit"]')
    if (await initBtn.isVisible()) await initBtn.click()
    await expect(page.locator('[data-id="gitBranchSelect"]')).toBeVisible({ timeout: 15_000 })

    // baseline commit (stage the default samples + a marker)
    await editDiffFixture(page, 'DIFF-BASE')
    await openGitPanel(page)
    await page.locator('[data-id="gitStageAll"]').click()
    await expect(page.locator('[data-id="gitUnstageFile"]').first()).toBeVisible()
    await page.locator('[data-id="gitCommitMessage"]').fill('base commit')
    await page.locator('[data-id="gitCommit"]').click()
    await expect(page.locator('[data-id="gitLogEntry"]').filter({ hasText: 'base commit' })).toBeVisible({ timeout: 15_000 })

    // working-tree change that is NOT committed
    await editDiffFixture(page, 'DIFF-WORKING-abc123')

    await setKeyAndGateway(page)
    await ask(page, 'Show me what changed.')
    await expect(page.getByText('DIFF-DONE').first()).toBeVisible({ timeout: 30_000 })

    // tool advertised
    expect(cap.toolNames).toContain('git_diff')
    // 1: all-files diff names the changed file and shows the added line as `+`
    expect(cap.results[0]).toMatch(/diff diff-fixture\.txt/)
    expect(cap.results[0]).toMatch(/\+\/\/ DIFF-WORKING-abc123/)
    // it must NOT surface the committed baseline marker as a change
    expect(cap.results[0]).not.toMatch(/\+\/\/ DIFF-BASE/)
    // 2: path scoped to an unchanged file reports a clean result, not an error
    expect(cap.results[1]).toMatch(/No working-tree changes in unchanged\.txt|Working tree clean/)

    expect(pageErrors).toEqual([])
  })
})

test('QA197 real git_diff excludes tracked and untracked credential bodies from the model exchange', { tag: '@gate' }, async ({ page }) => {
  const cap = await mockToolSequence(page, [
    { name: 'git_diff', input: {} },
    { name: 'git_diff', input: { path: '.env.qa' } },
    { name: 'read_file', input: { path: 'Secret.sol' } }
  ], 'QA197-PRIVACY-DONE')
  await openHome(page)
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    fs.writeFileSync('/.workspaces/default_workspace/.env.qa', 'QA197_PRIVATE_COMMITTED')
    fs.writeFileSync('/.workspaces/default_workspace/Secret.sol', 'pragma solidity ^0.8.0; contract Secret {}')
  })
  await openGitPanel(page)
  const init = page.locator('[data-id="gitInit"]')
  if (await init.isVisible()) await init.click()
  await expect(page.locator('[data-id="gitBranchSelect"]')).toBeVisible()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitCommit"]')).toBeEnabled()
  await page.locator('[data-id="gitCommitMessage"]').fill('synthetic privacy baseline')
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]').filter({ hasText: 'synthetic privacy baseline' })).toBeVisible()
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    for (const file of ['.env.qa', 'qa.pem', 'wallet.txt', 'secrets.txt', '.secret', 'mnemonic.txt']) {
      fs.writeFileSync('/.workspaces/default_workspace/' + file, 'QA197_PRIVATE_WORKING_' + file)
    }
    fs.writeFileSync('/.workspaces/default_workspace/Secret.sol', 'pragma solidity ^0.8.0; contract Secret { uint public ordinary = 7; }')
  })
  await setKeyAndGateway(page)
  await page.locator('[data-id="aiContextSelect"] .ant-select').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^None/ }).click()
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await ask(page, 'Review the diff and read Secret.sol.')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA197-PRIVACY-DONE')
  expect(cap.results).toHaveLength(3)
  expect(JSON.stringify(cap.results)).not.toContain('QA197_PRIVATE')
  expect(cap.results[0]).toContain('ordinary = 7')
  expect(cap.results[1]).toContain('not sent to AI')
  expect(cap.results[2]).toContain('contract Secret')
})

test('QA201 prefixed drive paths are rejected at the AI boundary without opening localhost', { tag: '@gate' }, async ({ page }) => {
  const paths = ['/D:/outside.sol', 'localhost/D:/outside.sol', 'browser/D:/outside.sol']
  const cap = await mockToolSequence(page, paths.map(path => ({ name: 'read_file', input: { path } })), 'QA201-PATHS-BLOCKED')
  await openHome(page)
  await setKeyAndGateway(page)
  await ask(page, 'Check these synthetic invalid paths without connecting a daemon.')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA201-PATHS-BLOCKED')
  expect(cap.results).toHaveLength(paths.length)
  for (const result of cap.results) expect(result).toContain('workspace-relative path without drive letters or backslashes')
})

test('QA197 latest git_diff excludes saved tracked and untracked fallbacks but includes public expressions', { tag: '@gate' }, async ({ page }) => {
  const cap = await mockToolSequence(page, [
    { name: 'git_diff', input: {} }, { name: 'git_diff', input: { path: 'settings.js' } },
    { name: 'read_file', input: { path: 'expressions.js' } }
  ], 'QA197-LATEST-DONE')
  await openHome(page)
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    fs.writeFileSync('/.workspaces/default_workspace/settings.js', '// baseline')
    fs.writeFileSync('/.workspaces/default_workspace/expressions.js', '// baseline')
  })
  await openGitPanel(page)
  await page.locator('[data-id="gitInit"]').click()
  await expect(page.locator('[data-id="gitBranchSelect"]')).toBeVisible()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitCommit"]')).toBeEnabled()
  await page.locator('[data-id="gitCommitMessage"]').fill('test: establish privacy baseline')
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]').filter({ hasText: 'establish privacy baseline' })).toBeVisible()
  await page.evaluate(input => {
    const fs = (window as any).remixFileSystem
    for (const [path, content] of Object.entries(input)) fs.writeFileSync('/.workspaces/default_workspace/' + path, content, 'utf8')
    for (const [path, content] of Object.entries(input)) if (fs.readFileSync('/.workspaces/default_workspace/' + path, 'utf8') !== content) throw new Error('Fixture was not saved: ' + path)
  }, { 'settings.js': privateFallbackFiles['regex-fallback.js'], 'new-default.py': privateFallbackFiles['environment-default.py'], ...privateUnquotedFiles, 'expressions.js': publicExpressionFiles['expressions.js'] })
  await setKeyAndGateway(page)
  await ask(page, 'Inspect these local synthetic changes; do not write anything.')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA197-LATEST-DONE')
  expect(cap.results).toHaveLength(3)
  expect(cap.results[0]).toContain('QA_PUBLIC_EXPRESSIONS')
  expect(cap.results[1]).toContain('Credential and wallet files were omitted from the diff.')
  expect(cap.results.join('\n')).not.toMatch(/synthetic-(?:slash-fallback|python-default)/)
  for (const value of ['QaMarker2026!', 'qa-marker-0123456789abcdef', 'QaMarker$2026+/#=', 'Q'.repeat(34)]) expect(cap.results.join('\n')).not.toContain(value)
})
