import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, blockCompilerSources, readSavedFile, useBuiltinCompiler, openAISettings } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'
const hex = 'ab'.repeat(32)
const reviewFiles = {
  'cross.md': '```js\nfunction accept(token){secret=token;}\n```\n```js\naccept(0x' + hex + ');\n```',
  'shell.md': '```sh\ncd app && PASSWORD=QaCommandMarker2026 npm start\n```',
  'prefix.md': '```sh\nNODE_ENV=production API_KEY=QaPrefixMarker2026 node app.js\n```',
  'package.json': JSON.stringify({ scripts: { start: 'env -i PASSWORD=QaPackageMarker2026 node app.js' } }),
  'build.js': "execSync('cd app && PASSWORD=QaExecMarker2026 npm start');",
  Dockerfile: 'FROM node:20\nENV PASSWORD=QaDockerMarker2026',
  'fallback.md': '```sh\nexport PASSWORD=$(cat /run/secrets/password || echo QaFallbackLiteral2026)\n```',
  'neutral.js': 'const deployerKey="' + hex + '";'
}
const ordinaryFiles = { 'reference.sh': "export PASSWORD=\"$DB_PASSWORD\"\nAPI_KEY=\"$(vault read -field=value secret/build)\"\nPASSWORD=\"$(echo \"$DB_PASSWORD\")\"\nAPI_KEY=\"$(printf '%s' \"$API_KEY\")\"", 'dynamic.sh': 'export API_KEY="$(\n  get_from_vault\n)"', 'prose.md': "The syntax API_KEY=' is an explanation of quoting, not a credential value.", 'ordinary.js': 'const publicValue=17;' }
async function setup (page: Page, files: Record<string, string>, compiler = false) {
  if (compiler) await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  else await blockCompilerSources(page)
  await gotoHome(page); await ensureFilePanel(page)
  await page.evaluate(files => {
    const fs = (window as any).remixFileSystem; const root = '/.workspaces/qa-returned'
    if (fs.existsSync(root)) throw Error('Fixture workspace already exists')
    fs.mkdirSync(root)
    for (const [path, content] of Object.entries(files)) fs.writeFileSync(root + '/' + path, content, 'utf8')
  }, files)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' }); await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await page.locator('#workspacesSelect').selectOption('qa-returned')
  for (const [path, content] of Object.entries(files)) await expect.poll(() => readSavedFile(page, path)).toBe(content)
  if (compiler) { await page.locator('[data-id="treeViewLitreeViewItem' + Object.keys(files).find(path => /\.sol$/i.test(path)) + '"]').click(); await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page) }
}
const results = (requests: any[]) => requests.flatMap(r => r.messages.filter((m: any) => m.role === 'tool').map((m: any) => { try { const parsed = JSON.parse(m.content); return parsed?.boundary?.type === 'tronide_untrusted_tool_output' ? parsed.result : parsed } catch { return { summary: m.content } } })).filter(r => !(r?.nonce === 'TRONIDE_SYNTHETIC_PROBE' && r?.result === 'TRONIDE_PROBE_DONE'))
const modal = (page: Page) => page.locator('.ant-modal-confirm:visible').filter({ has: page.locator('[data-id="ai-tool-approval-body"]') })
for (const [name, content, marker] of [
  ['Leak.sol', 'pragma solidity ^0.8.0; uint256 constant PRIVATE_KEY="QaCompileLeak2026"; contract Leak {}', 'QaCompileLeak2026'],
  ['Warn.sol', 'pragma solidity ^0.8.0; contract Warn {function test() public {string memory apiKey="QaWarningLeak2026";}}', 'QaWarningLeak2026'],
  ['Imported.sol', 'pragma solidity ^0.8.0; import "./Keys.sol"; contract Imported {}', 'QaImportedLeak2026']
]) {
  test(`QA197 returned actual compile diagnostic never sends ${name} literal @gate`, async ({ page }, info) => {
    const files = { [name]: content, 'Keys.sol': 'pragma solidity ^0.8.0; uint256 constant PRIVATE_KEY="QaImportedLeak2026";' }
    await setup(page, files, true)
    const requests = await configureConsentAI(page, [{ name: 'compile_contract', input: { path: name } }], false)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    expect(requests.length).toBeGreaterThanOrEqual(2)
    expect(JSON.stringify(requests)).not.toContain(marker)
    expect(results(requests).some(r => /Credential and wallet/.test(r.summary))).toBe(true)
    await expect(modal(page)).toHaveCount(0)
    for (const [path, content] of Object.entries(files)) expect(await readSavedFile(page, path)).toBe(content)
    await info.attach('synthetic-model-request-boundary', { body: JSON.stringify(requests), contentType: 'application/json' })
  })
}
test('QA197 returned actual public compiler error remains actionable @gate', async ({ page }) => {
  await setup(page, { 'Public.sol': 'pragma solidity ^0.8.0; contract Public { function broken( }' }, true)
  const requests = await configureConsentAI(page, [{ name: 'compile_contract', input: { path: 'Public.sol' } }], true)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  expect(results(requests).some(r => /Compilation FAILED.*Public.sol/.test(r.summary) && /ParserError/.test(r.summary))).toBe(true)
})
for (const privateImport of [false, true]) {
  test(`QA197 returned actual unit diagnostic privateImport=${privateImport} never sends literal @gate`, async ({ page }, info) => {
    const marker = 'QaUnitLeak2026'
    const files = privateImport ? { 'Private_test.sol': 'pragma solidity ^0.8.0; import "remix_tests.sol"; import "./Keys.sol"; contract PrivateTest {function check() public{Assert.ok(true,"public");}}', 'Keys.sol': 'pragma solidity ^0.8.0; uint256 constant PRIVATE_KEY="' + marker + '";' } : { 'Private_test.sol': 'pragma solidity ^0.8.0; uint256 constant PRIVATE_KEY="' + marker + '"; contract PrivateTest {}' }
    await setup(page, files, true)
    const requests = await configureConsentAI(page, [{ name: 'run_tests', input: { path: 'Private_test.sol' } }], false)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    expect(requests.length).toBeGreaterThanOrEqual(2); expect(JSON.stringify(requests)).not.toContain(marker)
    expect(results(requests).some(r => /Credential and wallet/.test(r.summary))).toBe(true)
    await info.attach('actual-unit-diagnostic-outbound', { body: JSON.stringify(requests), contentType: 'application/json' })
  })
}
test('QA197 returned public unit run still returns real passing summary @gate', async ({ page }) => {
  await setup(page, { 'Public_test.sol': 'pragma solidity ^0.8.0; import "remix_tests.sol"; contract PublicTest {function check() public{Assert.equal(uint(17),uint(17),"public assertion");}}' }, true)
  const requests = await configureConsentAI(page, [{ name: 'run_tests', input: { path: 'Public_test.sol' } }], false)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  expect(results(requests).some(r => r.ok === true && /1 passing, 0 failing/.test(r.summary))).toBe(true)
})
test('QA197 returned private edit guesses receive identical refusal without an oracle @gate', async ({ page }) => {
  await setup(page, { '.env': 'QA_MARKER=7' })
  const requests = await configureConsentAI(page, [6, 7, 8].map(value => ({ name: 'edit_file', input: { path: '.env', old_string: 'QA_MARKER=' + value, new_string: 'QA_MARKER=' + value } })), false, true)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  const summaries = results(requests).map(r => r.summary)
  expect(summaries.length).toBeGreaterThanOrEqual(3)
  expect(new Set(summaries).size).toBe(1); expect(summaries[0]).toContain('Credential and wallet')
  expect(summaries.join('\n')).not.toMatch(/not found|identical|appears \d+ times/)
  expect(await readSavedFile(page, '.env')).toBe('QA_MARKER=7'); await expect(modal(page)).toHaveCount(0)
})
for (const decision of ['approve', 'reject', 'changed'] as const) {
  test(`QA197 returned neutral 32-byte value named consent ${decision} @gate`, async ({ page }) => {
    await setup(page, { 'neutral.js': reviewFiles['neutral.js'] })
    const requests = await configureConsentAI(page, [{ name: 'read_file', input: { path: 'neutral.js' } }], true)
    const approval = modal(page); await expect(approval).toContainText('neutral.js')
    expect(JSON.stringify(requests)).not.toContain(hex)
    if (decision === 'changed') await page.evaluate(() => (window as any).remixFileSystem.writeFileSync('/.workspaces/qa-returned/neutral.js', 'const deployerKey="' + 'cd'.repeat(32) + '";', 'utf8'))
    await approval.getByRole('button', { name: decision === 'reject' ? 'Reject' : 'Send this file', exact: true }).click()
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    if (decision === 'approve') expect(results(requests).some(r => { try { return r.ok === true && JSON.parse(r.summary).content === reviewFiles['neutral.js'] } catch { return false } })).toBe(true)
    else { expect(JSON.stringify(requests)).not.toContain(hex); expect(JSON.stringify(requests)).not.toContain('cd'.repeat(32)) }
  })
}
test('QA197 returned cross-island file must be reviewed before any model result @gate', async ({ page }) => {
  await setup(page, { 'cross.md': reviewFiles['cross.md'] })
  const requests = await configureConsentAI(page, [{ name: 'read_file', input: { path: 'cross.md' } }], false)
  const approval = modal(page); await expect(approval).toContainText('cross.md'); expect(JSON.stringify(requests)).not.toContain(hex)
  await approval.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0); expect(JSON.stringify(requests)).not.toContain(hex)
})
async function download (page: Page, action: () => Promise<unknown>) { const event = page.waitForEvent('download'); await action(); return JSON.parse(await readFile((await (await event).path())!, 'utf8')) }
for (const kind of ['portable', 'project', 'encrypted']) {
  test(`QA220 returned ${kind} names reviewed files and preserves valid multiline/prose @gate`, async ({ page }) => {
    const all = { ...reviewFiles, ...ordinaryFiles }; await setup(page, all)
    let files, notice
    if (kind === 'encrypted') {
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
      const card = page.locator('[data-id="encryptedSyncCard"]'); const passphrase = 'synthetic-returned-backup'
      await card.locator('[data-id="encryptedSyncPassphrase"]').fill(passphrase); await card.locator('[data-id="encryptedSyncUnlock"]').click()
      await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled(); await card.locator('[data-id="encryptedSyncQueue"]').click()
      await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
      const queue = await download(page, () => card.locator('[data-id="encryptedSyncDownload"]').click()); files = (await decryptSyncPayload(queue[0].envelope, { passphrase })).files; notice = card.locator('[data-id="encryptedSyncOmissions"]')
    } else {
      await page.locator('.homeIcon[role="button"]').click(); const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      const bundle = await download(page, async () => { await page.locator(kind === 'portable' ? '[data-id="landingWorkspaceBundleExport"]' : '[data-id="landingProjectBundleExport"]').click(); if (kind === 'project') await page.locator('#modal-footer-ok').click() })
      files = kind === 'portable' ? bundle.files : bundle.source.files; notice = page.locator('[data-shared="tooltipPopup"]').last()
    }
    expect(files).toEqual(all); await expect(notice).toContainText('Included files to review')
    for (const path of Object.keys(reviewFiles)) await expect(notice).toContainText(path)
  })
}
test('QA220 returned editable copy retains valid and review files with named notice @gate', async ({ page }) => {
  const files = { ...reviewFiles, ...ordinaryFiles }; await setup(page, files)
  await openAISettings(page); await page.locator('[data-id="aiReviewModeToggle"]').check(); const confirmations: string[] = []; page.on('dialog', d => { if (d.type() === 'prompt') return d.accept('qaReturned'); confirmations.push(d.message()); return d.accept() })
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click(); await expect(page.locator('#workspacesSelect')).toHaveValue(/^qaReturned-copy-/)
  for (const [path, content] of Object.entries(files)) expect(await readSavedFile(page, path)).toBe(content)
  expect(confirmations).toHaveLength(1); const review = /Included files to review:\n([\s\S]*?)(?:\n\n|$)/.exec(confirmations[0])?.[1]; expect(review).toBeDefined(); for (const path of Object.keys(reviewFiles)) { expect(review).toContain(path + ':') }
})
test('QA220 returned DApp check warns about cross-island and command-chain credentials @gate', async ({ page }) => {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort()); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'); await card.locator('[data-id="dappContractName"]').fill('Counter'); await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }]))
  page.on('dialog', d => d.accept()); await card.locator('[data-id="dappGenerate"]').click(); await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const original = await readSavedFile(page, 'tronide-dapp/app.js')
  for (const example of ['const declaration=`function accept(token){secret=token;}`; const invocation=`accept(0x' + hex + ');`;', 'const command=`cd app && PASSWORD=QaCommandMarker2026 npm start`;', "execSync('cd app && PASSWORD=QaExecMarker2026 npm start');"]) {
    await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/app.js', content, 'utf8'), original + '\n' + example)
    await card.locator('[data-id="dappInspect"]').click(); await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Project files checked: 6 files')
    await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Ambiguous credential-like expression: review this file before sharing.')
    await expect(card.locator('[data-id="dappOpenPreview"]')).toBeEnabled()
  }
})

for (const tool of ['current', 'search', 'diff']) {
  test(`QA197 returned neutral value ${tool} cannot bypass named-file refusal @gate`, async ({ page }) => {
    await setup(page, { 'neutral.js': tool === 'diff' ? 'const publicValue=17;' : reviewFiles['neutral.js'] })
    if (tool === 'diff') {
      await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]'); await page.locator('[data-id="gitInit"]').click()
      await expect(page.locator('[data-id="gitBranchSelect"]')).toBeVisible(); await page.locator('[data-id="gitStageAll"]').click()
      await expect(page.locator('[data-id="gitCommit"]')).toBeEnabled(); await page.locator('[data-id="gitCommitMessage"]').fill('test: isolate neutral value consent')
      await page.locator('[data-id="gitCommit"]').click(); await expect(page.locator('[data-id="gitLogEntry"]').filter({ hasText: 'isolate neutral value consent' })).toBeVisible()
      await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/qa-returned/neutral.js', content, 'utf8'), reviewFiles['neutral.js'])
    }
    if (tool === 'current') await page.locator('[data-id="treeViewLitreeViewItemneutral.js"]').click()
    const requests = await configureConsentAI(page, tool === 'current' ? [] : [{ name: tool === 'search' ? 'search_workspace' : 'git_diff', input: tool === 'search' ? { query: 'deployerKey' } : { path: 'neutral.js' } }], true, false, tool !== 'current')
    if (tool === 'current') {
      await page.locator('.ai-topset-wrapper .ant-collapse-header').click(); await page.locator('[data-id="aiContextSelect"] .ant-select').click()
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^Current file/ }).click(); await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
      await page.locator('.textarea-wrapper textarea').fill('Review the selected source.'); await page.locator('[data-id="aiSendButton"]').click()
    }
    await expect(modal(page)).toContainText('neutral.js'); expect(JSON.stringify(requests)).not.toContain(hex)
    await modal(page).getByRole('button', { name: 'Reject', exact: true }).click(); await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    expect(JSON.stringify(requests)).not.toContain(hex); if (tool === 'current') expect(requests).toHaveLength(0)
  })
}
for (const approve of [false, true]) {
  test(`QA197 returned actual imported diagnostic consent approve=${approve} @gate`, async ({ page }) => {
    await setup(page, { 'Public.sol': 'pragma solidity ^0.8.0; import "./Needed.sol"; contract Public {}', 'Needed.sol': 'pragma solidity ^0.8.0; uint256 constant DEPLOYER_REF="' + hex + '";' }, true)
    const requests = await configureConsentAI(page, [{ name: 'compile_contract', input: { path: 'Public.sol' } }], false)
    await expect(modal(page)).toContainText('Needed.sol'); expect(JSON.stringify(requests)).not.toContain(hex)
    await modal(page).getByRole('button', { name: approve ? 'Send this file' : 'Reject', exact: true }).click()
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    if (approve) expect(results(requests).some(r => /Compilation FAILED/.test(r.summary) && r.summary.includes(hex))).toBe(true)
    else expect(JSON.stringify(requests)).not.toContain(hex)
  })
}

test('QA197220 returned long ordinary quoted source stays public in AI search and export @gate', async ({ page }) => {
  const head = 'const message="'; const tail = '";'; const length = 131072 - head.length - tail.length
  const content = head + 'a '.repeat(Math.ceil(length / 2)).slice(0, length) + tail
  expect(content.length).toBe(131072); await setup(page, { 'ordinary.js': content })
  const requests = await configureConsentAI(page, [{ name: 'search_workspace', input: { query: 'const message' } }], true)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  expect(results(requests).some(r => r.ok === true && r.summary.includes('ordinary.js'))).toBe(true); await expect(modal(page)).toHaveCount(0)
  await page.locator('.homeIcon[role="button"]').click(); const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const bundle = await download(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  expect(bundle.files).toEqual({ 'ordinary.js': content }); expect(await readSavedFile(page, 'ordinary.js')).toBe(content)
})

test('QA197220 explicit JavaScript fences never receive shell-reference exemptions in AI or export @gate', async ({ page }) => {
  const source = '```js\nexport const password="$DB_PASSWORD";\n```'
  const reference = '```sh\nexport PASSWORD="$DB_PASSWORD"\n```'
  await setup(page, { 'literal.md': source, 'reference.md': reference })
  const requests = await configureConsentAI(page, [{ name: 'read_file', input: { path: 'literal.md' } }], false)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  expect(JSON.stringify(results(requests))).not.toContain('$DB_PASSWORD')
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const bundle = await download(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  expect(bundle.files['literal.md']).toBeUndefined(); expect(bundle.files['reference.md']).toBe(reference)
})

test('QA197220 untyped declarations require file consent and remain exportable with review @gate', async ({ page }) => {
  const marker = '$QA_UNTYPED_PASSWORD'; const source = 'export const password="' + marker + '";'
  await setup(page, { 'untyped.md': source })
  const requests = await configureConsentAI(page, [{ name: 'read_file', input: { path: 'untyped.md' } }], false)
  await expect(modal(page)).toContainText('untyped.md'); expect(JSON.stringify(requests)).not.toContain(marker)
  await modal(page).getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0); expect(JSON.stringify(requests)).not.toContain(marker)
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const bundle = await download(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  expect(bundle.files['untyped.md']).toBe(source)
  await expect(page.locator('[data-shared="tooltipPopup"]').last()).toContainText('untyped.md')
})
