import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, blockCompilerSources, openAIAdvancedSettings, readSavedFile, getEditorText, useBuiltinCompiler } from './helpers'
import { publicExpressionFiles, privateFallbackFiles, privateUnquotedFiles } from './fixtures/qa197220-boundaries'
const gateway = 'https://qa-returned.invalid/v1'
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
    const finish_reason = tool ? 'tool_calls' : 'stop'
    const chunks = [{ choices: [{ index: 0, delta: message, finish_reason }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }]
    return route.fulfill({ status: 200, headers, contentType: body.stream ? 'text/event-stream' : 'application/json', body: body.stream ? chunks.map(x => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n' : JSON.stringify({ choices: [{ index: 0, message, finish_reason }] }) })
  })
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
for (const streaming of [false, true]) {
  test(`QA191 returned: ${streaming ? 'streaming' : 'nonstreaming'} disabled tool fails only its step`, async ({ page }) => {
    await blockCompilerSources(page); await gotoHome(page)
    const requests = await ai(page, [{ name: 'create_file', input: { path: 'must-not-exist.txt', content: 'not authorized by model gate' } }], streaming)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    expect(requests.length).toBe(2)
    expect(requests[0].tools.some((t: any) => t.function.name === 'create_file')).toBe(false)
    expect(JSON.stringify(requests[1])).toMatch(/not enabled|not allowed|not available|unsupported/i)
    expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('/.workspaces/default_workspace/must-not-exist.txt'))).toBe(false)
  })
  test(`QA191 returned: ${streaming ? 'streaming' : 'nonstreaming'} approved A-B-A-B writes match the saved file and editor`, async ({ page }) => {
    test.setTimeout(120000)
    await blockCompilerSources(page); await gotoHome(page)
    const requests = await ai(page, ['A', 'B', 'A', 'B'].map(content => ({ name: 'create_file', input: { path: 'qa-cycle.txt', content } })), streaming, true)
    for (const value of ['A', 'B', 'A', 'B']) {
      const modal = page.locator('.ant-modal-confirm:visible').filter({ has: page.locator('[data-id="ai-tool-approval-body"]').filter({ hasText: new RegExp('\\n' + value + '$') }) })
      await expect(modal).toContainText('qa-cycle.txt')
      await modal.locator('.ant-btn-primary').click()
      await expect(modal).toBeHidden()
      await expect.poll(() => readSavedFile(page, 'qa-cycle.txt')).toBe(value)
    }
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    expect(requests.length).toBe(5)
    expect(await getEditorText(page)).toBe('B')
    await page.reload(); await expect.poll(() => readSavedFile(page, 'qa-cycle.txt')).toBe('B')
  })
}

for (const sourceSet of ['base', 'extended', 'assignments', 'languages', 'components', 'latest-slashes', 'latest-defaults', 'latest-unquoted']) test(`QA197 returned: source suffixes (${sourceSet}) reach the model but credential paths and credential contents do not`, async ({ page }, info) => {
  test.setTimeout(120000)
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  const publicFiles = sourceSet === 'assignments' ? { 'source.js': 'password = await prompt("Password:");\npassword = form.get("pw");\nconst schema = { wrapPrivateKey: "boolean" };', 'source.py': 'password = getpass.getpass()\npassword = input("Password: ")' } : sourceSet === 'extended' ? { 'wallet.md': 'PUBLIC_MD', 'Wallet.vue': 'PUBLIC_VUE', 'Wallet.svelte': 'PUBLIC_SVELTE', 'Wallet.go': 'PUBLIC_GO', 'Wallet.sh': 'PUBLIC_SH', 'Vault.sol': 'password = _password;\nsecret = cond ? _a : _b;' } : { 'wallet.spec.ts': 'PUBLIC_SPEC', 'Wallet.t.sol': '// PUBLIC_SOLIDITY', 'wallet.html': '<p>PUBLIC_HTML</p>' }
  if (['languages', 'components'].includes(sourceSet)) {
    for (const key of Object.keys(publicFiles)) delete publicFiles[key]
    Object.assign(publicFiles, sourceSet === 'languages' ? { 'README.md': 'secret = keccak256(abi.encodePacked(v, salt));', 'index.html': '<script>password = document.getElementById("pw").value</script>', 'source.c': 'secret = hash(v, salt);', 'source.kt': 'password = form.get("pw")', 'source.cs': 'password = form.Get("pw");' } : { 'Mnemonic.vue': '<template>Public component</template>', 'Secret.svelte': '<p>Public component</p>', 'Credentials.vue': '<template>Public component</template>', 'secrets.go': 'package main\n// Public source' })
  }
  const files = { ...publicFiles, 'keys.js': 'const OWNER_PRIVATE_KEY = "0x' + 'ab'.repeat(32) + '";', 'numeric.py': 'PRIVATE_KEY = 0x' + 'ab'.repeat(32), 'seed.txt': 'PRIVATE_SEED_SENTINEL', '.secrets': 'PRIVATE_DOT_SENTINEL' }
  const latest = sourceSet.startsWith('latest-')
  const latestPrivate = sourceSet === 'latest-unquoted' ? privateUnquotedFiles : Object.fromEntries(Object.entries(privateFallbackFiles).slice(sourceSet === 'latest-slashes' ? 0 : 4, sourceSet === 'latest-slashes' ? 4 : 8))
  if (latest) {
    for (const key of Object.keys(files)) delete files[key]
    for (const key of Object.keys(publicFiles)) delete publicFiles[key]
    Object.assign(publicFiles, publicExpressionFiles)
    Object.assign(files, publicExpressionFiles, latestPrivate)
  }
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(Object.entries(latest ? publicFiles : files).map(([name, content]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })))
  if (latest) {
    for (const [path, content] of Object.entries(publicFiles)) await expect.poll(() => readSavedFile(page, path)).toBe(content)
    // Upload filtering is a distinct consumer. Ensure these synthetic saved
    // files really exist before testing AI reads; "missing" proves nothing.
    await page.evaluate(input => { for (const [path, content] of Object.entries(input)) (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/' + path, content, 'utf8') }, latestPrivate)
    for (const [path, content] of Object.entries(latestPrivate)) expect(await readSavedFile(page, path)).toBe(content)
  }
  const requests = await ai(page, [...Object.keys(files).map(path => ({ name: 'read_file', input: { path } })), { name: 'search_workspace', input: { query: 'PRIVATE' } }], true)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  const sent = JSON.stringify(requests)
  const readResults = requests.flatMap(request => request.messages.filter((message: any) => message.role === 'tool').map((message: any) => {
    const result = JSON.parse(message.content)
    try { return result.ok ? JSON.parse(result.summary) : null } catch { return null }
  })).filter(Boolean)
  for (const [path, content] of Object.entries(publicFiles)) expect(readResults).toContainEqual({ path, content })
  for (const text of ['ab'.repeat(32), 'PRIVATE_SEED_SENTINEL', 'PRIVATE_DOT_SENTINEL']) expect(sent).not.toContain(text)
  if (sourceSet === 'latest-unquoted') for (const value of ['QaMarker2026!', 'qa-marker-0123456789abcdef', 'QaMarker$2026+/#=', 'Q'.repeat(34)]) expect(sent).not.toContain(value)
  if (latest) expect(sent).not.toMatch(/synthetic-(?:slash|glob|comment|chain|typed|python|url)-/)
  await info.attach('synthetic-model-requests', { body: sent, contentType: 'application/json' })
})

test('QA201 returned: provider-prefixed drives are refused by read, inspect and export while nested colons remain usable', async ({ page }) => {
  test.setTimeout(120000)
  await blockCompilerSources(page); await gotoHome(page)
  const tools = [
    { name: 'read_file', input: { path: 'localhostD:/qa-marker.txt' } },
    { name: 'inspect_dapp_project', input: { dir: 'localhostD:/qa-marker' } },
    { name: 'export_dapp_project', input: { dir: 'D:/qa-marker' } },
    { name: 'read_file', input: { path: 'browser/localhost/D:/qa-marker.txt' } },
    { name: 'list_files', input: { path: 'browser/localhostD:/qa-marker' } },
    { name: 'inspect_dapp_project', input: { dir: 'browser/localhost/D:/qa-marker' } },
    { name: 'export_dapp_project', input: { dir: 'browser/localhostD:/qa-marker' } },
    { name: 'read_file', input: { path: 'docs/a:b.md' } },
    { name: 'read_file', input: { path: 'c:x.sol' } }
  ]
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    fs.writeFileSync('/.workspaces/default_workspace/c:x.sol', 'PUBLIC_ROOT_COLON')
    fs.mkdirSync('/.workspaces/default_workspace/docs')
    fs.writeFileSync('/.workspaces/default_workspace/docs/a:b.md', 'LEGITIMATE_COLON')
  })
  const requests = await ai(page, tools, true)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  for (let index = 1; index <= 7; index++) expect(JSON.stringify(requests[index].messages.filter((m: any) => m.role === 'tool').at(-1))).toMatch(/workspace-relative/)
  expect(await readSavedFile(page, 'docs/a:b.md')).toBe('LEGITIMATE_COLON')
  expect(JSON.stringify(requests.at(-1))).toContain('PUBLIC_ROOT_COLON')
})

for (const workspace of ['qa-marker 合约', 'qa-marker #1', 'café-qa', 'x'.repeat(59) + '😀']) test('QA218 returned: blank destination imports the downloaded project for ' + workspace, async ({ page }) => {
  test.setTimeout(90000)
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill(workspace)
  await page.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue(workspace)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'proof.txt', mimeType: 'text/plain', buffer: Buffer.from('EXACT-' + workspace) })
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const downloading = page.waitForEvent('download')
  await page.locator('[data-id="landingProjectBundleExport"]').click(); await page.locator('#modal-footer-ok').click()
  const bytes = await readFile((await (await downloading).path())!)
  const choosing = page.waitForEvent('filechooser')
  await page.locator('[data-id="landingProjectBundleImport"]').click()
  await (await choosing).setFiles({ name: 'project.json', mimeType: 'application/json', buffer: bytes })
  await expect(page.locator('[data-id="landingProjectBundlePreview"]')).toBeVisible()
  await expect(page.locator('[data-id="landingProjectBundleWorkspaceName"]')).toHaveValue('')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(workspace.slice(0, 60).replace(/[\uD800-\uDBFF]$/, '') + '-import')
  expect(await readSavedFile(page, 'proof.txt')).toBe('EXACT-' + workspace)
  await page.reload(); await expect.poll(() => readSavedFile(page, 'proof.txt')).toBe('EXACT-' + workspace)
})

test('QA205 returned: factory comment metadata stays unverified with neutral history; same-size executable changes still fail', async ({ page }, info) => {
  test.setTimeout(120000)
  let chain = '0x'
  // Exercise the shipped compiler; block only external CDN alternatives.
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await page.route('**/nile.trongrid.io/jsonrpc', async route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: route.request().postDataJSON().id, result: chain }) }))
  await gotoHome(page); await ensureFilePanel(page)
  const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.6; contract Child { function value() external pure returns(uint) { return 11; } } contract Factory { function make() external returns(address) { return address(new Child()); } }'
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Factory.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
  await page.locator('[data-id="treeViewLitreeViewItemFactory.sol"]').click()
  await page.locator('#icon-panel div[plugin="solidity"]').click(); await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Factory')
  if (!await page.locator('#icon-panel div[plugin="contractVerification"]').count()) { await page.locator('#icon-panel div[plugin="pluginManager"]').click(); await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click() }
  await page.locator('#icon-panel div[plugin="contractVerification"]').click()
  const select = page.locator('[data-id="contractVerificationContractSelect"]')
  const factory = await select.locator('option').evaluateAll(options => (options as HTMLOptionElement[]).find(x => x.textContent?.includes('Factory.sol:Factory') || /Factory/.test(x.textContent || '') && !/Child/.test(x.textContent || ''))?.value)
  expect(factory).toBeTruthy(); await select.selectOption(factory!)
  await page.locator('[data-id="contractVerificationNetworkSelect"]').selectOption('nile')
  await page.locator('[data-id="contractVerificationAddressInput"]').fill('TEwY6oE1BFCg3JsdTVoRrxx4gVLQgZxUHG')
  const preview = page.locator('[data-id="contractVerificationGeneratePackage"]')
  const verify = page.locator('[data-id="contractVerificationCheckStatus"]')
  const status = page.locator('[data-id="contractVerificationStatusResult"]')
  await preview.click()
  const original = JSON.parse(await page.locator('[data-id="contractVerificationMetadataText"]').inputValue())
  chain = '0x' + original.runtimeBytecode
  await verify.click(); await expect(status).toContainText('Verified locally')
  for (const mode of ['comment', 'code']) {
    await page.evaluate(text => (document.getElementById('input') as any).editor.session.setValue(text), mode === 'comment' ? source + '\n// changed comment' : source.replace('return 11', 'return 12'))
    await page.locator('[data-id="contractVerificationCompileCurrent"]').click()
    await expect(verify).toBeEnabled({ timeout: 30000 }); await expect(select).toHaveValue(factory!); await verify.click()
    await expect(status).toContainText(mode === 'comment' ? 'not proof of executable equality' : 'Source mismatch')
    if (mode === 'comment') {
      await expect(page.locator('[data-id="contractVerificationTaskHistoryEntry"]').first()).toContainText('Metadata differs')
      await expect(page.locator('[data-id="contractVerificationTaskHistoryEntry"]').first()).toContainText('Factory')
      await expect(status).toHaveAttribute('data-status', 'idle')
    }
    await preview.click()
    const result = JSON.parse(await page.locator('[data-id="contractVerificationMetadataText"]').inputValue())
    expect(result.runtimeBytecode.length).toBe(original.runtimeBytecode.length)
    expect(result.verificationEvidence.verified).toBe(false)
    expect(result.verificationEvidence.matchMode).toBe(mode === 'comment' ? 'embedded-metadata' : 'mismatch')
    if (mode === 'comment') {
      const requests = await ai(page, [{ name: 'check_verification', input: { address: 'TEwY6oE1BFCg3JsdTVoRrxx4gVLQgZxUHG', network: 'nile' } }, { name: 'list_verification_history', input: { status: 'metadata-differs' } }], true)
      await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
      const checked = JSON.stringify(requests[1].messages.filter((m: any) => m.role === 'tool').at(-1))
      expect(checked).toContain('Metadata differs')
      expect(checked).not.toContain('Source mismatch')
      expect(JSON.stringify(requests[2])).toContain('Factory')
      await expect(select).toHaveValue(factory!)
    }
    await info.attach(mode + '-evidence', { body: JSON.stringify(result), contentType: 'application/json' })
  }
})
