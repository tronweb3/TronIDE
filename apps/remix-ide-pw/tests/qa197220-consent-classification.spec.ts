import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, blockCompilerSources, readSavedFile } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

// All payloads are synthetic. Do not use a real provider, key, or user workspace.
const review = {
  'incomplete.js': 'const source = `\npassword=config.token\n// QA_REVIEW_INCOMPLETE_JS',
  'incomplete.py': 'source = """\npassword=config.token\n# QA_REVIEW_INCOMPLETE_PY',
  'provenance.md': '```js\nfunction accept(s){secret=s;}\nfunction make(){accept("qa-synthetic-argument");}\n```\nQA_REVIEW_PROVENANCE',
  'object-value.md': '```js\nsecret = {\n value: "qa-synthetic-object"\n}\n```\nQA_REVIEW_OBJECT_VALUE',
  'metadata.md': '```js\nsecret={algorithm:"aes-256-gcm",keyLength:32}\n```\nQA_REVIEW_METADATA',
  'metadata.py': 'example = """\nsecret={\n algorithm:"aes-256-gcm",\n keyLength:32,\n}\n"""\n# QA_REVIEW_METADATA_PY',
  'metadata.rst': 'Example::\n\n    secret={algorithm:"aes-256-gcm",keyLength:32}\n\nQA_REVIEW_METADATA_RST',
  'parameters.md': '```js\npassword = (x = "qa-synthetic-default") => vault(x)\n```\nQA_REVIEW_PARAMETERS',
  'multiline.md': '```js\nPASSWORD=\n481726\n```\nQA_REVIEW_WHITESPACE',
  'numeric.md': '```js\nPASSWORD=730519\n```\nQA_REVIEW_NUMERIC',
  'hex.md': '`API_KEY=0xc0ffee`\nQA_REVIEW_HEX',
  'generated.js': 'const code = `password = () => { return "qa-return-value" }`\n// QA_REVIEW_FUNCTION',
  'generated.py': 'code = """password = lambda: f"qa-return-value"\n"""\n# QA_REVIEW_LAMBDA',
  'prefix.md': '```js\npassword = typeof config\npassword = new x\npassword = *pointer\npassword = value if condition\n```\nQA_REVIEW_PREFIX'
}
const safe = {
  'compound.md': '```js\npassword=(config.value);ordinary=0\n```\nQA_SOURCE_COMPOUND',
  'bindings.md': '```solidity\nfunction set(bytes32 arbitrary_ref) external {secret=arbitrary_ref;}\n```\n```js\nfunction set(tokenInput){this.password=tokenInput;}\n```\nQA_SOURCE_BINDINGS',
  'build.gradle.kts': 'val apiKey = project.apiKey\n// QA_SOURCE_KOTLIN',
  'secret.kts': 'val apiKey = project.apiKey\n// QA_SOURCE_KOTLIN_PATH',
  'indented.md': 'Code example:\n\n    password = None\n    secret = false\n\nQA_SOURCE_INDENT',
  'literal.rst': 'Code example::\n\n  password = None\n  secret = False\n\nQA_SOURCE_RST',
  'controls.md': '```js\npassword = _password;\nsecret = () => vault.get()\npassword = a if b else c\npassword = 0\n```\nQA_SOURCE_CONTROLS'
}
const blocked = { 'blocked.js': 'const password="qa-blocked-literal";\n// QA_BLOCKED_FILE', 'unclosed.js': 'const privateKey="' + 'ab'.repeat(32) + '\n// QA_BLOCKED_UNCLOSED' }
const modal = (page: Page) => page.locator('.ant-modal-confirm:visible').filter({ has: page.locator('[data-id="ai-tool-approval-body"]') })
const allFiles = { ...safe, ...review, ...blocked }
async function setup (page: Page, name: string, files = allFiles) {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.evaluate(({ name, files }) => {
    const fs = (window as any).remixFileSystem; const root = '/.workspaces/' + name
    if (fs.existsSync(root)) throw new Error('Fixture workspace already exists')
    fs.mkdirSync(root)
    for (const [path, content] of Object.entries(files)) fs.writeFileSync(root + '/' + path, content, 'utf8')
  }, { name, files })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await page.locator('#workspacesSelect').selectOption(name)
  for (const [path, content] of Object.entries(files)) await expect.poll(() => readSavedFile(page, path)).toBe(content)
}
const results = (requests: any[]) => requests.flatMap(r => r.messages.filter((m: any) => m.role === 'tool').map((m: any) => {
  try { const parsed = JSON.parse(m.content); const result = parsed?.boundary?.type === 'tronide_untrusted_tool_output' ? parsed.result : parsed; return result.ok ? JSON.parse(result.summary) : null } catch { return null }
})).filter(Boolean)
async function checkOriginals (page: Page) {
  for (const [path, content] of Object.entries(allFiles)) expect(await readSavedFile(page, path)).toBe(content)
}
async function download (page: Page, action: () => Promise<unknown>) {
  const event = page.waitForEvent('download', { timeout: 15000 }); await action()
  return JSON.parse(await readFile((await (await event).path())!, 'utf8'))
}

for (const [path, content] of Object.entries(review)) {
  test(`QA197 consent classification: ${path} needs named approval before actual AI read bytes`, { tag: '@gate' }, async ({ page }, info) => {
    await setup(page, 'qa197-consent-read')
    const requests = await configureConsentAI(page, [{ name: 'read_file', input: { path } }], true)
    const approval = modal(page)
    await expect(approval).toContainText('Review file before sending to AI')
    await expect(approval.locator('[data-id="ai-tool-approval-body"]')).toContainText(path)
    expect(results(requests)).not.toContainEqual({ path, content })
    expect(JSON.stringify(requests)).not.toContain(content.match(/QA_REVIEW_\w+/)![0])
    await approval.getByRole('button', { name: 'Send this file', exact: true }).click()
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    expect(results(requests)).toContainEqual({ path, content })
    await checkOriginals(page)
    await info.attach('synthetic-outbound-bytes', { body: JSON.stringify(requests), contentType: 'application/json' })
  })
}

for (const decision of ['reject', 'enter', 'escape', 'changed', 'workspace'] as const) {
  test(`QA197 consent classification: numeric file ${decision} never leaves the browser`, { tag: '@gate' }, async ({ page }) => {
    await setup(page, 'qa197-consent-cancel')
    const requests = await configureConsentAI(page, [{ name: 'read_file', input: { path: 'numeric.md' } }], false)
    const approval = modal(page); await expect(approval).toContainText('numeric.md')
    if (decision === 'changed') await page.evaluate(() => (window as any).remixFileSystem.writeFileSync('/.workspaces/qa197-consent-cancel/numeric.md', 'PASSWORD=481726\nQA_CHANGED_REVIEW', 'utf8'))
    if (decision === 'workspace') {
      // Inject an external workspace change while the modal owns pointer input;
      // the actual select handler must invalidate the pending approval.
      await page.locator('#workspacesSelect').selectOption('default_workspace', { force: true })
    } else if (decision === 'enter') {
      await expect(approval.getByRole('button', { name: 'Reject', exact: true })).toBeFocused()
      await page.keyboard.press('Enter')
    } else if (decision === 'escape') await page.keyboard.press('Escape')
    else await approval.getByRole('button', { name: decision === 'changed' ? 'Send this file' : 'Reject', exact: true }).click()
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    for (const text of ['QA_REVIEW_NUMERIC', '730519', 'QA_CHANGED_REVIEW', '481726']) expect(JSON.stringify(requests)).not.toContain(text)
  })
}

test('QA197 consent classification: ordinary source preserves exact bytes and literal credentials stay blocked', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  await setup(page, 'qa197-consent-controls')
  const requests = await configureConsentAI(page, Object.keys({ ...safe, ...blocked }).map(path => ({ name: 'read_file', input: { path } })), true)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  for (const [path, content] of Object.entries(safe)) expect(results(requests)).toContainEqual({ path, content })
  expect(JSON.stringify(requests)).not.toContain('qa-blocked-literal')
  expect(JSON.stringify(requests)).not.toContain('QA_BLOCKED_FILE')
  expect(JSON.stringify(requests)).not.toContain('ab'.repeat(32))
  expect(JSON.stringify(requests)).not.toContain('QA_BLOCKED_UNCLOSED')
  await expect(modal(page)).toHaveCount(0)
  await checkOriginals(page)
})

test('QA197 consent classification: current numeric file rejection blocks first provider call and fresh consent recovers', { tag: '@gate' }, async ({ page }) => {
  await setup(page, 'qa197-consent-current')
  await page.locator('[data-id="treeViewLitreeViewItemnumeric.md"]').click()
  const requests = await configureConsentAI(page, [], true, false, false)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await page.locator('[data-id="aiContextSelect"] .ant-select').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^Current file/ }).click()
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  for (const approve of [false, true]) {
    await page.locator('.textarea-wrapper textarea').fill('Review the selected source.')
    await page.locator('[data-id="aiSendButton"]').click()
    await expect(modal(page)).toContainText('numeric.md')
    expect(requests).toHaveLength(0)
    await modal(page).getByRole('button', { name: approve ? 'Send this file' : 'Reject', exact: true }).click()
    if (approve) {
      await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
      expect(JSON.stringify(requests)).toContain('QA_REVIEW_NUMERIC')
    } else {
      await expect(page.locator('[data-id="aiRequestNotice"]')).toContainText('File review was declined')
      expect(requests).toHaveLength(0)
    }
  }
})

test('QA197 consent classification: real local Git numeric diff needs file approval', { tag: '@gate' }, async ({ page }) => {
  await setup(page, 'qa197-consent-diff', { 'numeric.md': '// initial' })
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await page.locator('[data-id="gitInit"]').click()
  await expect(page.locator('[data-id="gitBranchSelect"]')).toBeVisible()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitCommit"]')).toBeEnabled()
  await page.locator('[data-id="gitCommitMessage"]').fill('test: isolate numeric consent fixture')
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]').filter({ hasText: 'isolate numeric consent fixture' })).toBeVisible()
  await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/qa197-consent-diff/numeric.md', content, 'utf8'), review['numeric.md'])
  const requests = await configureConsentAI(page, [{ name: 'git_diff', input: { path: 'numeric.md' } }], true)
  await expect(modal(page)).toContainText('numeric.md')
  await modal(page).getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  expect(JSON.stringify(requests)).not.toContain('730519')
})

for (const kind of ['portable', 'project', 'encrypted'] as const) {
  test(`QA220 consent classification: ${kind} preserves review bytes with named notice, excludes literals`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    await setup(page, 'qa220-consent-export')
    let files: Record<string, string>; let notice
    if (kind === 'encrypted') {
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
      const card = page.locator('[data-id="encryptedSyncCard"]'); const passphrase = 'synthetic-consent-backup-phrase'
      await card.locator('[data-id="encryptedSyncPassphrase"]').fill(passphrase)
      await card.locator('[data-id="encryptedSyncUnlock"]').click()
      await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled()
      await card.locator('[data-id="encryptedSyncQueue"]').click()
      await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
      const queue = await download(page, () => card.locator('[data-id="encryptedSyncDownload"]').click())
      files = (await decryptSyncPayload(queue[0].envelope, { passphrase })).files
      notice = card.locator('[data-id="encryptedSyncOmissions"]')
    } else {
      await page.locator('.homeIcon[role="button"]').click()
      const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      const bundle = await download(page, async () => {
        await page.locator(kind === 'portable' ? '[data-id="landingWorkspaceBundleExport"]' : '[data-id="landingProjectBundleExport"]').click()
        if (kind === 'project') await page.locator('#modal-footer-ok').click()
      })
      files = kind === 'portable' ? bundle.files : bundle.source.files
      notice = page.locator('[data-shared="tooltipPopup"]').last()
    }
    expect(files).toEqual({ ...safe, ...review })
    await expect(notice).toContainText('Included files to review')
    for (const path of Object.keys(review)) await expect(notice).toContainText(path)
    await checkOriginals(page)
    await info.attach('synthetic-exported-files', { body: JSON.stringify(files), contentType: 'application/json' })
  })
}
